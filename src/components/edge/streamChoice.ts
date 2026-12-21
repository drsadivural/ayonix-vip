/**
 * A new camera's streams, as the Configure cameras dialog offers them: their
 * names and what each gives in words, and when two addresses are one stream.
 * Apart from helpers.ts, which the sidebar's device tree loads with every
 * page: only the dialog needs these.
 */
import type { CameraStream } from "@/hooks/useGateways";

/** The agent from which a camera check lists the camera's streams, to choose one. */
export const STREAM_CHOICE_AGENT = "1.0.100";

/** A stream's name in words: the camera's own ("mainStream", "Profile_2") made plain where it says which it is. */
export function streamLabel(s: Pick<CameraStream, "name">): string {
  const n = s.name || "";
  if (/main/i.test(n)) return "Main stream";
  if (/sub/i.test(n)) return "Sub stream";
  if (/second|2nd/i.test(n)) return "Second stream";
  if (/third|3rd/i.test(n)) return "Third stream";
  return n || "Stream";
}

/** What a stream gives, as far as the camera said: picture, codec, frame rate, bitrate. */
export function describeStream(s: CameraStream): string {
  const parts: string[] = [];
  if (s.width && s.height) parts.push(`${s.width} × ${s.height}`);
  if (s.codec) parts.push(s.codec);
  if (s.fps) parts.push(`${s.fps} fps`);
  if (s.bitrate_kbps) parts.push(s.bitrate_kbps >= 1000 ? `${(s.bitrate_kbps / 1000).toFixed(1)} Mbit/s` : `${s.bitrate_kbps} kbit/s`);
  return parts.join(" · ");
}

const DEFAULT_PORTS: Record<string, string> = { "rtsp:": "554", "rtsps:": "322", "http:": "80", "https:": "443" };

/** Whether two addresses open the same stream: as the device decides (edge/streams.py same_stream). */
export function sameStream(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  let ua: URL, ub: URL;
  try {
    ua = new URL(a);
    ub = new URL(b);
  } catch {
    return a === b;
  }
  const port = (u: URL) => u.port || DEFAULT_PORTS[u.protocol] || "";
  if (ua.hostname.toLowerCase() !== ub.hostname.toLowerCase() || port(ua) !== port(ub)) return false;
  if (ua.pathname.replace(/\/+$/, "") !== ub.pathname.replace(/\/+$/, "")) return false;
  const pairs = (u: URL) => new Set([...u.searchParams].map(([k, v]) => `${k.toLowerCase()}=${v}`));
  const qa = pairs(ua), qb = pairs(ub);
  const within = (x: Set<string>, y: Set<string>) => [...x].every((p) => y.has(p));
  return within(qa, qb) || within(qb, qa);
}

/** A stream's address without its login and the "profile" its ONVIF profile adds (Hikvision names each profile there). */
function streamKey(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (k.toLowerCase() === "profile") u.searchParams.delete(k);
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * A camera's streams, each once. A video management system can add its own
 * profiles to a camera ("hdwitnessP", "hdwitnessS") that reuse the camera's
 * streams: the same address and picture under another name. The first of
 * each is kept, and is the default if either was.
 */
export function distinctStreams(streams: CameraStream[]): CameraStream[] {
  const out: CameraStream[] = [];
  for (const s of streams) {
    const at = out.findIndex(
      (o) =>
        streamKey(o.stream) === streamKey(s.stream) && o.width === s.width && o.height === s.height &&
        (o.codec ?? null) === (s.codec ?? null) && (o.fps ?? null) === (s.fps ?? null),
    );
    if (at < 0) out.push({ ...s });
    else if (s.default) out[at] = { ...out[at], default: true };
  }
  return out;
}
