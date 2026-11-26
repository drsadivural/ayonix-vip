/**
 * The login page says when it could not check the password at all.
 *
 * With the Supabase project unreachable, signing in showed the browser's raw
 * "Failed to fetch" under the password field, which reads as a rejected
 * password. These pin the difference: no answer from the service gets a
 * message that says the credentials were not checked; a real refusal still
 * shows the service's own words.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiError, AuthRetryableFetchError, FunctionsFetchError, FunctionsHttpError } from "@supabase/supabase-js";
import { isServiceUnreachable } from "@/lib/authErrors";

const auth = vi.hoisted(() => ({ login: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ login: auth.login, signup: vi.fn(), session: null, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: vi.fn() }, auth: {} } }));

import LoginPage from "@/pages/LoginPage";
import { I18nProvider } from "@/contexts/I18nContext";
import en from "@/locales/en";

describe("which failures mean the service never answered", () => {
  it.each([
    ["no response at all", new AuthRetryableFetchError("Failed to fetch", 0)],
    ["a 503 from the service", new AuthRetryableFetchError("Service Unavailable", 503)],
    ["an Edge Function that could not be reached", new FunctionsFetchError({})],
    ["Firefox's own wording", new TypeError("NetworkError when attempting to fetch resource.")],
    ["Safari's own wording", new TypeError("Load failed")],
  ])("%s", (_, error) => {
    expect(isServiceUnreachable(error)).toBe(true);
  });

  it.each([
    ["a wrong password", new AuthApiError("Invalid login credentials", 400, "invalid_credentials")],
    ["an Edge Function that answered with an error", new FunctionsHttpError({})],
    ["nothing", null],
  ])("but not %s", (_, error) => {
    expect(isServiceUnreachable(error)).toBe(false);
  });
});

describe("the login page", () => {
  beforeEach(() => auth.login.mockReset());

  const signIn = () => {
    render(
      <I18nProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </I18nProvider>,
    );
    fireEvent.change(document.querySelector('input[type="email"]')!, { target: { value: "op@example.com" } });
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: "secret" } });
    fireEvent.submit(document.querySelector("form")!);
  };

  it("says the password was not checked when the service could not be reached", async () => {
    auth.login.mockResolvedValue({ error: "Failed to fetch", unreachable: true });
    signIn();
    await waitFor(() => expect(screen.getByText(en["auth.serviceUnreachable"])).toBeInTheDocument());
    expect(screen.queryByText("Failed to fetch")).toBeNull();
  });

  it("still shows the service's answer when it refused the credentials", async () => {
    auth.login.mockResolvedValue({ error: "Invalid login credentials", unreachable: false });
    signIn();
    await waitFor(() => expect(screen.getByText("Invalid login credentials")).toBeInTheDocument());
    expect(screen.queryByText(en["auth.serviceUnreachable"])).toBeNull();
  });
});
