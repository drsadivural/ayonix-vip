/**
 * The camera faces a person's templates learned from sure matches, in the
 * person's dialog: what each camera taught, and (administrators) a way to
 * make the templates forget it.
 */
import { useState } from "react";
import { Loader2, ScanFace } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useForgetLearnedFaces, useLearnedFaces } from "@/hooks/useLearnedFaces";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function LearnedFaces({ personId, name }: { personId: string; name: string }) {
  const { data: faces = [], isLoading } = useLearnedFaces(personId);
  const forget = useForgetLearnedFaces();
  const { currentRole, isPlatformAdmin } = useAuth();
  const canForget = isPlatformAdmin || currentRole === "admin";
  const [confirming, setConfirming] = useState(false);
  const who = name.trim() || "this person";

  return (
    <div className="space-y-2 border border-border rounded p-4" data-testid="learned-faces">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs tracking-widest uppercase text-muted-foreground flex items-center gap-1.5">
          <ScanFace className="w-3.5 h-3.5" aria-hidden />
          Learned from cameras{faces.length ? ` (${faces.length})` : ""}
        </p>
        {canForget && faces.length > 0 && (
          <Button variant="outline" size="sm" onClick={() => setConfirming(true)} disabled={forget.isPending}>
            {forget.isPending && <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />}
            Forget learned faces
          </Button>
        )}
      </div>
      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : faces.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          None yet. When a camera recognises {who} with high confidence, that face is kept here for review. Once someone
          allowed to approve enrolments accepts it, it is taught to their template, so the camera's light, angle and blur
          no longer stand in the way next time.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Faces a camera recognised with high confidence. Those marked "awaiting review" are not in the template until
            an approver accepts them under Enrolment, Review. The others {who}'s template has learned, so their other
            faces at those cameras match more surely. The latest few of each enrolment photo are kept.
          </p>
          <ul className="flex flex-wrap gap-3">
            {faces.map((f) => (
              <li key={f.id} className="w-24 space-y-1">
                <div className="w-24 h-24 rounded overflow-hidden border border-border/30 bg-muted">
                  {f.photoUrl
                    ? <img src={f.photoUrl} alt={`Learned from ${f.cameraName ?? "a camera"}`} className="w-full h-full object-cover" />
                    : <div className="w-full h-full grid place-items-center text-muted-foreground"><ScanFace className="w-6 h-6" aria-hidden /></div>}
                </div>
                <p className="text-xs text-foreground truncate" title={f.cameraName ?? undefined}>{f.cameraName ?? "Camera"}</p>
                <p className="text-xs text-muted-foreground leading-tight">{when(f.learnedAt)}</p>
                {f.awaiting && <p className="text-xs text-warning leading-tight" data-testid="awaiting-review">Awaiting review</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Forget what {who}'s template learned?</AlertDialogTitle>
            <AlertDialogDescription>
              The {faces.length} learned camera face{faces.length === 1 ? "" : "s"} are removed and the template goes back
              to the enrolment photos alone. Cameras keep collecting faces from new sure matches for review unless that is turned off in
              Settings, Face Recognition.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                forget.mutate(personId, {
                  onSuccess: (n) => toast.success(`Forgot ${n} learned face${n === 1 ? "" : "s"}`),
                  onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
                })}
            >
              Forget
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
