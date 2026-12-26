/**
 * The installer service: compose.yml's `installer`. The console's Gateways →
 * Add NVR / AI box asks gateway-api to add a device by its address and login;
 * gateway-api makes the device's connection key and asks this service, on the
 * compose network, to sign in to the device over SSH and run the install (or
 * remove the agent). It is reached only by the functions, with the service
 * key; nothing publishes it.
 *
 *   GET  /health     {ok, jobs}
 *   POST /jobs       {tenant_id, action, host, port, username, password,
 *                     key?, server?, expected_host_key?, id?}
 *                    Signs in and checks the device first, and answers then:
 *                    200 {id, host_key, device} while the job goes on, or
 *                    422 {id, error, failed_in} (wrong password, no SSH, not
 *                    Linux, ...). With `id` (a UUID not in use) the job has
 *                    that id, and GET /jobs/:id shows it while it signs in.
 *   GET  /jobs/:id   the job: state (connecting, signing_in, checking,
 *                    installing or uninstalling, then succeeded or failed,
 *                    with failed_in), step, log (without the password or key)
 *   POST /https      {url, method, headers, body}
 *                    One HTTPS request to a server on the devices' network
 *                    that has a certificate of its own (a VMS), which the
 *                    functions' runtime cannot talk to: 200 {status, body,
 *                    certificate}, or 502 {error} (https.ts)
 *
 * SSH is ssh2's, which Deno runs; its AES-GCM ciphers need a Node API Deno
 * lacks (setAutoPadding), so the AES-CTR ones with SHA-2 MACs are offered.
 */
import { Client } from "npm:ssh2@1.16.0";
import {
  checkHost,
  checkPort,
  checkUser,
  connectionError,
  type DeviceFacts,
  DEVICE_KEY_RE,
  fingerprint,
  installScript,
  jobIdFrom,
  type JobAction,
  type JobView,
  LogBook,
  needsPassword,
  PRECHECK,
  reachScript,
  readPrecheck,
  readReach,
  SERVER_URL_RE,
  type ServerInfo,
  shellQuote,
  SUDO_CHECK,
  sudoRefusal,
  uninstallScript,
} from "./installer.ts";
import { httpsRequest, readHttpsAsk } from "./https.ts";

const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const PORT = Number(Deno.env.get("INSTALLER_PORT") || "8092");
const CONNECT_TIMEOUT_MS = 20_000;
const CHECK_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 30 * 60_000;
const KEEP_MS = 3 * 3600_000;
const MAX_JOBS = 200;

const ALGORITHMS = {
  cipher: ["aes128-ctr", "aes192-ctr", "aes256-ctr"],
  hmac: ["hmac-sha2-256-etm@openssh.com", "hmac-sha2-512-etm@openssh.com", "hmac-sha2-256", "hmac-sha2-512", "hmac-sha1"],
};

interface Job {
  view: JobView;
  book: LogBook;
}

const jobs = new Map<string, Job>();
const busy = new Set<string>();

function log(line: string): void {
  console.log(`${new Date().toISOString()} ${line}`);
}

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function sameString(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(req: Request): boolean {
  const auth = req.headers.get("authorization") || "";
  return !!SERVICE && auth.startsWith("Bearer ") && sameString(auth.slice(7), SERVICE);
}

function publicView(job: Job): JobView {
  return { ...job.view, step: job.book.step, log: job.book.tail(60) };
}

function prune(): void {
  const now = Date.now();
  for (const [id, job] of jobs) {
    const ended = job.view.finished_at ? Date.parse(job.view.finished_at) : null;
    if ((ended && now - ended > KEEP_MS) || jobs.size > MAX_JOBS) jobs.delete(id);
  }
}

type Conn = InstanceType<typeof Client>;

/**
 * Signs in to the device; resolves once SSH is ready, with its host key's
 * fingerprint. `onHandshake`: the device answered and the keys are agreed,
 * the login comes next.
 */
function connect(o: {
  host: string;
  port: number;
  username: string;
  password: string;
  expected: string | null;
  onHandshake?: () => void;
}): Promise<{ conn: Conn; hostKey: string }> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let hostKey: string | null = null;
    let settled = false;
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      try {
        conn.end();
      } catch {
        // already closed
      }
      reject(e instanceof Error ? e : new Error(String(e)));
    };
    conn.on("ready", () => {
      if (settled) return;
      settled = true;
      resolve({ conn, hostKey: hostKey ?? "unknown" });
    });
    conn.on("handshake", () => o.onHandshake?.());
    conn.on("error", fail);
    conn.on("close", () => fail(new Error("the connection closed")));
    // Some devices ask for the password this way rather than as "password".
    conn.on("keyboard-interactive", (_n: string, _i: string, _l: string, prompts: unknown[], finish: (a: string[]) => void) =>
      finish(prompts.map(() => o.password))
    );
    conn.connect({
      host: o.host,
      port: o.port,
      username: o.username,
      password: o.password,
      tryKeyboard: true,
      readyTimeout: CONNECT_TIMEOUT_MS,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 4,
      algorithms: ALGORITHMS,
      hostVerifier: (key: Uint8Array, verify: (ok: boolean) => void) => {
        fingerprint(new Uint8Array(key)).then(
          (fp) => {
            hostKey = fp;
            verify(!o.expected || fp === o.expected);
          },
          () => verify(false),
        );
      },
    });
  });
}

/** Runs one command; its output goes to the book (when given) as it comes. */
function run(conn: Conn, command: string, o: { input?: string; book?: LogBook; timeoutMs: number }): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    conn.exec(command, (err: Error | undefined, stream: Conn) => {
      if (err) return reject(err);
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try {
          stream.close();
        } catch {
          // gone
        }
        reject(new Error("the device stopped answering"));
      }, o.timeoutMs);
      stream.on("data", (d: Uint8Array) => {
        const t = new TextDecoder().decode(d);
        if (stdout.length < 65_536) stdout += t;
        o.book?.write(t, "out");
      });
      stream.stderr.on("data", (d: Uint8Array) => {
        const t = new TextDecoder().decode(d);
        if (stderr.length < 65_536) stderr += t;
        o.book?.write(t, "err");
      });
      stream.on("close", (code: number | null) => {
        clearTimeout(timer);
        o.book?.flush();
        resolve({ code: typeof code === "number" ? code : null, stdout, stderr });
      });
      if (o.input !== undefined) stream.write(o.input);
      stream.end();
    });
  });
}

function finish(job: Job, error: string | null, code: number | null = null): void {
  // Where it stopped, before the state says how it ended.
  job.view.failed_in = error ? job.view.state : null;
  job.view.state = error ? "failed" : "succeeded";
  job.view.error = error;
  job.view.exit_code = code;
  job.view.finished_at = new Date().toISOString();
  // Nothing more to hide from the log: the password and the key go now.
  job.book.close();
  busy.delete(job.view.host);
  log(`job ${job.view.id} ${job.view.action} ${job.view.host}: ${error ? `failed: ${error}` : "done"}`);
}

/** After the checks: the install or the removal, to its end. */
async function carryOn(job: Job, conn: Conn, facts: DeviceFacts, password: string, key: string | null, server: ServerInfo | null): Promise<void> {
  try {
    let command: string;
    if (job.view.action === "install") {
      job.view.state = "installing";
      command = `bash -c ${shellQuote(installScript({ server: server!, key: key!, facts }))}`;
    } else {
      job.view.state = "uninstalling";
      command = uninstallScript(facts);
    }
    const res = await run(conn, command, {
      input: needsPassword(facts) ? `${password}\n` : undefined,
      book: job.book,
      timeoutMs: INSTALL_TIMEOUT_MS,
    });
    if (res.code === 0) finish(job, null, 0);
    else {
      const why = job.book.lastError();
      finish(job, why ?? `The ${job.view.action === "install" ? "install" : "removal"} stopped (exit code ${res.code ?? "unknown"}): see the log.`, res.code);
    }
  } catch (e) {
    finish(job, `The device stopped answering during the ${job.view.action}: ${(e as Error).message}`);
  } finally {
    try {
      conn.end();
    } catch {
      // closed
    }
  }
}

/** What gateway-api sends: every field is checked before it is used. */
interface JobRequest {
  action?: unknown;
  host?: unknown;
  port?: unknown;
  username?: unknown;
  password?: unknown;
  tenant_id?: unknown;
  key?: unknown;
  server?: { url?: unknown };
  expected_host_key?: unknown;
  id?: unknown;
}

async function startJob(req: Request): Promise<Response> {
  const body = (await req.json().catch(() => null)) as JobRequest | null;
  if (!body || typeof body !== "object") return reply({ error: "a JSON body is needed" }, 400);
  const action: JobAction | null = body.action === "install" || body.action === "uninstall" ? body.action : null;
  const host = checkHost(body.host);
  const port = checkPort(body.port);
  const username = checkUser(body.username);
  const password = typeof body.password === "string" ? body.password : "";
  if (!action) return reply({ error: "action must be install or uninstall" }, 400);
  if (!host) return reply({ error: "That is not a device address this server can use." }, 400);
  if (!port) return reply({ error: "The SSH port must be a number from 1 to 65535." }, 400);
  if (!username) return reply({ error: "The username has characters a login name does not." }, 400);
  if (!password || password.length > 512) return reply({ error: "The device's password is needed." }, 400);
  const tenant = typeof body.tenant_id === "string" ? body.tenant_id : "";
  if (!tenant) return reply({ error: "tenant_id is needed" }, 400);
  let key: string | null = null;
  let server: ServerInfo | null = null;
  if (action === "install") {
    key = typeof body.key === "string" && DEVICE_KEY_RE.test(body.key) ? body.key : null;
    server = body.server && typeof body.server.url === "string" ? (body.server as ServerInfo) : null;
    if (!key || !server) return reply({ error: "an install needs the connection key and the server" }, 400);
    if (!SERVER_URL_RE.test(server.url.replace(/\/+$/, ""))) return reply({ error: "the server's address is not one a device can use" }, 400);
  }
  const expected = typeof body.expected_host_key === "string" && body.expected_host_key ? body.expected_host_key : null;
  if (busy.has(host)) return reply({ error: `Something is already being done on ${host}: wait for it to finish.` }, 409);

  prune();
  // The console's id when it gave one (it follows the job by it while this signs in).
  const asked = jobIdFrom(body.id);
  const id = asked && !jobs.has(asked) ? asked : crypto.randomUUID();
  const job: Job = {
    view: {
      id, tenant_id: tenant, action, host, port, username,
      state: "connecting", failed_in: null, step: null, log: [], error: null, host_key: null, device: null, exit_code: null,
      started_at: new Date().toISOString(), finished_at: null,
    },
    book: new LogBook([password, key ?? ""]),
  };
  jobs.set(id, job);
  busy.add(host);
  log(`job ${id} ${action} ${host}:${port} as ${username}`);

  let conn: Conn;
  let facts: DeviceFacts;
  try {
    const signedIn = await connect({
      host, port, username, password, expected,
      onHandshake: () => {
        if (job.view.state === "connecting") job.view.state = "signing_in";
      },
    });
    conn = signedIn.conn;
    job.view.host_key = signedIn.hostKey;
    job.view.state = "checking";
    job.book.note(`Signed in to ${host} (host key ${signedIn.hostKey})`);
    const pre = await run(conn, `sh -c ${shellQuote(PRECHECK)}`, { timeoutMs: CHECK_TIMEOUT_MS });
    const read = readPrecheck(pre.stdout);
    if ("error" in read) throw new Error(`precheck:${read.error}`);
    facts = read;
    job.view.device = { os: facts.os === "Darwin" ? "macOS" : "Linux", arch: facts.arch };
    job.book.note(`It runs ${job.view.device.os} on ${facts.arch}; ${facts.root ? "signed in as root" : facts.sudo === "nopass" ? "sudo without a password" : "sudo with the password"}`);
    if (facts.sudo === "password") {
      const check = await run(conn, SUDO_CHECK, { input: `${password}\n`, timeoutMs: CHECK_TIMEOUT_MS });
      if (check.code !== 0) throw new Error(`precheck:${sudoRefusal(job.book.clean(check.stderr), username)}`);
    }
    // The device downloads the agent from this server and reports to it: it
    // must reach the server's address before anything is installed.
    if (action === "install" && server) {
      const reach = await run(conn, `sh -c ${shellQuote(reachScript(server))}`, { timeoutMs: CHECK_TIMEOUT_MS });
      const problem = readReach(reach.stdout, host, server.url.replace(/\/+$/, ""));
      if (problem) throw new Error(`precheck:${problem}`);
      job.book.note(`It reaches this server at ${server.url.replace(/\/+$/, "")}`);
    }
  } catch (e) {
    const message = (e as Error).message || String(e);
    const error = message.startsWith("precheck:") ? message.slice(9) : connectionError(message, host, port);
    try {
      conn?.end();
    } catch {
      // closed
    }
    finish(job, error);
    return reply({ id, error, host_key: job.view.host_key, failed_in: job.view.failed_in }, 422);
  }

  // The checks passed: the rest takes minutes, and is followed with GET /jobs/:id.
  carryOn(job, conn, facts, password, key, server);
  return reply({ id, host_key: job.view.host_key, device: job.view.device });
}

Deno.serve({ port: PORT, hostname: "0.0.0.0" }, async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/health" && req.method === "GET") {
    return reply({ ok: true, jobs: [...jobs.values()].filter((j) => !j.view.finished_at).length });
  }
  if (!authorized(req)) return reply({ error: "unauthorized" }, 401);
  if (url.pathname === "/jobs" && req.method === "POST") return await startJob(req);
  if (url.pathname === "/https" && req.method === "POST") {
    const ask = readHttpsAsk(await req.json().catch(() => null));
    if ("error" in ask) return reply(ask, 400);
    try {
      return reply(await httpsRequest(ask));
    } catch (e) {
      return reply({ error: (e as Error).message || String(e) }, 502);
    }
  }
  const m = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})$/);
  if (m && req.method === "GET") {
    const job = jobs.get(m[1]);
    return job ? reply(publicView(job)) : reply({ error: "no such job" }, 404);
  }
  return reply({ error: "not found" }, 404);
});

log(`installer listening on :${PORT}`);
