/**
 * Sending one queued notification (notification_outbox): an email, a signed
 * webhook, or a Microsoft Teams message.
 *
 * Kept free of the runtime (no Deno, no database) so the function that
 * drives it (notify-dispatch) and the test suite use one copy: everything
 * it needs from outside is passed in.
 */

export interface OutboxJob {
  id: string;
  tenant_id: string;
  kind: "email" | "webhook" | "teams" | string;
  payload: Record<string, unknown>;
  attempts: number;
  idempotency_key: string;
  is_test: boolean;
  channel_config: Record<string, unknown> | null;
  channel_secret: string | null;
}

export interface SendResult {
  ok: boolean;
  status?: number;
  error?: string;
  /** False when asking again cannot help (the receiver refused, or the channel is wrong). */
  retry: boolean;
}

export interface SendEnv {
  fetch: typeof fetch;
  /** The addresses a host name resolves to. */
  resolve: (host: string) => Promise<string[]>;
  resendApiKey?: string;
  emailFrom?: string;
  /** The console's public address, to turn "/incidents?…" into a link people can open. */
  publicUrl?: string;
  /** Webhooks may reach machines on the server's own network (an on-premises door controller). */
  allowPrivateHosts?: boolean;
  now?: () => Date;
  timeoutMs?: number;
}

// ---------------------------------------------------------------- addresses

function v4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

/** Why an address must never be called, whatever the settings; null when it may be. */
export function forbiddenAddress(ip: string): string | null {
  const a = v4(ip);
  if (a) {
    if (a[0] === 127 || a[0] === 0) return "loopback";
    if (a[0] === 169 && a[1] === 254) return "link-local";
    if (a[0] >= 224) return "multicast or reserved";
    return null;
  }
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (!s.includes(":")) return "not an address";
  if (s === "::1" || s === "::") return "loopback";
  if (/^fe[89ab]/.test(s)) return "link-local";
  if (s.startsWith("ff")) return "multicast";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return forbiddenAddress(mapped[1]);
  if (s.startsWith("::ffff:")) return "mapped address";
  return null;
}

/** An address on a private network: called only where the server's owner allowed it. */
export function privateAddress(ip: string): boolean {
  const a = v4(ip);
  if (a) {
    return a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168)
      || (a[0] === 100 && a[1] >= 64 && a[1] <= 127);
  }
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return privateAddress(mapped[1]);
  return /^f[cd]/.test(s);
}

/**
 * Checks that a webhook address is one this server may call. A company's
 * admin chooses the address, so without this a rule could be pointed at the
 * server's own services. Returns the reason it may not, or null.
 */
export async function checkTarget(raw: string, env: Pick<SendEnv, "resolve" | "allowPrivateHosts">): Promise<string | null> {
  let url: URL;
  try { url = new URL(raw); } catch { return "not a valid address"; }
  if (url.protocol !== "https:") return "the address must use https";
  if (url.username || url.password) return "the address must not carry a login";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let ips: string[];
  if (v4(host) || host.includes(":")) ips = [host];
  else {
    if (!host.includes(".") || /\.(local|internal|localhost)$/i.test(host) || host.toLowerCase() === "localhost") {
      if (!env.allowPrivateHosts || host.toLowerCase() === "localhost") return "the address is inside this server's network";
    }
    try { ips = await env.resolve(host); } catch { return "the host name was not found"; }
    if (!ips.length) return "the host name was not found";
  }
  for (const ip of ips) {
    const never = forbiddenAddress(ip);
    if (never) return `the address is ${never}`;
    if (privateAddress(ip) && !env.allowPrivateHosts) return "the address is on a private network";
  }
  return null;
}

// ------------------------------------------------------------------ messages

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/** `sha256=<hex>` over "<timestamp>.<body>", so a receiver can check who sent it and that it is fresh. */
export async function signBody(secret: string, timestamp: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "sha256=" + hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${body}`)));
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const str = (v: unknown) => (typeof v === "string" ? v : "");

function absoluteLink(payload: Record<string, unknown>, env: SendEnv): string {
  const link = str(payload.link);
  if (!link.startsWith("/") || !env.publicUrl) return "";
  return env.publicUrl.replace(/\/+$/, "") + link;
}

function messageOf(job: OutboxJob) {
  const p = job.payload;
  if (job.is_test) {
    return { title: "Ayonix FRS: test message", text: "This channel works. Nothing happened: someone pressed Test.", notice: "" };
  }
  return { title: str(p.title) || "Ayonix FRS notification", text: str(p.text), notice: str(p.notice) };
}

export interface BuiltRequest { url: string; init: RequestInit }

/** The HTTP request for a job, or the reason there cannot be one. */
export async function buildRequest(job: OutboxJob, env: SendEnv): Promise<BuiltRequest | SendResult> {
  const cfg = job.channel_config ?? {};
  const m = messageOf(job);
  const link = absoluteLink(job.payload, env);

  if (job.kind === "webhook") {
    const url = str(cfg.url);
    if (!url) return { ok: false, retry: false, error: "the channel has no address" };
    const body = JSON.stringify(link ? { ...job.payload, link } : job.payload);
    const timestamp = String(Math.floor((env.now?.() ?? new Date()).getTime() / 1000));
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Ayonix-FRS-Notifications/1",
      "Idempotency-Key": job.idempotency_key,
      "X-Ayonix-Event": job.is_test ? "test" : str(job.payload.trigger) || "notification",
      "X-Ayonix-Delivery": job.id,
      "X-Ayonix-Timestamp": timestamp,
    };
    if (job.channel_secret) headers["X-Ayonix-Signature"] = await signBody(job.channel_secret, timestamp, body);
    return { url, init: { method: "POST", headers, body } };
  }

  if (job.kind === "teams") {
    const url = str(job.channel_secret);
    if (!url) return { ok: false, retry: false, error: "the channel has no Teams address" };
    const blocks: unknown[] = [{ type: "TextBlock", text: m.title, weight: "Bolder", size: "Medium", wrap: true }];
    if (m.text) blocks.push({ type: "TextBlock", text: m.text, wrap: true });
    if (m.notice) blocks.push({ type: "TextBlock", text: m.notice, wrap: true, isSubtle: true, color: "Warning" });
    const card: Record<string, unknown> = {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", body: blocks,
    };
    if (link) card.actions = [{ type: "Action.OpenUrl", title: "Open in Ayonix FRS", url: link }];
    return {
      url,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }] }),
      },
    };
  }

  if (job.kind === "email") {
    const to = Array.isArray(cfg.to) ? cfg.to.filter((x): x is string => typeof x === "string") : [];
    if (!to.length) return { ok: false, retry: false, error: "the channel has nobody to send to" };
    if (!env.resendApiKey) {
      return { ok: false, retry: false, error: "email is not set up on this server (RESEND_API_KEY)" };
    }
    const html = `<div style="font-family:system-ui,Segoe UI,sans-serif;font-size:14px;color:#111">`
      + `<h2 style="font-size:16px;margin:0 0 8px">${esc(m.title)}</h2>`
      + (m.text ? `<p style="margin:0 0 8px">${esc(m.text)}</p>` : "")
      + (m.notice ? `<p style="margin:0 0 8px;color:#92400e"><strong>${esc(m.notice)}</strong></p>` : "")
      + (link ? `<p style="margin:0"><a href="${esc(link)}">Open in Ayonix FRS</a></p>` : "")
      + `</div>`;
    const text = [m.title, m.text, m.notice, link].filter(Boolean).join("\n\n");
    return {
      url: "https://api.resend.com/emails",
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.resendApiKey}`,
          "Idempotency-Key": job.idempotency_key,
        },
        body: JSON.stringify({ from: env.emailFrom || "Ayonix Alerts <onboarding@resend.dev>", to, subject: m.title, html, text }),
      },
    };
  }

  return { ok: false, retry: false, error: `this server cannot send "${job.kind}" messages` };
}

/** Whether a failed answer is worth another try. */
export function retryable(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Sends one job. Never throws. */
export async function send(job: OutboxJob, env: SendEnv): Promise<SendResult> {
  try {
    const built = await buildRequest(job, env);
    if (!("url" in built)) return built;
    // The addresses a company chose are checked; the email provider's is ours.
    if (job.kind !== "email") {
      const refused = await checkTarget(built.url, env);
      if (refused) return { ok: false, retry: false, error: refused };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), env.timeoutMs ?? 10_000);
    try {
      // A redirect could lead somewhere the check above would have refused.
      const r = await env.fetch(built.url, { ...built.init, redirect: "manual", signal: ctrl.signal });
      await r.body?.cancel().catch(() => {});
      if (r.status >= 200 && r.status < 300) return { ok: true, status: r.status, retry: false };
      if (r.status >= 300 && r.status < 400) {
        return { ok: false, status: r.status, retry: false, error: "the address redirects; use the final address" };
      }
      return { ok: false, status: r.status, retry: retryable(r.status), error: `the receiver answered ${r.status}` };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    const name = (e as Error)?.name;
    return { ok: false, retry: true, error: name === "AbortError" ? "the receiver did not answer in time" : `could not connect: ${(e as Error)?.message ?? "unknown"}`.slice(0, 300) };
  }
}

/** Runs tasks a few at a time. */
export async function inBatches<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}
