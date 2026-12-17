/**
 * Match alerts: somebody in the gallery was recognised by a camera.
 *
 * Every recognition is a row in verification_logs (a camera on an AI box or
 * gateway, the server's own recognition, a browser webcam). The console
 * listens for new ones (MatchAlertsProvider) and turns a match into an alert:
 * a pop-up, a sound, a desktop notification while the console is in the
 * background, and an entry under the bell in the top bar.
 *
 * A person standing in front of a camera is recognised again and again; the
 * same person on the same camera within REPEAT_WINDOW_MS is one alert whose
 * count goes up, not a new pop-up each time.
 *
 * This file is the logic only (no React, no network), tested as such.
 */
import type { PersonCategory } from "@/types/verification";

export const REPEAT_WINDOW_MS = 60_000;
export const MAX_ALERTS = 50;
export const SETTINGS_KEY = "ayonix.matchAlerts";

export interface AlertSettings {
  /** A pop-up in the console for each new match. */
  popups: boolean;
  /** A short chime with it. */
  sound: boolean;
  /** A system notification while the console is in a background tab or window. */
  desktop: boolean;
}

export const DEFAULT_SETTINGS: AlertSettings = { popups: true, sound: false, desktop: false };

/** One recognition, from a verification_logs row. */
export interface Sighting {
  eventId: string;
  personId: string;
  name: string;
  category: PersonCategory;
  cameraId: string | null;
  cameraName: string;
  confidence: number;
  photo: string | null;
  at: string;
}

export interface MatchAlert extends Sighting {
  /** Times this person was recognised on this camera while the alert was current. */
  count: number;
  read: boolean;
}

/** A person's watchlist category from their tags. A Blacklist tag outranks
 *  every other: an alert must never understate it. */
export function categoryOf(tags: unknown): PersonCategory {
  const list = Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase()) : [];
  if (list.includes("blacklist")) return "Blacklist";
  if (list.includes("vip")) return "VIP";
  if (list.includes("employee")) return "Employee";
  return "Guest";
}

export interface LogRow {
  id: string;
  created_at: string;
  camera_id: string | null;
  person_id: string | null;
  matched: boolean | null;
  confidence: number | null;
  thumbnail_url: string | null;
  metadata?: Record<string, unknown> | null;
  persons?: { display_name: string | null; tags?: string[] | null } | null;
}

/** A row as a sighting, or null when it is not a match (an unknown face). */
export function toSighting(row: LogRow, photo: (url: string | null) => string | null = (u) => u): Sighting | null {
  if (!row || !row.matched || !row.person_id) return null;
  const meta = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
  const camera = typeof meta.camera_name === "string" && meta.camera_name ? meta.camera_name : null;
  return {
    eventId: row.id,
    personId: row.person_id,
    name: row.persons?.display_name || "Recognised person",
    category: categoryOf(row.persons?.tags),
    cameraId: row.camera_id,
    cameraName: camera ?? (row.camera_id ? "Camera" : "Webcam"),
    confidence: Number(row.confidence) || 0,
    photo: photo(row.thumbnail_url),
    at: row.created_at,
  };
}

const newestFirst = (a: MatchAlert, b: MatchAlert) => Date.parse(b.at) - Date.parse(a.at);

/**
 * Add a sighting. The same person on the same camera within the repeat
 * window updates that alert (count + 1; a newer sighting also brings its
 * photo and time, and makes it unread again); anything else is a new alert.
 * `fresh` says which: only a fresh alert pops up. `seen` adds it as already
 * read (the history loaded when the console opens). Newest first.
 */
export function addSighting(
  alerts: MatchAlert[],
  s: Sighting,
  windowMs = REPEAT_WINDOW_MS,
  seen = false,
): { alerts: MatchAlert[]; alert: MatchAlert; fresh: boolean } {
  const known = alerts.find((a) => a.eventId === s.eventId);
  if (known) return { alerts, alert: known, fresh: false };
  const at = Date.parse(s.at);
  const i = alerts.findIndex(
    (a) => a.personId === s.personId && a.cameraId === s.cameraId && Math.abs(at - Date.parse(a.at)) <= windowMs,
  );
  if (i >= 0) {
    const prev = alerts[i];
    const newer = at >= Date.parse(prev.at);
    const alert: MatchAlert = {
      ...(newer ? { ...prev, ...s } : prev),
      // The surer of the two, and a photo whichever has one.
      confidence: Math.max(prev.confidence, s.confidence),
      photo: newer ? s.photo ?? prev.photo : prev.photo ?? s.photo,
      count: prev.count + 1,
      read: newer && !seen ? false : prev.read,
    };
    const next = alerts.map((a, k) => (k === i ? alert : a)).sort(newestFirst);
    return { alerts: next, alert, fresh: false };
  }
  const alert: MatchAlert = { ...s, count: 1, read: seen };
  return { alerts: [alert, ...alerts].sort(newestFirst).slice(0, MAX_ALERTS), alert, fresh: true };
}

export function unreadCount(alerts: MatchAlert[]): number {
  return alerts.reduce((n, a) => n + (a.read ? 0 : 1), 0);
}

export function markAllRead(alerts: MatchAlert[]): MatchAlert[] {
  return alerts.some((a) => !a.read) ? alerts.map((a) => (a.read ? a : { ...a, read: true })) : alerts;
}

type Store = Pick<Storage, "getItem" | "setItem">;

function storage(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // blocked site data
  }
}

/** The settings this browser keeps; the defaults for anything missing or unreadable. */
export function loadSettings(store: Store | null = storage()): AlertSettings {
  try {
    const raw = store?.getItem(SETTINGS_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<AlertSettings>) : {};
    return {
      popups: typeof v.popups === "boolean" ? v.popups : DEFAULT_SETTINGS.popups,
      sound: typeof v.sound === "boolean" ? v.sound : DEFAULT_SETTINGS.sound,
      desktop: typeof v.desktop === "boolean" ? v.desktop : DEFAULT_SETTINGS.desktop,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: AlertSettings, store: Store | null = storage()): void {
  try {
    store?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // private mode or blocked storage: the settings last this visit only
  }
}

/** "87%" */
export function percent(confidence: number): string {
  return `${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%`;
}

/** "now", "45 s", "3 min", "2 h", or the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return "";
  if (s < 5) return "now";
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h`;
  return new Date(iso).toLocaleDateString();
}

// ── sound ────────────────────────────────────────────────────────────────

let audio: AudioContext | null = null;

/** Make sound possible: browsers allow it only after the user has done
 *  something on the page (turning the sound on is such a thing). */
export function unlockSound(): void {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio = audio ?? new Ctx();
    if (audio.state === "suspended") void audio.resume();
  } catch {
    audio = null;
  }
}

/** Two short rising tones; three lower, insistent ones for a Blacklist match. */
export function chime(category: PersonCategory): void {
  try {
    unlockSound();
    if (!audio || audio.state !== "running") return;
    const start = audio.currentTime + 0.01;
    const notes = category === "Blacklist" ? [660, 660, 660] : [880, 1320];
    notes.forEach((freq, i) => {
      const t = start + i * 0.14;
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  } catch {
    // no sound on this device
  }
}
