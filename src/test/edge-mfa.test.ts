/** The second-step check of functions that read with the service key (supabase/functions/_shared/mfa.ts). */
import { describe, expect, it, vi } from "vitest";
import { secondStepMissing } from "../../supabase/functions/_shared/mfa";

const bearer = (aal: string) => `Bearer x.${btoa(JSON.stringify({ aal }))}.x`;
const ask = (header: string, answer: () => Promise<Response>) => {
  const fetch = vi.fn(answer);
  return secondStepMissing(header, { url: "http://db", anonKey: "anon", fetch: fetch as unknown as typeof globalThis.fetch }).then((r) => ({ r, fetch }));
};

describe("a session's second step", () => {
  it("is not asked about when the token says it was passed", async () => {
    const { r, fetch } = await ask(bearer("aal2"), async () => new Response("false"));
    expect(r).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is what the database says of that very session", async () => {
    const { r, fetch } = await ask(bearer("aal1"), async () => new Response("false"));
    expect(r).toMatchObject({ status: 403, code: "mfa_required" });
    expect((fetch.mock.calls as unknown[][])[0]).toMatchObject(["http://db/rest/v1/rpc/mfa_ok", { headers: { Authorization: bearer("aal1") } }]);
    expect((await ask(bearer("aal1"), async () => new Response("true"))).r).toBeNull();
  });

  it("is refused while it cannot be checked, but not by a database from before it", async () => {
    expect((await ask(bearer("aal1"), async () => new Response("", { status: 500 }))).r).toMatchObject({ status: 503 });
    expect((await ask(bearer("aal1"), async () => { throw new Error("down"); })).r).toMatchObject({ status: 503 });
    expect((await ask("nonsense", async () => new Response("false"))).r).toMatchObject({ status: 403 });
    expect((await ask(bearer("aal1"), async () => new Response("", { status: 404 }))).r).toBeNull();
  });
});
