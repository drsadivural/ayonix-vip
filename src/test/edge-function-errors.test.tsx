/**
 * An Edge Function that refuses says why, and the person reads it.
 *
 * supabase-js turns every non-2xx answer into "Edge Function returned a
 * non-2xx status code"; the function's own answer ({ "error": "This email is
 * already in use..." }) stays on the error's context. The free test on a newly
 * set-up server showed only the generic line, which says nothing about what to
 * do. invokeFunction puts the function's words in the error.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FunctionsFetchError, FunctionsHttpError } from "@supabase/supabase-js";

const client = vi.hoisted(() => ({ invoke: vi.fn(), setSession: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: client.invoke }, auth: { setSession: client.setSession } },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ login: vi.fn(), signup: vi.fn(), session: null, loading: false }),
}));

import { edgeFunctionMessage, invokeFunction } from "@/lib/edgeFunctions";
import { isServiceUnreachable } from "@/lib/authErrors";
import LoginPage from "@/pages/LoginPage";
import { I18nProvider } from "@/contexts/I18nContext";

const GENERIC = "Edge Function returned a non-2xx status code";
const IN_USE = "This email is already in use. Please use a different email address for the free test.";
const answer = (status: number, body: string, type = "application/json") =>
  new FunctionsHttpError(new Response(body, { status, headers: { "Content-Type": type } }));

describe("what an Edge Function said", () => {
  it("is its { error } when it refused", async () => {
    expect(await edgeFunctionMessage(answer(409, JSON.stringify({ error: IN_USE })))).toBe(IN_USE);
  });

  it("is the runtime's message when the function could not start", async () => {
    const boot = { code: "BOOT_ERROR", message: "Function failed to start (please check logs)" };
    expect(await edgeFunctionMessage(answer(503, JSON.stringify(boot)))).toBe(boot.message);
  });

  it("is nothing for an answer that is not JSON", async () => {
    expect(await edgeFunctionMessage(answer(502, "<html>Bad gateway</html>", "text/html"))).toBeNull();
    expect(await edgeFunctionMessage(answer(500, ""))).toBeNull();
  });

  it("is nothing when there was no answer at all", async () => {
    expect(await edgeFunctionMessage(new FunctionsFetchError(new TypeError("Failed to fetch")))).toBeNull();
    expect(await edgeFunctionMessage(null)).toBeNull();
  });

  it("leaves the answer readable for whoever reads it next", async () => {
    const error = answer(409, JSON.stringify({ error: IN_USE }));
    await edgeFunctionMessage(error);
    expect(await error.context.json()).toEqual({ error: IN_USE });
  });
});

describe("invokeFunction", () => {
  beforeEach(() => client.invoke.mockReset());

  it("puts the function's words in the error, which stays an answer", async () => {
    client.invoke.mockResolvedValue({ data: null, error: answer(409, JSON.stringify({ error: IN_USE })) });
    const options = { body: { full_name: "A", email: "a@example.com" } };
    const { error } = await invokeFunction("trial-signup", options);
    expect(client.invoke).toHaveBeenCalledWith("trial-signup", options);
    expect(error?.message).toBe(IN_USE);
    expect(error).toBeInstanceOf(FunctionsHttpError);
    expect(isServiceUnreachable(error)).toBe(false);
  });

  it("keeps supabase-js's words when the function said nothing it could use", async () => {
    client.invoke.mockResolvedValue({ data: null, error: answer(500, "") });
    const { error } = await invokeFunction("trial-signup");
    expect(error?.message).toBe(GENERIC);
  });

  it("leaves no answer at all to be told apart as such", async () => {
    client.invoke.mockResolvedValue({ data: null, error: new FunctionsFetchError(new TypeError("Failed to fetch")) });
    const { error } = await invokeFunction("trial-signup");
    expect(isServiceUnreachable(error)).toBe(true);
  });

  it("passes a success through as it was", async () => {
    client.invoke.mockResolvedValue({ data: { ok: true }, error: null });
    expect(await invokeFunction("trial-signup")).toEqual({ data: { ok: true }, error: null });
  });
});

describe("the free test", () => {
  beforeEach(() => client.invoke.mockReset());

  it("says the email is in use, not that an Edge Function returned a non-2xx status code", async () => {
    client.invoke.mockResolvedValue({ data: null, error: answer(409, JSON.stringify({ error: IN_USE })) });
    render(
      <I18nProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /no account needed/i }));
    fireEvent.change(document.getElementById("trial-name")!, { target: { value: "Test Person" } });
    fireEvent.change(document.getElementById("trial-email")!, { target: { value: "taken@example.com" } });
    fireEvent.submit(document.getElementById("trial-email")!.closest("form")!);

    await waitFor(() => expect(screen.getByText(IN_USE)).toBeInTheDocument());
    expect(screen.queryByText(GENERIC)).toBeNull();
    expect(client.invoke).toHaveBeenCalledWith("trial-signup", { body: { full_name: "Test Person", email: "taken@example.com" } });
  });
});
