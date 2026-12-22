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
      "The device picks each face's best view, makes its template with its own face engine, and sends the template to the server, which matches it.",
  },
  recognition: {
    label: "Face recognition",
    short: "REC",
    detail:
      "The device keeps a copy of the face database, matches each face's best view itself, and sends the results; alerts go out through the server.",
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
  /** Its face engine: one set on the device, or its built-in one (agents from 1.0.96), whose files it
   * fetches from the server: none, available, downloading (progress), loading, ready or error. */
  engine?: {
    state?: string;
    name?: string | null;
    model_version?: string | null;
    detail?: string | null;
    progress?: number;
    builtin?: boolean;
    backend?: string;
  };
  /** It updates itself when the console asks (agents from 1.0.97, Linux; gateway/service/self_update.py). */
  self_update?: boolean;
  /** What it has for video and faces (agents from 1.0.102; gateway/service/edge/hardware.py). */
  hardware?: DeviceHardware;
}

/** A device's board, processor, hardware video decoders and AI accelerators, as it reports them. */
export interface DeviceHardware {
  /** "Raspberry Pi 4 Model B Rev 1.5", or the PC's. */
  board?: string | null;
  /** rpi3, rpi4, rpi5, rpi, jetson or generic. */
  kind?: string;
  cores?: number;
  /** ARM's SIMD instructions, which OpenCV and ONNX Runtime use. */
  neon?: boolean;
  memory_mb?: number;
  /** Its hardware video decoders (V4L2); `used` when the gateway decodes with it; the biggest picture it takes ("1920x1080"; agents from 1.0.103). */
  decoders?: { codec: string; device: string; usable: boolean; used: boolean; budget_mpx?: number; max_size?: string }[];
  /** FFmpeg's version, or null when it has none. */
  ffmpeg?: string | null;
  accelerators?: { kind: string; name: string; bus?: string; tops?: number; usb_mbps?: number; device?: string }[];
  /** A Raspberry Pi's firmware: too hot, or too little power. */
  throttled?: { value: string; flags: string[] };
  /** Per codec: megapixels a second its cameras decode in hardware, of what the decoder gets through. */
  decoding?: Record<string, { used_mpx: number; budget_mpx: number }>;
  notes?: string[];
  error?: string;
}

/** How an update the console asked for is going, as the device reports it (stats.update). */
export interface AgentUpdateReport {
  state: "requested" | "running" | "done" | "failed";
  detail?: string;
  version?: string;
  at: string;
}

/** How the device itself is doing (gateway/service/edge/sysinfo.py), with each heartbeat. */
export interface SystemState {
  cpu?: { percent?: number | null; cores?: number | null; load1?: number };
  memory?: { total?: number; available?: number; used?: number; percent?: number } | null;
  disk?: { path?: string; total?: number; free?: number; used?: number; percent?: number | null } | null;
  /** Graphics cards and AI accelerators (NPUs), with their load. */
  accelerators?: { name: string; kind?: "gpu" | "npu"; percent?: number | null; memory_used?: number | null; memory_total?: number | null; temperature?: number | null }[];
  /** Processor temperature, degrees Celsius. */
  temperature?: number;
  uptime?: number;
  /** "Raspberry Pi 5 Model B Rev 1.0", or the PC's maker and model. */
  model?: string;
  machine?: string;
  at?: string;
  error?: string;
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
  /** How its stream is decoded: "hardware H.265 (drm)", "software H.264" (agents from 1.0.102). */
  decoder?: string;
  /** Why it decodes in software though the device has a decoder for its codec (that decoder is full). */
  decode_note?: string;
  /** Frames a second decoded of what the camera sends: the searches' rate, or live view's. */
  decoded_fps?: number;
  /** Searches left out because nothing moved and nobody was being followed. */
  still_skipped?: number;
  stream?: { codec?: string; width?: number; height?: number; fps?: number };
}

export interface DeviceStats {
  cameras?: Record<string, CameraRunStats>;
  counters?: Record<string, number>;
  gallery?: { size?: number; model_version?: string | null };
  config_error?: string | null;
  system?: SystemState;
  update?: AgentUpdateReport;
  at?: string;
}

/** The company's face database as devices see it (gateway-api GET /edge-gallery). */
export interface GalleryFacts {
  faces: number;
  recognition_limit: number;
  recognition_allowed: boolean;
  recognition_reason: string | null;
  engines: string[];
  device_engine: string | null;
  device_templates?: { photos: number; missing: number; unreadable: number };
}

/** The agent version from which devices have their own face engine built in. */
export const BUILTIN_ENGINE_AGENT = "1.0.96";

/** "1.0.96" >= "1.0.95": numbers compared part by part; an unknown version is old. */
export function agentAtLeast(version: string | null | undefined, wanted: string): boolean {
  if (!version) return false;
  const a = version.replace(/^v/, "").split(".").map((p) => parseInt(p, 10) || 0);
  const b = wanted.split(".").map((p) => parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

export interface ModeState {
  available: boolean;
  /** Why not, when it is not available. */
  reason: string | null;
  /** Worth knowing when it is. */
  note: string | null;
}

const upperFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * What each face processing mode can do on this device now, and why not:
 * from what the device last reported (its roles and engine), its agent's
 * version, and the company's face database (the recognition limit).
 */
export function modeStates(
  device: { capabilities?: DeviceCapabilities | null; version?: string | null } | null | undefined,
  gallery: GalleryFacts | null | undefined,
): Record<EdgeRole, ModeState> {
  const caps = device?.capabilities ?? null;
  const roles = deviceRoles(caps);
  const eng = caps?.engine ?? {};
  const out = {} as Record<EdgeRole, ModeState>;
  out.detection = roles.includes("detection")
    ? { available: true, reason: null, note: null }
    : { available: false, reason: caps?.detector?.detail ? `Face detection is not working on this device: ${caps.detector.detail}.` : "This device has not reported that it can detect faces yet.", note: null };

  let engineNote: string | null = null;
  if (eng.builtin && eng.state === "available") engineNote = "The first time, the device fetches its face engine from the server (about 190 MB).";
  else if (eng.state === "downloading") engineNote = `The device is fetching its face engine from the server (${eng.progress ?? 0}%); until then its faces go to the server.`;
  else if (eng.state === "loading") engineNote = "The device is starting its face engine.";
  const missing = gallery?.device_templates?.missing ?? 0;
  if (missing > 0 && gallery?.device_engine && eng.model_version === gallery.device_engine) {
    engineNote = [engineNote, `The server is still preparing the face database for devices: ${missing.toLocaleString("en-US")} photo${missing === 1 ? "" : "s"} to go.`].filter(Boolean).join(" ");
  }

  let engineReason: string | null = null;
  if (!roles.includes("extraction")) {
    if (!agentAtLeast(device?.version, BUILTIN_ENGINE_AGENT) && !(eng.state === "ready" && !eng.builtin)) {
      engineReason = `This device's agent${device?.version ? ` (${device.version})` : ""} has no face engine of its own: update the agent (Modify → Update the agent) to run this on the device.`;
    } else if (eng.state === "error") {
      engineReason = `The device's face engine could not start: ${eng.detail ?? "unknown error"}.`;
    } else if (!eng.state || eng.state === "none") {
      engineReason = "The server has no face engine for devices yet: install the ArcFace models on the server (sudo ayonix-frs install-arcface), then deploy again.";
    } else {
      engineReason = "This device cannot make face templates yet.";
    }
  }
  out.extraction = engineReason ? { available: false, reason: engineReason, note: null } : { available: true, reason: null, note: engineNote };
  if (engineReason) {
    out.recognition = { available: false, reason: engineReason, note: null };
  } else if (gallery && !gallery.recognition_allowed) {
    out.recognition = { available: false, reason: `Off: ${upperFirst(gallery.recognition_reason ?? "the server keeps face recognition on the server")}.`, note: null };
  } else {
    out.recognition = { available: true, reason: null, note: engineNote };
  }
  return out;
}

/** The roles a device can take now, from what it last reported. */
export function deviceRoles(caps: DeviceCapabilities | null | undefined): EdgeRole[] {
  return (caps?.roles ?? []).filter((r): r is EdgeRole => (EDGE_ROLES as string[]).includes(r));
}
