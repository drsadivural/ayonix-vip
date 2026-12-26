/**
 * One HTTPS request to a server on the devices' network that has a
 * certificate of its own, as a video management system usually has: Nx
 * Witness, HikCentral, XProtect and Security Center each make one when they
 * are installed. The functions' runtime refuses those and cannot be told
 * otherwise, so gateway-api asks here. The connection is encrypted; that it
 * is the right server is not proven, and the certificate's fingerprint is
 * given back so that can be said.
 *
 * It is written on node:tls: Deno's own fetch and node:https accept such a
 * certificate only when the whole process does (a flag), and this process
 * also downloads code.
 */
import tls from "node:tls";
import { Buffer } from "node:buffer";
import { checkHost } from "./installer.ts";

export interface HttpsAsk {
  host: string;
  port: number;
  path: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body: string;
}

export interface HttpsAnswer {
  status: number;
  body: string;
  certificate: string | null;
}

const MAX_ANSWER = 32 * 1024 * 1024;
const TOKEN_RE = /^[A-Za-z0-9-]{1,64}$/;

/** What was asked, checked: an https address of another machine, and headers that are one line each. */
export function readHttpsAsk(body: unknown): HttpsAsk | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  let url: URL;
  try {
    url = new URL(String(b.url ?? ""));
  } catch {
    return { error: "url must be an address" };
  }
  if (url.protocol !== "https:") return { error: "only https is asked for here" };
  const host = checkHost(url.hostname);
  if (!host) return { error: "That is not an address this server can use." };
  const method = b.method === "POST" ? "POST" : b.method === undefined || b.method === "GET" ? "GET" : null;
  if (!method) return { error: "method must be GET or POST" };
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((b.headers ?? {}) as Record<string, unknown>)) {
    if (!TOKEN_RE.test(k) || typeof v !== "string" || /[\r\n\0]/.test(v)) return { error: `the header ${k.slice(0, 40)} is not valid` };
    if (/^(host|connection|content-length|transfer-encoding)$/i.test(k)) continue;
    headers[k] = v;
  }
  return { host, port: Number(url.port) || 443, path: `${url.pathname}${url.search}`, method, headers, body: typeof b.body === "string" ? b.body : "" };
}

/** The request as it goes over the wire: HTTP/1.1, closed after the answer. */
export function requestBytes(ask: HttpsAsk): Buffer {
  const body = Buffer.from(ask.body, "utf8");
  const at = ask.host.includes(":") ? `[${ask.host}]` : ask.host;
  const lines = [
    `${ask.method} ${ask.path} HTTP/1.1`,
    `Host: ${at}${ask.port === 443 ? "" : `:${ask.port}`}`,
    "Connection: close",
    ...Object.entries(ask.headers).map(([k, v]) => `${k}: ${v}`),
    ...(ask.method === "POST" ? [`Content-Length: ${body.length}`] : []),
  ];
  return Buffer.concat([Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "utf8"), body]);
}

/** The status and body of a whole answer; null while more must come. `ended`: the server closed. */
export function parseAnswer(raw: Buffer, ended: boolean): { status: number; body: string } | null {
  const cut = raw.indexOf("\r\n\r\n");
  if (cut < 0) {
    if (ended) throw new Error("the server closed the connection without an answer");
    return null;
  }
  const head = raw.subarray(0, cut).toString("latin1").split("\r\n");
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head[0])?.[1]);
  if (!status) throw new Error("the server did not answer in HTTP");
  const rest = raw.subarray(cut + 4);
  if (status >= 100 && status < 200) return parseAnswer(rest, ended);
  const header = (name: string) => head.slice(1).find((l) => l.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim().toLowerCase();
  if (header("transfer-encoding")?.includes("chunked")) {
    const parts: Buffer[] = [];
    let at = 0;
    for (;;) {
      const eol = rest.indexOf("\r\n", at);
      const size = eol < 0 ? NaN : parseInt(rest.subarray(at, eol).toString("latin1"), 16);
      if (eol >= 0 && Number.isNaN(size)) throw new Error("the server's answer is broken");
      if (eol < 0 || (size > 0 && rest.length < eol + 2 + size)) {
        if (ended) throw new Error("the server's answer was cut short");
        return null;
      }
      if (size === 0) return { status, body: Buffer.concat(parts).toString("utf8") };
      parts.push(rest.subarray(eol + 2, eol + 2 + size));
      at = eol + 2 + size + 2;
    }
  }
  const length = header("content-length");
  if (length !== undefined) {
    if (rest.length >= Number(length)) return { status, body: rest.subarray(0, Number(length)).toString("utf8") };
    if (ended) throw new Error("the server's answer was cut short");
    return null;
  }
  if (status === 204 || status === 304) return { status, body: "" };
  return ended ? { status, body: rest.toString("utf8") } : null;
}

export function httpsRequest(ask: HttpsAsk, timeoutMs = 20_000): Promise<HttpsAnswer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let certificate: string | null = null;
    const isName = !/^[\d.]+$/.test(ask.host) && !ask.host.includes(":");
    const socket = tls.connect({
      host: ask.host, port: ask.port, rejectUnauthorized: false, ALPNProtocols: ["http/1.1"],
      ...(isName ? { servername: ask.host } : {}),
    });
    const timer = setTimeout(() => fail(new Error("it did not answer in time")), timeoutMs);
    const end = () => {
      clearTimeout(timer);
      socket.destroy();
    };
    const fail = (e: Error) => {
      end();
      reject(e);
    };
    const look = (ended: boolean) => {
      try {
        const answer = parseAnswer(Buffer.concat(chunks), ended);
        if (!answer) return;
        end();
        resolve({ ...answer, certificate });
      } catch (e) {
        fail(e as Error);
      }
    };
    socket.on("secureConnect", () => {
      certificate = socket.getPeerCertificate()?.fingerprint256 ?? null;
      socket.write(requestBytes(ask));
    });
    socket.on("data", (d: Uint8Array) => {
      chunks.push(Buffer.from(d));
      size += d.length;
      if (size > MAX_ANSWER) fail(new Error("the server's answer is too long"));
      // Whole answers end the wait; long ones are put together only when they may be whole.
      else if (size < 65_536 || d.length < 16_384) look(false);
    });
    socket.on("end", () => look(true));
    socket.on("error", (e: Error) => fail(e));
  });
}
