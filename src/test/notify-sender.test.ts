/**
 * The notification sender (supabase/functions/_shared/notify.ts): what it
 * sends for each kind of channel, which addresses it refuses to call, and
 * which failures are worth another try.
 */
import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import {
  buildRequest, checkTarget, forbiddenAddress, inBatches, privateAddress, retryable, send, signBody,
  type OutboxJob, type SendEnv,
} from "../../supabase/functions/_shared/notify";

const job = (over: Partial<OutboxJob> = {}): OutboxJob => ({
  id: "0b0e3d7e-0000-4000-8000-000000000001",
  tenant_id: "t1",
  kind: "webhook",
  payload: {
    id: "f1", trigger: "watchlist_match", title: "Potential watchlist match (unverified)",
    text: "A person on the watchlist (identity withheld) may have been seen at Gate.",
    unverified: true, notice: "Automated potential match. Not a confirmed identity: a person must verify it.",
    link: "/incidents?incident=abc",
  },
  attempts: 1,
  idempotency_key: "f1:actions:3",
  is_test: false,
  channel_config: { url: "https://hooks.example.com/frs" },
  channel_secret: "s3cret",
  ...over,
});

const env = (over: Partial<SendEnv> = {}): SendEnv => ({
  fetch: vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch,
  resolve: async () => ["93.184.216.34"],
  publicUrl: "https://frs.example.com/",
  now: () => new Date("2027-01-04T10:00:00Z"),
  ...over,
});

const built = async (j: OutboxJob, e: SendEnv) => {
  const r = await buildRequest(j, e);
  if (!("url" in r)) throw new Error(`no request: ${r.error}`);
  return { url: r.url, headers: r.init.headers as Record<string, string>, body: String(r.init.body) };
};

describe("addresses the sender may call", () => {
  it("never the server itself, the cloud's metadata service, or anything that is not a real host", () => {
    for (const ip of ["127.0.0.1", "127.8.8.8", "0.0.0.0", "169.254.169.254", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1"]) {
      expect(forbiddenAddress(ip), ip).not.toBeNull();
    }
    for (const ip of ["93.184.216.34", "10.0.0.5", "2606:4700::1111"]) expect(forbiddenAddress(ip), ip).toBeNull();
  });

  it("knows a private network when it sees one", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "100.64.0.1", "fd00::1", "::ffff:10.0.0.1"]) expect(privateAddress(ip), ip).toBe(true);
    for (const ip of ["172.32.0.1", "11.0.0.1", "93.184.216.34", "2606:4700::1111"]) expect(privateAddress(ip), ip).toBe(false);
  });

  it("refuses plain http, logins in the address, internal names and private networks", async () => {
    const e = env();
    expect(await checkTarget("http://hooks.example.com/x", e)).toMatch(/https/);
    expect(await checkTarget("https://user:pw@hooks.example.com/x", e)).toMatch(/login/);
    expect(await checkTarget("not an address", e)).toMatch(/valid/);
    expect(await checkTarget("https://db/x", e)).toMatch(/inside this server/);
    expect(await checkTarget("https://functions.internal/x", e)).toMatch(/inside this server/);
    expect(await checkTarget("https://localhost/x", e)).toMatch(/inside this server/);
    expect(await checkTarget("https://192.168.1.20/x", e)).toMatch(/private network/);
    expect(await checkTarget("https://[::1]/x", e)).toMatch(/loopback/);
    expect(await checkTarget("https://hooks.example.com/x", e)).toBeNull();
  });

  it("goes by where a name leads, not by what it says", async () => {
    // A public-looking name pointed at the server's own network.
    expect(await checkTarget("https://innocent.example.com/x", env({ resolve: async () => ["10.0.0.7"] }))).toMatch(/private network/);
    expect(await checkTarget("https://innocent.example.com/x", env({ resolve: async () => ["93.184.216.34", "169.254.169.254"] }))).toMatch(/link-local/);
    expect(await checkTarget("https://gone.example.com/x", env({ resolve: async () => [] }))).toMatch(/not found/);
    expect(await checkTarget("https://gone.example.com/x", env({ resolve: async () => { throw new Error("NXDOMAIN"); } }))).toMatch(/not found/);
  });

  it("reaches the owner's own network only where the server's owner said so, and never the server itself", async () => {
    const lan = env({ allowPrivateHosts: true, resolve: async () => ["192.168.1.20"] });
    expect(await checkTarget("https://192.168.1.20/door", lan)).toBeNull();
    expect(await checkTarget("https://door-controller.local/open", lan)).toBeNull();
    expect(await checkTarget("https://127.0.0.1/x", lan)).toMatch(/loopback/);
    expect(await checkTarget("https://localhost/x", lan)).toMatch(/inside this server/);
    expect(await checkTarget("https://169.254.169.254/latest/meta-data", lan)).toMatch(/link-local/);
  });
});

describe("a webhook", () => {
  it("carries the message, an idempotency key and a signature the receiver can check", async () => {
    const r = await built(job(), env());
    expect(r.url).toBe("https://hooks.example.com/frs");
    const body = JSON.parse(r.body);
    expect(body).toMatchObject({ trigger: "watchlist_match", unverified: true, link: "https://frs.example.com/incidents?incident=abc" });
    expect(r.headers).toMatchObject({
      "Idempotency-Key": "f1:actions:3", "X-Ayonix-Event": "watchlist_match",
      "X-Ayonix-Delivery": "0b0e3d7e-0000-4000-8000-000000000001", "X-Ayonix-Timestamp": "1799056800",
    });
    const expected = "sha256=" + createHmac("sha256", "s3cret").update(`1799056800.${r.body}`).digest("hex");
    expect(r.headers["X-Ayonix-Signature"]).toBe(expected);
    expect(await signBody("s3cret", "1799056800", r.body)).toBe(expected);
  });

  it("is unsigned without a secret, and the same job always carries the same key", async () => {
    const a = await built(job({ channel_secret: null, attempts: 1 }), env());
    const b = await built(job({ channel_secret: null, attempts: 4 }), env());
    expect(a.headers["X-Ayonix-Signature"]).toBeUndefined();
    expect(a.headers["Idempotency-Key"]).toBe(b.headers["Idempotency-Key"]);
  });
});

describe("a Teams message", () => {
  it("goes to the address kept as the channel's secret, as a card that says the match is unverified", async () => {
    const r = await built(job({ kind: "teams", channel_config: { host: "example.webhook.office.com" }, channel_secret: "https://example.webhook.office.com/webhookb2/abc" }), env());
    expect(r.url).toBe("https://example.webhook.office.com/webhookb2/abc");
    const card = JSON.parse(r.body).attachments[0];
    expect(card.contentType).toBe("application/vnd.microsoft.card.adaptive");
    const texts = card.content.body.map((b: { text: string }) => b.text);
    expect(texts[0]).toBe("Potential watchlist match (unverified)");
    expect(texts[2]).toMatch(/Not a confirmed identity/);
    expect(card.content.actions[0].url).toBe("https://frs.example.com/incidents?incident=abc");
  });
});

describe("an email", () => {
  const mail = (over: Partial<OutboxJob> = {}) => job({ kind: "email", channel_config: { to: ["desk@example.com"] }, channel_secret: null, ...over });

  it("says so when this server has no email provider, and does not try again", async () => {
    const e = env();
    const r = await send(mail(), e);
    expect(r).toEqual({ ok: false, retry: false, error: "email is not set up on this server (RESEND_API_KEY)" });
    expect(e.fetch).not.toHaveBeenCalled();
  });

  it("is sent through the provider with the idempotency key, and escapes what it shows", async () => {
    const r = await built(mail({ payload: { title: "<b>Camera</b> offline", text: "Dock & <script>alert(1)</script>", link: "/alerts?alert=1" } }), env({ resendApiKey: "re_test", emailFrom: "FRS <frs@example.com>" }));
    expect(r.url).toBe("https://api.resend.com/emails");
    expect(r.headers).toMatchObject({ Authorization: "Bearer re_test", "Idempotency-Key": "f1:actions:3" });
    const body = JSON.parse(r.body);
    expect(body).toMatchObject({ from: "FRS <frs@example.com>", to: ["desk@example.com"], subject: "<b>Camera</b> offline" });
    expect(body.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body.html).not.toContain("<script>");
    expect(body.html).toContain('href="https://frs.example.com/alerts?alert=1"');
    expect(body.text).toContain("Dock & <script>");
  });

  it("with nobody to send to is a broken channel", async () => {
    expect(await send(mail({ channel_config: { to: [] } }), env({ resendApiKey: "re_test" }))).toMatchObject({ ok: false, retry: false });
  });
});

describe("a test message", () => {
  it("says it is a test, whatever the channel", async () => {
    const r = await built(job({ is_test: true, kind: "teams", channel_secret: "https://example.webhook.office.com/x", payload: { test: true } }), env());
    expect(r.body).toContain("test message");
    const w = await built(job({ is_test: true, payload: { test: true } }), env());
    expect(w.headers["X-Ayonix-Event"]).toBe("test");
  });
});

describe("sending", () => {
  const answering = (status: number, headers: Record<string, string> = {}) =>
    env({ fetch: vi.fn(async () => new Response(null, { status, headers })) as unknown as typeof fetch });

  it("succeeds on any 2xx", async () => {
    expect(await send(job(), answering(204))).toEqual({ ok: true, status: 204, retry: false });
  });

  it("tries again when the receiver is busy or broken, not when it refuses", async () => {
    for (const s of [408, 425, 429, 500, 502, 503]) expect(retryable(s), String(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 410, 422]) expect(retryable(s), String(s)).toBe(false);
    expect(await send(job(), answering(503))).toMatchObject({ ok: false, status: 503, retry: true });
    expect(await send(job(), answering(401))).toMatchObject({ ok: false, status: 401, retry: false });
  });

  it("does not follow a redirect", async () => {
    const e = answering(302, { Location: "http://169.254.169.254/latest/meta-data" });
    expect(await send(job(), e)).toMatchObject({ ok: false, status: 302, retry: false, error: expect.stringMatching(/redirects/) });
    expect(e.fetch).toHaveBeenCalledTimes(1);
    expect((e.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].redirect).toBe("manual");
  });

  it("does not call an address it must not", async () => {
    const e = env({ resolve: async () => ["10.0.0.9"] });
    expect(await send(job(), e)).toEqual({ ok: false, retry: false, error: "the address is on a private network" });
    expect(e.fetch).not.toHaveBeenCalled();
    const teams = env({ resolve: async () => ["127.0.0.1"] });
    expect(await send(job({ kind: "teams", channel_secret: "https://teams.example.com/x" }), teams)).toMatchObject({ ok: false, retry: false });
    expect(teams.fetch).not.toHaveBeenCalled();
  });

  it("treats a failed or slow connection as worth another try, and never throws", async () => {
    const down = env({ fetch: vi.fn(async () => { throw new TypeError("connection refused"); }) as unknown as typeof fetch });
    expect(await send(job(), down)).toMatchObject({ ok: false, retry: true, error: expect.stringMatching(/could not connect/) });
    const slow = env({
      timeoutMs: 20,
      fetch: vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
        init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
      })) as unknown as typeof fetch,
    });
    expect(await send(job(), slow)).toMatchObject({ ok: false, retry: true, error: "the receiver did not answer in time" });
    expect(await send(job({ kind: "pager" }), env())).toMatchObject({ ok: false, retry: false });
  });
});

describe("working through a batch", () => {
  it("does every item, a few at a time", async () => {
    let running = 0, most = 0;
    const done: number[] = [];
    await inBatches([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      done.push(n);
      running--;
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(most).toBe(3);
    await inBatches([], 3, async () => { throw new Error("never"); });
  });
});
