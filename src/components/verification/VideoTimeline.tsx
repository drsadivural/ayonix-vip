/**
 * The video check's timeline: a bar to slide back and forward through the
 * video, with a mark wherever a face was found (green: someone recognised;
 * grey: not enrolled; only faces the server confirmed). Dragging the handle moves
 * the video; each stop is looked at closely, so the faces of that moment are
 * drawn on it. A click on a mark goes to it.
 */
import { useMemo } from "react";
import { Slider } from "@/components/ui/slider";
import { timelineMarks, type FaceTrack, type MarkTone } from "@/lib/videoFaceTracks";

const TONE_CLASS: Record<MarkTone, string> = {
  match: "bg-success",
  nomatch: "bg-muted-foreground/60",
  pending: "bg-primary/60",
};

export interface VideoTimelineProps {
  duration: number;
  currentTime: number;
  tracks: readonly FaceTrack[];
  onSeek: (t: number) => void;
  labels: { slider: string; faceAt: (t: string, faces: number) => string };
}

export default function VideoTimeline({ duration, currentTime, tracks, onSeek, labels }: VideoTimelineProps) {
  const marks = useMemo(() => timelineMarks(tracks, duration), [tracks, duration]);
  if (!(duration > 0)) return null;
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;
  return (
    <div className="space-y-1" data-testid="verify-video-timeline">
      {/* Where faces were found. */}
      <div className="relative h-3" aria-hidden={marks.length === 0}>
        {marks.map((m) => (
          <button
            key={m.t}
            type="button"
            onClick={() => onSeek(m.t)}
            title={labels.faceAt(m.t.toFixed(1), m.faces)}
            aria-label={labels.faceAt(m.t.toFixed(1), m.faces)}
            className={`absolute top-0 h-3 w-1 -translate-x-1/2 rounded-sm hover:scale-y-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${TONE_CLASS[m.tone]}`}
            style={{ left: pct(m.t) }}
            data-testid="verify-video-mark"
            data-tone={m.tone}
          />
        ))}
      </div>
      <Slider
        min={0}
        max={duration}
        step={Math.max(0.04, duration / 1000)}
        value={[Math.min(currentTime, duration)]}
        onValueChange={([t]) => onSeek(t)}
        thumbLabel={labels.slider}
      />
    </div>
  );
}
