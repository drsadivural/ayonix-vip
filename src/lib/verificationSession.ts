/**
 * What Verification remembers between visits, so the operator never has to
 * reopen cameras: which tiles were open, and whether the webcam was on (and
 * which camera it was).
 *
 * The page is kept alive while the app is open (LicensedShell), so moving
 * between menus or windows never stops the camera. This covers the rest:
 * a reload, signing in again, reopening the browser — Verification comes back
 * with the same tiles and turns the webcam back on by itself. Only pressing
 * Stop forgets the webcam.
 *
 * Per browser (localStorage). Storage can be unavailable (private windows,
 * blocked site data); then nothing is remembered and nothing breaks.
 */

const CAMERAS_KEY = "ayonix.verification.cameras";
const WEBCAM_KEY = "ayonix.verification.webcam";
const MAX_TILES = 4;

export interface WebcamMemory {
  on: boolean;
  deviceId?: string;
}

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: nothing is remembered */
  }
}

/** The camera tiles that were open, "webcam" included. */
export function loadOpenCameras(): string[] {
  const value = read(CAMERAS_KEY);
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, MAX_TILES);
}

export function saveOpenCameras(ids: string[]): void {
  write(CAMERAS_KEY, ids.slice(0, MAX_TILES));
}

export function loadWebcam(): WebcamMemory {
  const value = read(WEBCAM_KEY) as Partial<WebcamMemory> | null;
  if (!value || typeof value !== "object") return { on: false };
  return {
    on: value.on === true,
    deviceId: typeof value.deviceId === "string" && value.deviceId ? value.deviceId : undefined,
  };
}

export function saveWebcam(memory: WebcamMemory): void {
  write(WEBCAM_KEY, memory);
}
