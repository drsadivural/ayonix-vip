/**
 * The licence service call: a sign-in that ran out (the computer slept, the
 * page waited in the background) is renewed and the service asked once more,
 * instead of the console saying the licence could not be checked. Nothing
 * here reaches a server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
vi.mock("@/lib/backend", () => ({
  SUPABASE_ANON_KEY: "anon",
  functionUrl: (name: string) => `https://frs.test/functions/v1/${name}`,
}));

import { fetchLicense } from "@/lib/license";

const ACTIVE = {
  status: "active",
  license: { licenseId: "L1", expiryUtc: "2030-01-01T00:00:00Z" },
  days_remaining: 1000,
  cameras: { used: 2, max: 48 },
};

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  auth.getSession.mockResolvedValue({ data: { session: { access_token: "old" } } });
  auth.refreshSession.mockResolvedValue({ data: { session: { access_token: "new" } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const tokenOf = (i: number) => (fetchMock.mock.calls[i][1] as RequestInit & { headers: Record<string, string> }).headers.Authorization;

describe("the licence service call", () => {
  it("renews a sign-in that ran out and asks again", async () => {
    fetchMock.mockResolvedValueOnce(reply(401, { error: "Unauthorized" })).mockResolvedValueOnce(reply(200, ACTIVE));
    const state = await fetchLicense("t1");
    expect(state.status).toBe("active");
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokenOf(0)).toBe("Bearer old");
    expect(tokenOf(1)).toBe("Bearer new");
  });

  it("reads as unreachable, not unlicensed, when the renewal does not help", async () => {
    auth.refreshSession.mockResolvedValue({ data: { session: null } });
    fetchMock.mockResolvedValue(reply(401, { error: "Unauthorized" }));
    const state = await fetchLicense("t1");
    expect(state.status).toBe("unreachable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks once when the sign-in is good", async () => {
    fetchMock.mockResolvedValue(reply(200, ACTIVE));
    expect((await fetchLicense("t1")).status).toBe("active");
    expect(auth.refreshSession).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up on a call that does not answer, so the next check can run", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );
      const pending = fetchLicense("t1");
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await pending).status).toBe("unreachable");
    } finally {
      vi.useRealTimers();
    }
  });
});
