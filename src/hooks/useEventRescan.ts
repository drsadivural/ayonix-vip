/**
 * Event History's Rescan and Search by photo (gateway-api /events/rescan and
 * /events/search).
 *
 * A rescan matches past events again against the people enrolled now, a page
 * at a time, newest first, until none are left or it is stopped. Each event
 * keeps its own result: what the rescan finds is shown beside it. Events
 * recorded after it starts are not taken (they were matched against today's
 * people already).
 */
import { useCallback, useRef, useState } from "react";
import { api } from "@/hooks/useGateways";
import type { RescanFound } from "@/hooks/useEventHistory";

export type RescanScope = "unknown" | "all" | "unindexed";
export type PeriodKey = "24h" | "7d" | "30d" | "all";

const DAY_MS = 24 * 3600 * 1000;
const PERIOD_MS: Record<Exclude<PeriodKey, "all">, number> = { "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS };

/** When a period starts (null: all time). */
export function periodSince(period: PeriodKey, now = Date.now()): string | null {
  return period === "all" ? null : new Date(now - PERIOD_MS[period]).toISOString();
}

/** The events one request takes; the server takes at most as many (_shared/events.ts). */
export const RESCAN_PAGE = 8;
/** A page that fails is asked for again once, this long after. */
export const RETRY_MS = 2000;

export interface RescanProgress {
  state: "idle" | "running" | "done" | "stopped" | "failed";
  /** The events it takes, when known. */
  total: number | null;
  done: number;
  /** Found someone the event did not say. */
  changed: number;
  /** No photo kept, or no face found in it. */
  missing: number;
  failed: number;
  error: string | null;
}

export const IDLE: RescanProgress = { state: "idle", total: null, done: 0, changed: 0, missing: 0, failed: 0, error: null };

interface RescanPage {
  results?: RescanFound[];
  next?: { created_at: string; id: string } | null;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How many events a rescan of this scope and period takes. */
export async function rescanCount(tenantId: string, scope: RescanScope, period: PeriodKey, now = Date.now()): Promise<number> {
  const out = await api("/events/rescan", {
    method: "POST",
    body: JSON.stringify({ tenant_id: tenantId, scope, since: periodSince(period, now), count_only: true }),
  });
  return Number(out?.total) || 0;
}

export function useEventRescan(tenantId: string, onPage: (found: RescanFound[]) => void) {
  const [progress, setProgress] = useState<RescanProgress>(IDLE);
  const stopped = useRef(false);
  const running = useRef(false);

  const run = useCallback(async (scope: RescanScope, period: PeriodKey) => {
    if (running.current || !tenantId) return;
    running.current = true;
    stopped.current = false;
    const now = Date.now();
    const since = periodSince(period, now);
    const until = new Date(now).toISOString();
    setProgress({ ...IDLE, state: "running" });
    try {
      rescanCount(tenantId, scope, period, now)
        .then((total) => setProgress((p) => ({ ...p, total })))
        .catch(() => {});
      let after: RescanPage["next"] = null;
      while (!stopped.current) {
        const ask = () => api("/events/rescan", {
          method: "POST",
          body: JSON.stringify({ tenant_id: tenantId, scope, since, until, after, limit: RESCAN_PAGE }),
        }) as Promise<RescanPage>;
        let page: RescanPage;
        try {
          page = await ask();
        } catch (e) {
          // The licence or the user's rights: asking again changes nothing.
          if ((e as { status?: number }).status === 402 || (e as { status?: number }).status === 403) throw e;
          await wait(RETRY_MS);
          if (stopped.current) break;
          page = await ask();
        }
        const found = page.results ?? [];
        onPage(found);
        setProgress((p) => ({
          ...p,
          done: p.done + found.length,
          changed: p.changed + found.filter((f) => f.changed).length,
          missing: p.missing + found.filter((f) => !f.error && f.missing).length,
          failed: p.failed + found.filter((f) => !!f.error).length,
          error: found.find((f) => f.error)?.error ?? p.error,
        }));
        if (!page.next) break;
        after = page.next;
      }
      setProgress((p) => ({ ...p, state: stopped.current ? "stopped" : "done" }));
    } catch (e) {
      setProgress((p) => ({ ...p, state: "failed", error: e instanceof Error ? e.message : String(e) }));
    } finally {
      running.current = false;
    }
  }, [tenantId, onPage]);

  const stop = useCallback(() => {
    stopped.current = true;
  }, []);
  const reset = useCallback(() => {
    if (!running.current) setProgress(IDLE);
  }, []);

  return { progress, run, stop, reset };
}

export type Closeness = "close" | "broad";

/** The events a face appears in, most alike first (the event rows, as Event History reads them). */
export interface PhotoSearch {
  face: boolean;
  events: Record<string, unknown>[];
  /** The period's events, and those a search sees (with a face template of the server's engine). */
  total: number;
  indexed: number;
}

export async function searchByPhoto(
  tenantId: string,
  image: string,
  opts: { period: PeriodKey; closeness: Closeness },
  now = Date.now(),
): Promise<PhotoSearch> {
  const out = await api("/events/search", {
    method: "POST",
    body: JSON.stringify({ tenant_id: tenantId, image, since: periodSince(opts.period, now), closeness: opts.closeness }),
  });
  return {
    face: out?.face !== false,
    events: Array.isArray(out?.events) ? out.events : [],
    total: Number(out?.total) || 0,
    indexed: Number(out?.indexed) || 0,
  };
}

/**
 * The events a face appears in, from its template (read already, as
 * Verification's Image check does: one engine pass per face, for people and
 * events alike).
 */
export async function searchByTemplate(
  tenantId: string,
  probe: { embedding: number[]; calibration: unknown; modelVersion?: string | null },
  opts: { period: PeriodKey; closeness: Closeness; limit?: number },
  now = Date.now(),
): Promise<PhotoSearch> {
  const out = await api("/events/search", {
    method: "POST",
    body: JSON.stringify({
      tenant_id: tenantId,
      embedding: probe.embedding,
      calibration: probe.calibration,
      ...(probe.modelVersion ? { model_version: probe.modelVersion } : {}),
      since: periodSince(opts.period, now),
      closeness: opts.closeness,
      ...(opts.limit ? { limit: opts.limit } : {}),
    }),
  });
  return {
    face: out?.face !== false,
    events: Array.isArray(out?.events) ? out.events : [],
    total: Number(out?.total) || 0,
    indexed: Number(out?.indexed) || 0,
  };
}

/** The largest side a photo is sent at: the engine finds faces well below it. */
export const SEARCH_PHOTO_SIDE = 1600;

/** A photo file as a JPEG data URL no larger than SEARCH_PHOTO_SIDE, as the engine reads it. */
export async function photoForSearch(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("This file is not a photo the browser can open"));
      el.src = url;
    });
    const scale = Math.min(1, SEARCH_PHOTO_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot prepare the photo");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.92);
  } finally {
    URL.revokeObjectURL(url);
  }
}
