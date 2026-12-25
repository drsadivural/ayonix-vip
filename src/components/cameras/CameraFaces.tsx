import { useEffect, useMemo, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { Loader2, ScanFace, UserCheck, UserPlus, UserX } from "lucide-react";
import { useCameraFaces, type CameraFace } from "@/hooks/useCameraFaces";
import type { RealEvent } from "@/hooks/useEventHistory";
import { EnrolFaceDialog } from "@/components/cameras/EnrolFaceDialog";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";

/**
 * The faces a camera saw and who each was, newest first, live: beside the
 * camera's video (the Cameras page). Each is one event, as Event History
 * lists them; this keeps to one camera. A click on a face opens its details —
 * the face large beside the matched person's enrolment photo, how sure the
 * match was, when, how it was read — as Event History shows an event, and
 * steps to the camera's other faces. Whoever may enrol people enrols a face
 * from its row's + or from its details: into someone enrolled already, or as
 * a new person.
 */
export function CameraFaces({ cameraId, cameraName = "", enrolFor = null }: {
  cameraId: string;
  /** The camera's name, for events that did not record it. */
  cameraName?: string;
  /** The company faces are enrolled into; null: the faces are only shown. */
  enrolFor?: string | null;
}) {
  const { faces, loading, live } = useCameraFaces(cameraId);
  const [enrolling, setEnrolling] = useState<CameraFace | null>(null);
  // The face whose details are open, by its event's id: a face arriving at
  // the top of the list must not change which one is shown.
  const [viewingId, setViewingId] = useState<string | null>(null);
  // Keep "12 s ago" true without new events.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, []);
  const matched = faces.filter((f) => f.matched).length;
  const events = useMemo(() => faces.map((f) => eventOf(f, cameraName)), [faces, cameraName]);
  const viewing = viewingId === null ? -1 : faces.findIndex((f) => f.id === viewingId);

  const enrolFromDetails = (event: RealEvent) => {
    const face = faces.find((f) => f.id === event.id);
    if (!face) return;
    setViewingId(null);
    setEnrolling(face);
  };

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex items-center justify-between mb-2">
        <h4 className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
          <ScanFace className="w-3.5 h-3.5" strokeWidth={1.5} /> Faces
        </h4>
        <span className="flex items-center gap-1 text-10 text-muted-foreground" title={live ? "New faces appear as they are seen" : "Not receiving new faces"}>
          <span className={`w-1.5 h-1.5 rounded-full ${live ? "bg-success animate-pulse" : "bg-muted-foreground/40"}`} />
          {live ? "Live" : "Paused"}
        </span>
      </div>
      {faces.length > 0 && (
        <p className="text-10 text-muted-foreground mb-2">
          Last {faces.length}: {matched} recognised, {faces.length - matched} unknown.
          {enrolFor ? " Click a face for its details, or + to enroll it." : " Click a face for its details."}
        </p>
      )}
      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground py-4">
          <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> Loading faces…
        </div>
      ) : faces.length === 0 ? (
        <p className="text-xs text-muted-foreground py-2">
          No faces from this camera yet. Each face it sees appears here, with who it is or that nobody matched.
        </p>
      ) : (
        <ul className="space-y-1.5 overflow-y-auto max-h-[420px] pr-1" aria-label="Faces this camera saw">
          {faces.map((f) => (
            <FaceRow key={f.id} face={f} onOpen={() => setViewingId(f.id)} onEnrol={enrolFor ? () => setEnrolling(f) : undefined} />
          ))}
        </ul>
      )}
      {/* Mounted only while a face is open: its lookups (the enrolment photo) wait until then. */}
      {viewing >= 0 && <EventFaceDialog
        events={events}
        index={viewing}
        onIndexChange={(i) => setViewingId(i === null ? null : faces[i]?.id ?? null)}
        scope={cameraName ? `seen by ${cameraName}` : "seen by this camera"}
        actions={enrolFor ? (event) => (
          <button type="button" onClick={() => enrolFromDetails(event)}
            className="flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90 transition-opacity">
            <UserPlus className="h-4 w-4" strokeWidth={1.5} /> Enroll this face
          </button>
        ) : undefined}
      />}
      {enrolling && enrolFor && <EnrolFaceDialog face={enrolling} tenantId={enrolFor} onClose={() => setEnrolling(null)} />}
    </div>
  );
}

/**
 * A face as Event History's details read an event. The hook brings each
 * face's whole event; a face without one (as a test gives) still opens, with
 * what the list knows. The camera's own name stands in for an event that did
 * not record it.
 */
function eventOf(face: CameraFace, cameraName: string): RealEvent {
  const event: RealEvent = face.event ?? {
    id: face.id,
    timestamp: face.at,
    cameraId: null,
    cameraName: "",
    eventType: face.matched ? "RECOGNIZED" : "UNKNOWN",
    personId: face.personId,
    personName: face.name,
    personTags: [],
    confidence: face.confidence,
    thumbnailUrl: face.photo,
    thumbnailPath: null,
    matched: face.matched,
    metadata: null,
  };
  const named = event.cameraName && event.cameraName !== "Unknown Camera";
  return named || !cameraName ? event : { ...event, cameraName };
}

function FaceRow({ face, onOpen, onEnrol }: { face: CameraFace; onOpen: () => void; onEnrol?: () => void }) {
  const [broken, setBroken] = useState(false);
  const when = new Date(face.at);
  const who = face.matched ? face.name || "Recognised person" : "Unknown";
  const ago = formatDistanceToNowStrict(when, { addSuffix: true });
  return (
    <li className="flex items-stretch gap-1">
      <button type="button" onClick={onOpen}
        aria-label={`Details: ${who}, ${ago}`}
        title="Show this face large, with who it matched and how sure"
        className="group flex min-w-0 flex-1 items-center gap-2 rounded border border-border/30 bg-background/40 p-1.5 text-left hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 transition-colors">
        {face.photo && !broken ? (
          <img
            src={face.photo}
            alt={face.matched ? `${face.name ?? "Recognised person"}, as the camera saw them` : "Unknown face"}
            className="w-12 h-12 rounded object-cover flex-shrink-0"
            loading="lazy"
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="w-12 h-12 rounded bg-muted flex items-center justify-center flex-shrink-0">
            <ScanFace className="w-5 h-5 text-muted-foreground/50" strokeWidth={1.2} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className={`text-sm truncate ${face.matched ? "text-foreground" : "text-muted-foreground"}`}>{who}</div>
          <div className="text-10 text-muted-foreground" title={when.toLocaleString()}>
            {face.matched ? `${Math.round(face.confidence * 100)}% · ` : ""}
            {ago}
          </div>
        </div>
        {face.matched ? (
          <UserCheck className="w-4 h-4 text-success flex-shrink-0" strokeWidth={1.5} aria-label="Recognised" />
        ) : (
          <UserX className="w-4 h-4 text-warning flex-shrink-0" strokeWidth={1.5} aria-label="Not recognised" />
        )}
      </button>
      {onEnrol && (
        <button type="button" onClick={onEnrol}
          aria-label={`Enroll ${face.matched ? face.name || "this recognised person" : "this unknown face"}`}
          title="Enroll: add this face to someone enrolled, or enrol a new person"
          className="flex w-8 flex-shrink-0 items-center justify-center rounded border border-border/30 bg-background/40 text-muted-foreground hover:border-primary/40 hover:bg-primary/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 transition-colors">
          <UserPlus className="w-4 h-4" strokeWidth={1.5} aria-hidden />
        </button>
      )}
    </li>
  );
}
