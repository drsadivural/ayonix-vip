/**
 * How the Cameras page lists its cameras: under the device that reads each
 * one (an AI box, a gateway, or the server itself), or as one list that says
 * on each camera which device manages it. An NVR's channels go with the NVR.
 */
import type { CameraRow } from "@/hooks/useCameras";
import type { Gateway } from "@/hooks/useGateways";

export type CameraGrouping = "gateways" | "cameras";

export const CAMERA_GROUPING_KEY = "ayonix:cameras:group-by";

/** The list's grouping as last chosen in this browser; by camera at first. */
export function readGrouping(): CameraGrouping {
  try {
    return localStorage.getItem(CAMERA_GROUPING_KEY) === "gateways" ? "gateways" : "cameras";
  } catch {
    return "cameras";
  }
}

export function saveGrouping(grouping: CameraGrouping) {
  try {
    localStorage.setItem(CAMERA_GROUPING_KEY, grouping);
  } catch {
    // Private windows: the choice lasts as long as the page.
  }
}

/** The section of cameras no device reads (webcams, cameras the server reads). */
export const SERVER_SECTION = "server";

export const isNvr = (c: Pick<CameraRow, "kind">) => c.kind === "NVR";

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Channels in their NVR's order (CH 1, CH 2 … CH 10), then by name. */
function byChannel(a: CameraRow, b: CameraRow) {
  const ca = a.channel_number ?? Number.MAX_SAFE_INTEGER;
  const cb = b.channel_number ?? Number.MAX_SAFE_INTEGER;
  return ca === cb ? byName(a, b) : ca - cb;
}

export interface NvrGroup {
  nvr: CameraRow;
  channels: CameraRow[];
}

/** A set of cameras: the NVRs with their channels, and the cameras on their own. */
export interface CameraSet {
  nvrs: NvrGroup[];
  cameras: CameraRow[];
}

/** NVRs with their channels; a channel whose NVR is not in the set stands alone. */
export function splitNvrs(rows: CameraRow[]): CameraSet {
  const nvrs = rows.filter(isNvr).sort(byName);
  const ids = new Set(nvrs.map((n) => n.id));
  const channels = new Map<string, CameraRow[]>();
  const cameras: CameraRow[] = [];
  for (const c of rows) {
    if (isNvr(c)) continue;
    const parent = c.parent_camera_id;
    if (parent && ids.has(parent)) channels.set(parent, [...(channels.get(parent) ?? []), c]);
    else cameras.push(c);
  }
  return {
    nvrs: nvrs.map((nvr) => ({ nvr, channels: (channels.get(nvr.id) ?? []).sort(byChannel) })),
    cameras: cameras.sort(byName),
  };
}

/** The devices a camera can be on: revoked ones are gone. */
function liveDevices(devices: Gateway[]): Gateway[] {
  return devices.filter((d) => d.status !== "REVOKED").sort(byName);
}

/** Where a camera is read: its NVR's device for a channel, else its own. */
function homeOf(c: CameraRow, rows: Map<string, CameraRow>, devices: Set<string>): string {
  const nvr = c.parent_camera_id ? rows.get(c.parent_camera_id) : undefined;
  const gateway = (nvr && isNvr(nvr) ? nvr.gateway_id : null) ?? c.gateway_id;
  return gateway && devices.has(gateway) ? gateway : SERVER_SECTION;
}

export interface DeviceSection {
  /** The device's id, or SERVER_SECTION. */
  id: string;
  name: string;
  device: Gateway | null;
  set: CameraSet;
  /** Its cameras, an NVR's channels included and the NVR itself not. */
  count: number;
}

/**
 * The cameras under the device that reads each: the server's own first (when
 * it has any), then every device by name, those with no cameras yet as well.
 */
export function groupByDevice(devices: Gateway[], cameras: CameraRow[]): DeviceSection[] {
  const live = liveDevices(devices);
  const ids = new Set(live.map((d) => d.id));
  const rows = new Map(cameras.map((c) => [c.id, c]));
  const homes = new Map<string, CameraRow[]>();
  for (const c of cameras) {
    const home = homeOf(c, rows, ids);
    homes.set(home, [...(homes.get(home) ?? []), c]);
  }
  const section = (id: string, name: string, device: Gateway | null): DeviceSection => {
    const mine = homes.get(id) ?? [];
    return { id, name, device, set: splitNvrs(mine), count: mine.filter((c) => !isNvr(c)).length };
  };
  const server = section(SERVER_SECTION, "Server", null);
  return [...(server.count > 0 || server.set.nvrs.length > 0 ? [server] : []), ...live.map((d) => section(d.id, d.name, d))];
}

export interface Manager {
  /** The device that reads the camera, or null for the server. */
  device: Gateway | null;
  /** The NVR the camera is a channel of, if it is one. */
  nvr: CameraRow | null;
}

/** Which device manages each camera, by the camera's id. */
export function managers(devices: Gateway[], cameras: CameraRow[]): Map<string, Manager> {
  const live = liveDevices(devices);
  const byId = new Map(live.map((d) => [d.id, d]));
  const ids = new Set(byId.keys());
  const rows = new Map(cameras.map((c) => [c.id, c]));
  return new Map(
    cameras.map((c) => {
      const parent = c.parent_camera_id ? rows.get(c.parent_camera_id) : undefined;
      const home = homeOf(c, rows, ids);
      return [c.id, { device: home === SERVER_SECTION ? null : byId.get(home) ?? null, nvr: parent && isNvr(parent) ? parent : null }];
    }),
  );
}

/** Every camera in one list by name (an NVR is not a camera: its channels are). */
export function flatCameras(cameras: CameraRow[]): CameraRow[] {
  return cameras.filter((c) => !isNvr(c)).sort(byName);
}

// ── The gateway chosen at the top of the page ─────────────────
// "" is every camera; SERVER_SECTION the cameras no device reads; otherwise a
// device's id. The page lists only the chosen scope's cameras, and the chosen
// device is the one that runs Auto Scan, Add NVR and stream checks.

/** One choice in the gateway list: the server's own cameras, or a device. */
export interface GatewayScope {
  /** SERVER_SECTION, or the device's id. */
  id: string;
  name: string;
  /** Whether it can run commands (the server's own section always can). */
  online: boolean;
}

/** What the gateway list offers: as the sections, the server's own first (when it reads any), then every device. */
export function gatewayScopes(sections: DeviceSection[]): GatewayScope[] {
  return sections.map((s) => ({ id: s.id, name: s.name, online: s.device ? s.device.status === "ONLINE" : true }));
}

/** The cameras a scope shows: every camera for "", else those read where the scope says (an NVR's channels with their NVR). */
export function camerasIn(scope: string, devices: Gateway[], cameras: CameraRow[]): CameraRow[] {
  if (!scope) return cameras;
  const ids = new Set(liveDevices(devices).map((d) => d.id));
  const rows = new Map(cameras.map((c) => [c.id, c]));
  return cameras.filter((c) => homeOf(c, rows, ids) === scope);
}

/** The sections a scope shows: all of them for "", else the one it names. */
export function sectionsIn(scope: string, sections: DeviceSection[]): DeviceSection[] {
  return scope ? sections.filter((s) => s.id === scope) : sections;
}

/**
 * The device that runs Auto Scan, Add NVR and stream checks: the chosen
 * device when it is online, none when it is offline; with every camera (or
 * the server's own) shown, the first online device. "" when there is none.
 */
export function actionGatewayId(scope: string, online: ReadonlyArray<Pick<Gateway, "id">>): string {
  if (scope && scope !== SERVER_SECTION) return online.some((g) => g.id === scope) ? scope : "";
  return online[0]?.id ?? "";
}
