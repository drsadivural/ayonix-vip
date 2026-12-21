/**
 * Adding an AI box or NVR from the console by its address and login: what the
 * installer service (main.ts) runs on the device over SSH, and how it reads
 * and reports the answers. No network or runtime here, so the tests
 * (src/test/device-installer.test.ts) run it as it is.
 *
 * A job signs in to the device, checks what it is (Linux or a Mac, and whether
 * the login may use sudo), then runs the same install the console's command
 * runs (deploy/edge/install.sh) with a fresh connection key, or removes the
 * agent. The password is only ever written to sudo's input, never into a
 * command line, and neither it nor the key appears in the job's log.
 */

export type JobAction = "install" | "uninstall";

/**
 * Where a job is: reaching the device (TCP and the SSH handshake), signing in
 * with the login, checking the device, then installing or removing, to its end.
 */
export type JobState =
  | "connecting"
  | "signing_in"
  | "checking"
  | "installing"
  | "uninstalling"
  | "succeeded"
  | "failed";

const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id the console gave the job, so it can follow it from the start; null for anything else. */
export function jobIdFrom(value: unknown): string | null {
  return typeof value === "string" && JOB_ID_RE.test(value) ? value : null;
}

export interface ServerInfo {
  url: string;
  /** "internal": a self-signed certificate, checked by its fingerprint. */
  tls: "internal" | "public";
  ca_sha256: string | null;
}

/** What the device is, from PRECHECK. */
export interface DeviceFacts {
  os: "Linux" | "Darwin";
  arch: string;
  root: boolean;
  /** How this login becomes root: already is, sudo without a password, sudo with it. */
  sudo: "root" | "nopass" | "password";
}

export const DEVICE_KEY_RE = /^ayx_[A-Za-z0-9_-]{32,64}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_RE = /^[0-9A-Fa-f:]{2,39}$/;
export const SERVER_URL_RE = /^https:\/\/[A-Za-z0-9.:[\]-]+(\/[A-Za-z0-9._~/-]*)?$/;

/** The device's address as typed: an IPv4 or IPv6 address, or a host name. */
export function checkHost(host: unknown): string | null {
  if (typeof host !== "string") return null;
  const h = host.trim().replace(/^\[(.*)\]$/, "$1");
  if (IPV4_RE.test(h)) {
    // Never the server itself, the link-local range or a broadcast address.
    if (/^(0|127)\.|^169\.254\.|^255\.255\.255\.255$/.test(h)) return null;
    return h;
  }
  if (h.includes(":")) return IPV6_RE.test(h) && !/^(::1?|fe[89ab][0-9a-f]?:)/i.test(h) ? h : null;
  // Numbers and dots that are not an IPv4 address ("1.2.3"): resolvers may
  // read them as one anyway.
  if (/^localhost$/i.test(h) || /^[\d.]+$/.test(h)) return null;
  return HOSTNAME_RE.test(h) ? h : null;
}

export function checkPort(port: unknown): number | null {
  const p = port === undefined || port === null || port === "" ? 22 : Number(port);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : null;
}

/** A login name a device would have: no spaces or shell characters. */
export function checkUser(user: unknown): string | null {
  return typeof user === "string" && /^[A-Za-z0-9._][A-Za-z0-9._@-]{0,63}$/.test(user.trim()) ? user.trim() : null;
}

/** A string as one shell word, for sh and bash. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** What the device is: printed as key=value lines; no sudo password asked. */
export const PRECHECK = [
  "printf 'os=%s\\n' \"$(uname -s 2>/dev/null)\"",
  "printf 'arch=%s\\n' \"$(uname -m 2>/dev/null)\"",
  "printf 'uid=%s\\n' \"$(id -u 2>/dev/null)\"",
  "command -v curl >/dev/null 2>&1 && echo curl=yes || echo curl=no",
  "command -v bash >/dev/null 2>&1 && echo bash=yes || echo bash=no",
  "if command -v sudo >/dev/null 2>&1; then if sudo -n true 2>/dev/null; then echo sudo=nopass; else echo sudo=password; fi; else echo sudo=none; fi",
].join("; ");

/** The device's facts from PRECHECK's output, or what is missing in words. */
export function readPrecheck(output: string): DeviceFacts | { error: string } {
  const facts: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const m = line.trim().match(/^(os|arch|uid|curl|bash|sudo)=(.*)$/);
    if (m) facts[m[1]] = m[2].trim();
  }
  if (!facts.os) {
    return {
      error:
        "The device did not answer like Linux or a Mac (a Windows computer?). For Windows, use the install command's Windows installer instead.",
    };
  }
  if (facts.os !== "Linux" && facts.os !== "Darwin") {
    return { error: `The device runs ${facts.os}; the agent installs on Linux and on Macs.` };
  }
  if (facts.curl !== "yes") return { error: "The device has no curl, which the install needs: install it first (sudo apt-get install curl)." };
  if (facts.bash !== "yes") return { error: "The device has no bash, which the install needs." };
  const root = facts.uid === "0";
  if (!root && facts.sudo === "none") {
    return { error: "This login is not root and the device has no sudo: sign in as root, or as a user who may use sudo." };
  }
  return {
    os: facts.os,
    arch: facts.arch || "unknown",
    root,
    sudo: root ? "root" : facts.sudo === "nopass" ? "nopass" : "password",
  };
}

/** How a command runs as root for this login: sudo reads the password from the job's input. */
function asRoot(facts: DeviceFacts): string {
  if (facts.sudo === "root") return "";
  return facts.sudo === "nopass" ? "sudo -n " : "sudo -S -p '' ";
}

/** Whether the job must write the password to the command's input (for sudo -S). */
export function needsPassword(facts: DeviceFacts): boolean {
  return facts.sudo === "password";
}

/** Checks the password works for sudo, before the long install. */
export const SUDO_CHECK = "sudo -S -p '' -v";

/** What sudo's refusal means, in words. */
export function sudoRefusal(stderr: string, user: string): string {
  if (/not in the sudoers|not allowed to|may not run sudo/i.test(stderr)) {
    return `${user} may not use sudo on the device: sign in as root, or as a user in its sudo (admin) group.`;
  }
  if (/incorrect password|sorry, try again|authentication failure/i.test(stderr)) {
    return "The password signs in but sudo does not accept it.";
  }
  if (/a terminal is required|no tty present/i.test(stderr)) {
    return "sudo on the device insists on a terminal: allow it without one (Defaults !requiretty), or sign in as root.";
  }
  return `sudo refused: ${stderr.trim().split(/\r?\n/).pop() || "no reason given"}`;
}

/** How long the device may take to answer the reach check (curl's --connect-timeout), in seconds. */
export const REACH_TIMEOUT_S = 10;

/** The server's address as a device uses it, without a trailing slash; refused if it is not a plain https address. */
function deviceUrl(server: ServerInfo): string {
  const url = server.url.replace(/\/+$/, "");
  if (!SERVER_URL_RE.test(url)) throw new Error("unexpected server address");
  return url;
}

/**
 * Whether the device reaches this server at the address it installs from and
 * reports to: curl's exit code and the HTTP status of /edge/version.json, on
 * one line ("reach=0 200"). Only the path is checked here; the install checks
 * the certificate.
 */
export function reachScript(server: ServerInfo): string {
  const probe = shellQuote(`${deviceUrl(server)}/edge/version.json`);
  return `code=$(curl -sk -o /dev/null --connect-timeout ${REACH_TIMEOUT_S} --max-time 20 -w '%{http_code}' ${probe}); printf 'reach=%s %s\\n' "$?" "$code"`;
}

/** Whether an IPv4 address is in Tailscale's range (100.64.0.0/10). */
function tailscaleAddress(host: string): boolean {
  const m = host.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

/** What to do when the device has no way to the server's address. */
function noRouteAdvice(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    // the address was checked before; no advice on its kind then
  }
  if (tailscaleAddress(host)) {
    return " That is a Tailscale address, which only devices on Tailscale can reach. Deploy the server with --site set to its address on the device's network (--also keeps this one for the console), or install Tailscale on the device.";
  }
  return " The device downloads the agent from that address and reports to it, so it needs a route there: deploy the server with --site set to an address on the device's network, or connect the device to the server's network.";
}

/**
 * What the reach check found, in words: null when the device reaches this
 * server (or the check gave nothing to read, so the install reports itself).
 */
export function readReach(output: string, host: string, url: string): string | null {
  const m = output.match(/reach=(\d+) (\d{3})/);
  if (!m) return null;
  const exit = Number(m[1]);
  const status = Number(m[2]);
  if (exit === 0) {
    return status === 200 ? null : `${url} answered the device at ${host} with HTTP ${status}, not as this server does: is that address this server?`;
  }
  if (exit === 6) return `The device at ${host} cannot look up the name in ${url}.` + noRouteAdvice(url);
  if (exit === 7) return `The device at ${host} cannot connect to this server at ${url}: the connection was refused, or there is no route to it.` + noRouteAdvice(url);
  if (exit === 28) return `The device at ${host} cannot reach this server at ${url}: nothing answered within ${REACH_TIMEOUT_S} seconds.` + noRouteAdvice(url);
  if (exit === 35) return `The device at ${host} reached ${url} but could not open a secure connection there (curl error 35).`;
  return `The device at ${host} cannot reach this server at ${url} (curl error ${exit}).` + noRouteAdvice(url);
}

/** A failed download in the install, said on a "✗" line (the job's error) with curl's own code, then the script ends. */
function failed(what: string, url: string, code: number): string {
  return `{ echo "✗ The device could not download ${what} from ${url} (curl error $?)." >&2; exit ${code}; }`;
}

/**
 * The install, as the console's command runs it (src/lib/edgeInstall.ts,
 * unixCommand): download the server's certificate authority and check its
 * fingerprint (a self-signed server), then the install script against it,
 * and run that as root with the key. Running it on a device that has the
 * agent updates the agent and keeps its pairing.
 */
export function installScript(o: { server: ServerInfo; key: string; facts: DeviceFacts }): string {
  const url = deviceUrl(o.server);
  if (!DEVICE_KEY_RE.test(o.key)) throw new Error("unexpected connection key");
  const root = asRoot(o.facts);
  const lines = ["set -e", 'AYX_DIR="$(mktemp -d)"', "trap 'rm -rf \"$AYX_DIR\"' EXIT", 'cd "$AYX_DIR"'];
  // sudo then always reads the password, so it never stays in the input.
  if (o.facts.sudo === "password") lines.push("sudo -k");
  const key = `AYX_KEY=${shellQuote(o.key)} AYX_URL=${shellQuote(url)}`;
  if (o.server.tls === "internal") {
    const sha = (o.server.ca_sha256 || "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("the server did not give its certificate's fingerprint");
    const check = o.facts.os === "Darwin" ? "shasum -a 256 -c -" : "sha256sum -c -";
    lines.push(
      "echo '→ Downloading the server certificate'",
      `curl -fsSLk --connect-timeout 15 ${shellQuote(`${url}/edge/ca.crt`)} -o ayx-ca.crt || ${failed("the server's certificate", url, 4)}`,
      `echo ${shellQuote(`${sha}  ayx-ca.crt`)} | ${check} >/dev/null || { echo '✗ The server certificate does not match its fingerprint' >&2; exit 3; }`,
      `curl -fsSL --connect-timeout 15 --cacert ayx-ca.crt ${shellQuote(`${url}/edge/install.sh`)} -o ayonix-edge.sh || ${failed("the install script", url, 4)}`,
      `${root}env ${key} AYX_CA="$AYX_DIR/ayx-ca.crt" bash ayonix-edge.sh`,
    );
  } else {
    lines.push(
      `curl -fsSL --connect-timeout 15 ${shellQuote(`${url}/edge/install.sh`)} -o ayonix-edge.sh || ${failed("the install script", url, 4)}`,
      `${root}env ${key} bash ayonix-edge.sh`,
    );
  }
  return lines.join("\n");
}

/** Removes the agent and its pairing (gateway/installer/uninstall.sh --purge, or the Mac's service). */
export function uninstallScript(facts: DeviceFacts): string {
  const root = (facts.sudo === "password" ? "sudo -k; " : "") + asRoot(facts);
  if (facts.os === "Darwin") {
    const steps = [
      "launchctl bootout system/com.ayonix.gateway >/dev/null 2>&1 || true",
      "rm -rf /usr/local/ayonix-gateway /Library/LaunchDaemons/com.ayonix.gateway.plist /usr/local/bin/ayonix-gateway /Library/AyonixGateway",
      "echo 'Removed the agent.'",
    ].join("; ");
    return `${root}sh -c ${shellQuote(steps)}`;
  }
  const fallback = [
    "systemctl disable --now ayonix-gateway 2>/dev/null || true",
    "rm -f /etc/systemd/system/ayonix-gateway.service /usr/local/bin/ayonix-gateway",
    "systemctl daemon-reload 2>/dev/null || true",
    "rm -rf /opt/ayonix-gateway /var/lib/ayonix-gateway",
    "echo 'Removed the agent.'",
  ].join("; ");
  const steps =
    `if [ -x /opt/ayonix-gateway/uninstall.sh ]; then /opt/ayonix-gateway/uninstall.sh --purge; ` +
    `elif [ -e /opt/ayonix-gateway ] || [ -e /var/lib/ayonix-gateway ]; then ${fallback}; ` +
    `else echo 'The agent is not installed on this device.'; fi`;
  return `${root}sh -c ${shellQuote(steps)}`;
}

/** An SSH failure, in words for the person adding the device. */
export function connectionError(message: string, host: string, port: number): string {
  const m = message || "";
  if (/authentication methods failed|auth.*fail|permission denied/i.test(m)) return "The username or password is wrong.";
  if (/host key|hostverifier|host.*verif/i.test(m)) {
    return "The device's identity (its SSH host key) is not the one this server saw when it was added. If the device was replaced or reinstalled, remove it and add it again.";
  }
  if (/ECONNREFUSED|connection refused/i.test(m)) return `Nothing answers SSH at ${host}:${port}: turn on SSH on the device, or check the address and port.`;
  if (/EHOSTUNREACH|ENETUNREACH|no route/i.test(m)) return `This server cannot reach ${host}: it must be on a network the server can reach.`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|resolve/i.test(m)) return `The server cannot find ${host}: use its IP address.`;
  if (/timed? ?out|ETIMEDOUT|handshake/i.test(m)) return `${host} does not answer on port ${port}: check the address, that the device is on, and that SSH is on.`;
  if (/no matching|algorithm/i.test(m)) return `The device's SSH offers nothing this server can use (${m}).`;
  return `Could not sign in to ${host}: ${m}`;
}

/** Strips terminal colours and control characters, and hides the secrets. */
export class LogBook {
  private lines: string[] = [];
  /** Each stream's unfinished line (stdout and stderr arrive interleaved). */
  private partial = new Map<string, string>();
  /** The last "→ …" step the install printed. */
  step: string | null = null;
  /** The job is over: nothing more is written, and the secrets are let go. */
  private closed = false;

  constructor(private secrets: string[], private max = 200) {
    this.secrets = secrets.filter((s) => s && s.length >= 3).sort((a, b) => b.length - a.length);
  }

  clean(text: string): string {
    // Terminal escapes and control characters: matching them is the point.
    let t = text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[()][0-9A-Za-z]/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
    for (const s of this.secrets) t = t.split(s).join("***");
    return t;
  }

  /** Output as it arrives: whole lines are kept; a progress bar's \r rewrites its line. */
  write(chunk: string, stream = "out"): void {
    if (this.closed) return;
    const text = (this.partial.get(stream) ?? "") + chunk.replace(/\r\n/g, "\n");
    const parts = text.split("\n");
    let rest = parts.pop() ?? "";
    for (const raw of parts) this.add(raw.includes("\r") ? raw.slice(raw.lastIndexOf("\r") + 1) : raw);
    if (rest.length > 4000) {
      this.add(rest);
      rest = "";
    }
    this.partial.set(stream, rest);
  }

  /** The end of the output: whatever is left without a newline. */
  flush(): void {
    for (const rest of this.partial.values()) if (rest) this.add(rest);
    this.partial.clear();
  }

  note(line: string): void {
    if (!this.closed) this.add(line);
  }

  /** The job has ended: keep what is left, then forget the password and the key. */
  close(): void {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    this.secrets = [];
  }

  private add(raw: string): void {
    const line = this.clean(raw).trimEnd();
    if (!line.trim()) return;
    const m = line.match(/^\s*[→>]\s+(.+)$/);
    if (m) this.step = m[1].trim();
    this.lines.push(line.length > 500 ? `${line.slice(0, 500)}…` : line);
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  tail(n = 40): string[] {
    return this.lines.slice(-n);
  }

  /** The last line that reads like the install's own error ("✗ …"), if any. */
  lastError(): string | null {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const m = this.lines[i].match(/^\s*✗\s*(.+)$/);
      if (m) return m[1].trim();
    }
    return null;
  }
}

/** A host key's fingerprint as OpenSSH prints it: SHA256:<base64 without padding>. */
export async function fingerprint(key: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(key)));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return `SHA256:${btoa(bin).replace(/=+$/, "")}`;
}

/** What GET /jobs/:id gives: the job without its secrets. */
export interface JobView {
  id: string;
  tenant_id: string;
  action: JobAction;
  host: string;
  port: number;
  username: string;
  state: JobState;
  /** Where a failed job stopped: connecting, signing_in, checking, installing or uninstalling. */
  failed_in: JobState | null;
  step: string | null;
  log: string[];
  error: string | null;
  host_key: string | null;
  device: { os: string; arch: string } | null;
  exit_code: number | null;
  started_at: string;
  finished_at: string | null;
}
