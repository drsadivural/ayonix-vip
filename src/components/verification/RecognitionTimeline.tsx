/**
 * The Live cameras timeline: under the tiles, one track per open camera with
 * its recognition events as marks, a playhead, and the controls to move it.
 *
 * Cameras are not recorded, so the timeline replays events, not video: Live
 * keeps the playhead at the present time; Playback frees it to look back over
 * a day's events (play moves it on at the speed chosen). A mark opens its
 * event's face; a click on a track moves the playhead there.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  Pause, Play, SkipBack, SkipForward, CalendarDays, Clock, Radio, Camera, ZoomIn, ZoomOut, Loader2,
} from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { useTimelineEvents, tileOf } from "@/hooks/useTimelineEvents";
import { withFreshPhotos, type RealEvent } from "@/hooks/useEventHistory";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";

export interface TimelineCamera {
  id: string;
  name: string;
  online: boolean;
}

/** The time spans the timeline shows, in minutes. */
export const ZOOM_SPANS = [5, 10, 30, 60, 180, 360, 720, 1440] as const;
export const DEFAULT_SPAN = 30;
export const SPEEDS = [1, 2, 4, 8, 16] as const;
const MINUTE = 60_000;
/** Live: the present sits this far along the track, so new marks have room. */
const LIVE_AT = 0.85;

/** Axis steps, in minutes: the one giving about six labels is used. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360];

export function axisStep(spanMinutes: number): number {
  return STEPS.find((s) => spanMinutes / s <= 7) ?? 360;
}

/** The window shown: [from, to) in ms. */
export function windowOf(playhead: number, spanMinutes: number, live: boolean): { from: number; to: number } {
  const span = spanMinutes * MINUTE;
  const from = live ? playhead - span * LIVE_AT : playhead - span / 2;
  return { from, to: from + span };
}

/** The kind of mark an event gets. */
export function markOf(e: RealEvent): "match" | "blacklist" | "unknown" {
  if (e.eventType !== "RECOGNIZED") return "unknown";
  return e.personTags?.includes("Blacklist") ? "blacklist" : "match";
}

const MARK_CLASSES = {
  match: "bg-[hsl(var(--success))]",
  blacklist: "bg-destructive",
  unknown: "bg-amber-500",
} as const;

const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const hhmmss = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
export const dayKey = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

interface Props {
  cameras: TimelineCamera[];
  live: boolean;
  playhead: number;
  onPlayheadChange: (t: number) => void;
  onLiveChange: (live: boolean) => void;
  onCaptureFrame: () => void;
}

const RecognitionTimeline = memo(function RecognitionTimeline({
  cameras, live, playhead, onPlayheadChange, onLiveChange, onCaptureFrame,
}: Props) {
  const { t } = useI18n();
  const [span, setSpan] = useState<number>(DEFAULT_SPAN);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [viewing, setViewing] = useState<{ events: RealEvent[]; index: number } | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  // Live: the playhead is the present. Playback: it moves only when playing.
  useEffect(() => {
    if (live) {
      setPlaying(false);
      const iv = setInterval(() => onPlayheadChange(Date.now()), 1000);
      return () => clearInterval(iv);
    }
    if (!playing) return;
    let last = performance.now();
    const iv = setInterval(() => {
      const now = performance.now();
      const next = playhead + (now - last) * speed;
      last = now;
      if (next >= Date.now()) {
        // Caught up with the present: that is live.
        onLiveChange(true);
        return;
      }
      onPlayheadChange(next);
    }, 250);
    return () => clearInterval(iv);
  }, [live, playing, speed, playhead, onPlayheadChange, onLiveChange]);

  const { from, to } = windowOf(playhead, span, live);
  const { events, loading } = useTimelineEvents(from, to, live);

  const open = useMemo(() => new Set(cameras.map((c) => c.id)), [cameras]);
  const shown = useMemo(() => events.filter((e) => open.has(tileOf(e))), [events, open]);
  const byCamera = useMemo(() => {
    const m = new Map<string, RealEvent[]>();
    for (const e of shown) {
      const k = tileOf(e);
      const list = m.get(k);
      if (list) list.push(e);
      else m.set(k, [e]);
    }
    return m;
  }, [shown]);

  const pos = (time: number) => ((time - from) / (to - from)) * 100;

  const ticks = useMemo(() => {
    const step = axisStep(span) * MINUTE;
    const out: number[] = [];
    for (let x = Math.ceil(from / step) * step; x < to; x += step) out.push(x);
    return out;
  }, [from, to, span]);

  const toPlayback = useCallback((time: number) => {
    onLiveChange(false);
    onPlayheadChange(Math.min(time, Date.now()));
  }, [onLiveChange, onPlayheadChange]);

  const onTrackClick = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    toPlayback(from + ((e.clientX - r.left) / r.width) * (to - from));
  };

  const openEvent = async (camera: string, ev: RealEvent) => {
    const list = byCamera.get(camera) ?? [ev];
    const fresh = await withFreshPhotos(list).catch(() => list);
    setViewing({ events: fresh, index: Math.max(0, fresh.findIndex((x) => x.id === ev.id)) });
  };

  const stepEvent = (dir: -1 | 1) => {
    const times = shown.map((e) => new Date(e.timestamp).getTime());
    const next = dir < 0
      ? [...times].reverse().find((x) => x < playhead - 500)
      : times.find((x) => x > playhead + 500);
    if (next !== undefined) toPlayback(next);
  };

  const zoomIndex = Math.max(0, ZOOM_SPANS.indexOf(span as (typeof ZOOM_SPANS)[number]));
  const setZoom = (i: number) => setSpan(ZOOM_SPANS[Math.max(0, Math.min(ZOOM_SPANS.length - 1, i))]);

  const btn = "h-8 inline-flex items-center justify-center gap-1.5 rounded border border-border/50 bg-background/40 px-2.5 text-xs text-foreground/90 hover:bg-accent/30 transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div className="flex-shrink-0 border-t border-border/40 bg-card" data-testid="recognition-timeline">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          className={`${btn} w-11 ${!live && playing ? "" : "bg-primary text-primary-foreground border-primary hover:bg-primary/90"}`}
          onClick={() => {
            if (live) { onLiveChange(false); setPlaying(false); return; }
            setPlaying((p) => !p);
          }}
          title={live || playing ? t("liveView.pause") : t("liveView.play")}
          aria-label={live || playing ? t("liveView.pause") : t("liveView.play")}
          data-testid="timeline-play"
        >
          {live || playing ? <Pause className="w-4 h-4" fill="currentColor" /> : <Play className="w-4 h-4" fill="currentColor" />}
        </button>
        <button type="button" className={btn} onClick={() => stepEvent(-1)} title={t("liveView.prevEvent")} aria-label={t("liveView.prevEvent")}>
          <SkipBack className="w-4 h-4" fill="currentColor" />
        </button>
        <button type="button" className={btn} onClick={() => toPlayback(playhead - 10_000)} data-testid="timeline-back10">-10s</button>
        <button type="button" className={btn} onClick={() => toPlayback(playhead + 10_000)} disabled={live}>+10s</button>
        <button type="button" className={btn} onClick={() => stepEvent(1)} title={t("liveView.nextEvent")} aria-label={t("liveView.nextEvent")} disabled={live}>
          <SkipForward className="w-4 h-4" fill="currentColor" />
        </button>

        <select
          className={`${btn} pr-1`}
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          aria-label={t("liveView.speed")}
          title={t("liveView.speed")}
        >
          {SPEEDS.map((s) => <option key={s} value={s}>{s}x</option>)}
        </select>

        <label className={`${btn} cursor-pointer`} title={t("liveView.date")}>
          <CalendarDays className="w-4 h-4 text-muted-foreground" />
          <input
            type="date"
            className="bg-transparent text-xs outline-none [color-scheme:light] dark:[color-scheme:dark]"
            value={dayKey(playhead)}
            max={dayKey(Date.now())}
            onChange={(e) => {
              if (!e.target.value) return;
              const [y, m, d] = e.target.value.split("-").map(Number);
              const at = new Date(playhead);
              at.setFullYear(y, m - 1, d);
              toPlayback(at.getTime());
            }}
            aria-label={t("liveView.date")}
          />
        </label>

        <span className="inline-flex items-center gap-1.5 px-1 text-lg font-semibold tabular-nums text-foreground" data-testid="timeline-clock">
          <Clock className="w-4 h-4 text-muted-foreground" />
          {hhmmss(playhead)}
        </span>

        <button
          type="button"
          className={`${btn} ${live ? "bg-primary/15 border-primary/60 text-primary" : ""}`}
          onClick={() => { setPlaying(false); onLiveChange(true); onPlayheadChange(Date.now()); }}
          aria-pressed={live}
          data-testid="timeline-go-live"
        >
          <Radio className="w-4 h-4" /> {t("liveView.goLive")}
        </button>

        <div className="mx-1 h-6 w-px bg-border/50" />

        <button type="button" className={btn} onClick={onCaptureFrame} data-testid="timeline-capture">
          <Camera className="w-4 h-4" /> {t("liveView.captureFrame")}
        </button>

        <div className="ml-auto flex items-center gap-2">
          <button type="button" className="p-1 text-muted-foreground hover:text-foreground" onClick={() => setZoom(zoomIndex + 1)} aria-label={t("liveView.zoomOut")} title={t("liveView.zoomOut")}>
            <ZoomOut className="w-4 h-4" />
          </button>
          <input
            type="range"
            min={0}
            max={ZOOM_SPANS.length - 1}
            step={1}
            // Right is closer in: the range runs from the widest span.
            value={ZOOM_SPANS.length - 1 - zoomIndex}
            onChange={(e) => setZoom(ZOOM_SPANS.length - 1 - Number(e.target.value))}
            className="w-24 accent-primary"
            aria-label={t("liveView.zoom")}
          />
          <button type="button" className="p-1 text-muted-foreground hover:text-foreground" onClick={() => setZoom(zoomIndex - 1)} aria-label={t("liveView.zoomIn")} title={t("liveView.zoomIn")}>
            <ZoomIn className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Axis and tracks */}
      <div className="px-4 pb-2">
        <div className="flex">
          <div className="w-36 flex-shrink-0" />
          <div className="relative flex-1 h-7" ref={trackRef}>
            {ticks.map((x) => (
              <div key={x} className="absolute bottom-0 -translate-x-1/2 flex flex-col items-center" style={{ left: `${pos(x)}%` }}>
                <span className="text-xs text-foreground/80 tabular-nums">{hhmm(x)}</span>
                <span className="h-1.5 w-px bg-border" />
              </div>
            ))}
            <div
              className="absolute top-0 -translate-x-1/2 rounded bg-primary px-1.5 py-0.5 text-11 font-medium text-primary-foreground tabular-nums z-10"
              style={{ left: `${pos(playhead)}%` }}
            >
              {hhmmss(playhead)}
            </div>
          </div>
        </div>

        <div className="relative">
          {cameras.length === 0 && (
            <p className="py-3 text-center text-xs text-muted-foreground">{t("liveView.timelineEmpty")}</p>
          )}
          {cameras.map((c) => {
            const list = byCamera.get(c.id) ?? [];
            return (
              <div key={c.id} className="flex items-center h-8" data-testid="timeline-track">
                <div className="w-36 flex-shrink-0 flex items-center gap-2 pr-2 min-w-0">
                  <span className={`h-2 w-2 rounded-full flex-shrink-0 ${c.online ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"}`} />
                  <span className="text-xs text-foreground truncate" title={c.name}>{c.name}</span>
                </div>
                <div
                  className="relative flex-1 h-5 rounded-sm bg-primary/20 dark:bg-primary/25 cursor-pointer"
                  onClick={onTrackClick}
                  role="presentation"
                >
                  {list.map((ev) => {
                    const at = new Date(ev.timestamp).getTime();
                    const kind = markOf(ev);
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        className={`absolute top-0 h-full w-1 -translate-x-1/2 rounded-sm ${MARK_CLASSES[kind]} hover:w-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                        style={{ left: `${pos(at)}%` }}
                        title={`${hhmmss(at)} · ${ev.personName ?? t("liveView.unknownFace")}`}
                        aria-label={`${hhmmss(at)} ${ev.personName ?? t("liveView.unknownFace")}`}
                        onClick={(e) => { e.stopPropagation(); void openEvent(c.id, ev); }}
                        data-testid={`timeline-mark-${kind}`}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
          {cameras.length > 0 && (
            <div className="pointer-events-none absolute top-0 bottom-0 left-36 right-0">
              <div className="absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-primary" style={{ left: `${pos(playhead)}%` }} />
            </div>
          )}
        </div>

        {/* Legend and zoom */}
        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-foreground/80">
          <span className="inline-flex items-center gap-2"><span className="h-3 w-1 rounded-sm bg-[hsl(var(--success))]" />{t("liveView.legendMatch")}</span>
          <span className="inline-flex items-center gap-2"><span className="h-3 w-1 rounded-sm bg-amber-500" />{t("liveView.legendUnknown")}</span>
          <span className="inline-flex items-center gap-2"><span className="h-3 w-1 rounded-sm bg-destructive" />{t("liveView.legendBlacklist")}</span>
          <span className="inline-flex items-center gap-2"><span className="h-3 w-0.5 bg-primary" />{t("liveView.legendPlayhead").replace("{time}", hhmmss(playhead))}</span>
          {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground" />}
          <span className="text-muted-foreground">{t("liveView.notRecorded")}</span>
          <label className="ml-auto inline-flex items-center gap-2">
            {t("liveView.timelineZoom")}
            <select
              className="h-8 rounded border border-border/50 bg-background/40 px-2 text-xs"
              value={span}
              onChange={(e) => setSpan(Number(e.target.value))}
              data-testid="timeline-zoom"
            >
              {ZOOM_SPANS.map((s) => (
                <option key={s} value={s}>{s < 60 ? `${s} min` : `${s / 60} h`}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {viewing && (
        <EventFaceDialog
          events={viewing.events}
          index={viewing.index}
          onIndexChange={(index) => setViewing(index === null ? null : { ...viewing, index })}
        />
      )}
    </div>
  );
});

export default RecognitionTimeline;
