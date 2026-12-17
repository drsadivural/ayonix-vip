/**
 * Edge devices (AI boxes, NVRs, gateways): what each camera role means, and
 * the install command the console gives for a new device.
 *
 * The server's half is supabase/functions/gateway-api (POST /connection-codes
 * makes the code and key; /gateways/pair redeems them) and deploy/edge (the
 * scripts the commands download). The device's half is gateway/service/edge.
 */

export type EdgeKind = "aibox" | "nvr" | "gateway";
export type EdgePlatform = "linux" | "macos" | "windows";
export type EdgeRole = "detection" | "extraction" | "recognition";

export const KIND_LABEL: Record<EdgeKind, string> = {
  aibox: "AI box",
  nvr: "NVR",
  gateway: "Gateway",
};

export const PLATFORM_LABEL: Record<EdgePlatform, string> = {
  windows: "Windows",
  macos: "Mac",
  linux: "Linux",
};

export const ROLE_INFO: Record<EdgeRole, { label: string; short: string; detail: string }> = {
  detection: {
    label: "Face detection",
    short: "DET",
    detail:
      "The device finds and follows faces and sends each one's best view, with its landmarks, to the server, which makes the template and matches it.",
  },
  extraction: {
    label: "Face feature extraction",
    short: "EXT",
    detail:
      "The device also makes the face template with its own engine and sends only that to the server for matching. Needs the Ayonix engine on the device.",
  },
  recognition: {
    label: "Face recognition",
    short: "REC",
    detail:
      "The device keeps a copy of the gallery, matches on the spot, and sends its results; alerts go out through the server. Needs the Ayonix engine on the device.",
  },
};

export const EDGE_ROLES: EdgeRole[] = ["detection", "extraction", "recognition"];

/** What POST /connection-codes returns. */
export interface ConnectionCode {
  id: string;
  name: string | null;
  kind: EdgeKind;
  platform: EdgePlatform;
  expires_at: string;
  /** The short code, "ABCD-EFGH-JKLM": typed into the Windows installer. */
  code: string;
  /** The long key, "ayx_…": the Linux and Mac command carries it. Shown once. */
  key: string;
  server: ServerInfo;
}

export interface ServerInfo {
  url: string;
  /** "internal": the server's certificate is its own (self-signed), checked by its fingerprint. */
  tls: "internal" | "public";
  ca_sha256: string | null;
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The one-line install for Linux or a Mac.
 *
 * A server with its own certificate authority: fetch it without checking
 * (there is nothing to check it against yet), check its fingerprint, which
 * came here over the console's trusted connection, and check everything
 * after against it.
 */
export function unixCommand(platform: "linux" | "macos", code: Pick<ConnectionCode, "key" | "server">): string {
  const url = code.server.url.replace(/\/+$/, "");
  const run = `sudo AYX_KEY=${shellQuote(code.key)} AYX_URL=${url}`;
  if (code.server.tls !== "internal") {
    return `curl -fsSL ${url}/edge/install.sh -o ayonix-edge.sh && ${run} bash ayonix-edge.sh`;
  }
  if (!code.server.ca_sha256) {
    throw new Error("The server did not give its certificate's fingerprint");
  }
  const check = platform === "macos" ? "shasum -a 256 -c -" : "sha256sum -c -";
  return [
    `curl -fsSLk ${url}/edge/ca.crt -o ayx-ca.crt`,
    `echo "${code.server.ca_sha256}  ayx-ca.crt" | ${check}`,
    `curl -fsSL --cacert ayx-ca.crt ${url}/edge/install.sh -o ayonix-edge.sh`,
    `${run} AYX_CA=ayx-ca.crt bash ayonix-edge.sh`,
  ].join(" && ");
}

/**
 * The Windows installer: a .cmd that runs deploy/edge/install.ps1 with the
 * server's address (and its own certificate, if it has one) and the
 * connection code written in. It asks Windows for administrator rights, then
 * shows the code to confirm before installing. The code works once, for 24
 * hours: the file is as private as the Linux command.
 */
export function windowsInstaller(opts: { url: string; caPem: string | null; script: string; code?: string | null }): string {
  const url = opts.url.replace(/\/+$/, "");
  if (!/^https:\/\/[A-Za-z0-9.:[\]-]+(\/[A-Za-z0-9._~/-]*)?$/.test(url)) throw new Error("unexpected server address");
  const code = opts.code?.trim() ?? "";
  if (code && !/^[A-Z0-9-]{4,40}$/.test(code)) throw new Error("unexpected connection code");
  const ca = opts.caPem?.trim() ?? "";
  if (ca && !/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s-]+-----END CERTIFICATE-----$/.test(ca)) {
    throw new Error("the server certificate is not a PEM certificate");
  }
  const header = [
    "@echo off",
    "rem Ayonix FRS - add this computer as an AI box or NVR.",
    "setlocal",
    'set "AYX_SELF=%~f0"',
    "net session >nul 2>&1",
    "if errorlevel 1 (",
    "  echo Asking Windows for administrator rights...",
    '  powershell -NoProfile -Command "Start-Process -FilePath $env:AYX_SELF -Verb RunAs"',
    "  exit /b",
    ")",
    // The PowerShell below starts at the marker line; cmd never reads past exit.
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$f=[IO.File]::ReadAllText($env:AYX_SELF); $i=$f.IndexOf('#'+'AYONIX-PS'); iex $f.Substring($i)"`,
    "pause",
    "exit /b",
    "#AYONIX-PS",
    `$AyxUrl = '${url}'`,
  ];
  if (code) header.push(`$AyxCode = '${code}'`);
  if (ca) header.push("$AyxCaPem = @'", ca.replace(/\r?\n/g, "\r\n"), "'@");
  return header.join("\r\n") + "\r\n" + opts.script.replace(/\r?\n/g, "\r\n");
}

/** SHA-256 of text, in hex (the CA's fingerprint, as the server gives it). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What a device reports in its heartbeat (gateway/service/edge/manager.py). */
export interface DeviceCapabilities {
  agent?: string;
  roles?: EdgeRole[];
  detector?: { ok?: boolean; detail?: string };
  engine?: { state?: string; name?: string | null; model_version?: string | null; detail?: string | null };
}

export interface CameraRunStats {
  state?: string;
  /** Face searches a second. */
  fps?: number;
  /** Frames a second the camera's stream delivers (agents from 2a47d0f on). */
  source_fps?: number;
  /** Live view frames a second, while somebody watches. */
  preview_fps?: number;
  faces?: number;
  reports?: number;
  last_error?: string | null;
  send_error?: string | null;
  effective_role?: EdgeRole;
  fallback?: string | null;
  last_sent_at?: string;
}

export interface DeviceStats {
  cameras?: Record<string, CameraRunStats>;
  counters?: Record<string, number>;
  gallery?: { size?: number; model_version?: string | null };
  config_error?: string | null;
  at?: string;
}

/** The roles a device can take now, from what it last reported. */
export function deviceRoles(caps: DeviceCapabilities | null | undefined): EdgeRole[] {
  return (caps?.roles ?? []).filter((r): r is EdgeRole => (EDGE_ROLES as string[]).includes(r));
}
