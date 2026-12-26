/**
 * The video check's timeline, under the player: a time ruler, a filmstrip of
 * the video, and a Recognitions lane with a mark wherever a face the server
 * confirmed was seen (green: someone recognised; grey: not enrolled). A line
 * shows where the video is; a click anywhere on it goes there.
 */
import { useMemo, useRef, type MouseEvent } from "react";
import { timelineMarks, type FaceTrack, type MarkTone } from "@/lib/videoFaceTracks";
import { clock, rulerTicks } from "@/lib/videoAppearances";
import { useFilmstrip } from "@/hooks/useFilmstrip";

const TONE_CLASS: Record<MarkTone, string> = {
  match: "bg-success",
  nomatch: "bg-muted-foreground/60",
  pending: "bg-primary/60",
};

export interface VideoTimelinePanelProps {
  url: string | null;
  duration: number;
  currentTime: number;
  tracks: readonly FaceTrack[];
  onSeek: (t: number) => void;
  labels: { lane: string; faceAt: (t: string, faces: number) => string };
}

export default function VideoTimelinePanel({ url, duration, currentTime, tracks, onSeek, labels }: VideoTimelinePanelProps) {
  const marks = useMemo(() => timelineMarks(tracks, duration, 300), [tracks, duration]);
  const ticks = useMemo(() => rulerTicks(duration), [duration]);
  const frames = useFilmstrip(url, duration, 14);
  const trackRef = useRef<HTMLDivElement>(null);
  if (!(duration > 0)) return null;
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;

  const seekAt = (e: MouseEvent<HTMLDivElement>) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    onSeek(Math.min(duration, Math.max(0, ((e.clientX - r.left) / r.width) * duration)));
  };

  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3" data-testid="verify-video-timeline-panel">
      <div className="grid grid-cols-[6.5rem_1fr] gap-x-3">
        <div />
        <div ref={trackRef} className="relative cursor-pointer select-none" onClick={seekAt}>
          {/* Ruler */}
          <div className="relative h-6 border-b border-border/60">
            {ticks.map((t, i) => (
              <div key={t} className="absolute top-0 h-full" style={{ left: pct(t) }}>
                <span
                  className={`absolute top-0 whitespace-nowrap text-10 font-mono text-muted-foreground tabular-nums ${
                    i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"
                  }`}
                >
                  {clock(t).replace(/\.0$/, "")}
                </span>
                <span className="absolute bottom-0 h-1.5 w-px bg-border" />
              </div>
            ))}
          </div>
          {/* Filmstrip */}
          <div className="mt-2 flex h-12 overflow-hidden rounded bg-muted/60" aria-hidden="true">
            {frames.map((src, i) => (
              <img key={i} src={src} alt="" className="h-full min-w-0 flex-1 object-cover" />
            ))}
          </div>
        </div>

        <div className="flex items-center text-xs text-muted-foreground">{labels.lane}</div>
        <div className="relative mt-2 h-6 rounded bg-muted/60">
          {marks.map((m) => (
            <button
              key={m.t}
              type="button"
              onClick={() => onSeek(m.t)}
              title={labels.faceAt(m.t.toFixed(1), m.faces)}
              aria-label={labels.faceAt(m.t.toFixed(1), m.faces)}
              className={`absolute top-1 h-4 w-1 -translate-x-1/2 rounded-sm hover:scale-y-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${TONE_CLASS[m.tone]}`}
              style={{ left: pct(m.t) }}
              data-testid="verify-video-lane-mark"
              data-tone={m.tone}
            />
          ))}
          {/* Where the video is, across the ruler, filmstrip and lane. */}
          <div className="pointer-events-none absolute -top-[5.5rem] bottom-0 w-px bg-primary" style={{ left: pct(currentTime) }} aria-hidden="true">
            <span className="absolute -top-1 left-1/2 -translate-x-1/2 border-x-[5px] border-t-[6px] border-x-transparent border-t-primary" />
          </div>
        </div>
      </div>
    </div>
  );
}
