/**
 * Adding an NVR (AddNvrDialog): the makers, how each answers ONVIF, a
 * stream in words, why a check failed, and the channels as POST /nvrs takes
 * them.
 */
import type { GatewayCommand, NvrChannel, NvrStream } from "@/hooks/useGateways";
import type { EdgeRole } from "@/lib/edgeInstall";

export type NvrVendor = "hikvision" | "dahua" | "onvif";

export const VENDOR_LABEL: Record<NvrVendor, string> = { hikvision: "Hikvision", dahua: "Dahua", onvif: "Other (ONVIF)" };

/** How each maker's NVR answers ONVIF. */
export const VENDOR_HINT: Record<NvrVendor, string> = {
  hikvision:
    "Turn ONVIF on in the NVR (Configuration → Network → Advanced → Integration Protocol) and add an ONVIF user there: sign in with that user.",
  dahua: "Dahua NVRs answer ONVIF with their own login (admin, or a user with the rights to view live video).",
  onvif: "Any NVR that answers ONVIF: sign in with a user allowed to view live video.",
};

/** A stream in words: its picture, codec and frame rate. */
export function streamFacts(s: NvrStream | null | undefined): string {
  if (!s) return "—";
  const parts = [
    s.width && s.height ? `${s.width} × ${s.height}` : null,
    s.codec ?? null,
    s.fps ? `${s.fps} fps` : null,
    s.bitrate_kbps ? (s.bitrate_kbps >= 1000 ? `${(s.bitrate_kbps / 1000).toFixed(1)} Mbit/s` : `${s.bitrate_kbps} kbit/s`) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : s.name;
}

/** Why the check failed, in words (an agent too old for it says so). */
export function nvrCheckError(cmd: GatewayCommand | undefined): string | null {
  if (!cmd || cmd.status !== "ERROR") return null;
  const e = cmd.error || "The check failed";
  if (/unknown command type/i.test(e)) {
    return "This device's agent is too old to check NVRs: update it (Modify → Update the agent, or its update icon), then check again.";
  }
  return e;
}

/** The channels to add, as POST /nvrs takes them. */
export function chosenChannels(
  channels: NvrChannel[], chosen: Set<number>, stream: "main" | "sub", role: EdgeRole, nvrName: string,
) {
  return channels
    .filter((c) => chosen.has(c.channel_number))
    .map((c) => {
      const pick = stream === "sub" && c.sub ? c.sub : c.main;
      const other = pick === c.main ? c.sub : c.main;
      return {
        channel_number: c.channel_number,
        name: `${nvrName} CH ${c.channel_number}`.slice(0, 100),
        rtsp_url: pick.stream,
        substream_url: other?.stream ?? null,
        edge_role: role,
      };
    });
}
