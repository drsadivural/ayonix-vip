import { useEffect, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { Loader2, ScanFace, UserCheck, UserPlus, UserX } from "lucide-react";
import { useCameraFaces, type CameraFace } from "@/hooks/useCameraFaces";
import { EnrolFaceDialog } from "@/components/cameras/EnrolFaceDialog";

/**
 * The faces a camera saw and who each was, newest first, live: beside the
 * camera's video (the Cameras page). Each is one event, as Event History
 * lists them; this keeps to one camera. Whoever may enrol people clicks a
 * face to enrol it: into someone enrolled already, or as a new person.
 */
export function CameraFaces({ cameraId, enrolFor = null }: {
  cameraId: string;
  /** The company faces are enrolled into; null: the faces are only shown. */
  enrolFor?: string | null;
}) {
  const { faces, loading, live } = useCameraFaces(cameraId);
  const [enrolling, setEnrolling] = useState<CameraFace | null>(null);
  // Keep "12 s ago" true without new events.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, []);
  const matched = faces.filter((f) => f.matched).length;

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
          Last {faces.length}: {matched} recognised, {faces.length - matched} unknown
          {enrolFor ? ". Click a face to enroll it." : ""}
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
            <FaceRow key={f.id} face={f} onEnrol={enrolFor ? () => setEnrolling(f) : undefined} />
          ))}
        </ul>
      )}
      {enrolling && enrolFor && <EnrolFaceDialog face={enrolling} tenantId={enrolFor} onClose={() => setEnrolling(null)} />}
    </div>
  );
}

function FaceRow({ face, onEnrol }: { face: CameraFace; onEnrol?: () => void }) {
  const [broken, setBroken] = useState(false);
  const when = new Date(face.at);
  const body = (
    <>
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
        <div className={`text-sm truncate ${face.matched ? "text-foreground" : "text-muted-foreground"}`}>
          {face.matched ? face.name || "Recognised person" : "Unknown"}
        </div>
        <div className="text-10 text-muted-foreground" title={when.toLocaleString()}>
          {face.matched ? `${Math.round(face.confidence * 100)}% · ` : ""}
          {formatDistanceToNowStrict(when, { addSuffix: true })}
        </div>
      </div>
      {onEnrol && (
        <UserPlus className="w-4 h-4 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex-shrink-0" strokeWidth={1.5} aria-hidden />
      )}
      {face.matched ? (
        <UserCheck className="w-4 h-4 text-success flex-shrink-0" strokeWidth={1.5} aria-label="Recognised" />
      ) : (
        <UserX className="w-4 h-4 text-warning flex-shrink-0" strokeWidth={1.5} aria-label="Not recognised" />
      )}
    </>
  );
  const row = "flex items-center gap-2 rounded border border-border/30 bg-background/40 p-1.5";
  if (!onEnrol) return <li className={row}>{body}</li>;
  return (
    <li>
      <button type="button" onClick={onEnrol}
        aria-label={`Enroll ${face.matched ? face.name || "this recognised person" : "this unknown face"}`}
        title="Enroll: add this face to someone enrolled, or enrol a new person"
        className={`group w-full text-left ${row} hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 transition-colors`}>
        {body}
      </button>
    </li>
  );
}
