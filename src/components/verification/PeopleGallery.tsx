/**
 * The people in a video: one picture each. A person chosen shows every
 * picture of their face the video check kept, in the order of the video;
 * a picture chosen shows that moment of the video.
 */
import { useState } from "react";
import { ArrowLeft, Loader2, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { clock } from "@/lib/videoAppearances";
import type { FaceRow, FaceShot } from "@/lib/videoFaceTracks";

export interface GalleryPerson {
  row: FaceRow;
  faces: FaceShot[];
}

export interface PeopleGalleryProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: readonly GalleryPerson[];
  /** Show the video at `t`, where the picture was taken. */
  onShowAt: (row: FaceRow, t: number) => void;
  t: (key: string) => string;
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3";
const CARD = "group w-full overflow-hidden rounded-lg border bg-card text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function EnrolledPhoto({ personId, label }: { personId: string; label: string }) {
  const { data } = usePersonThumbnail(personId);
  return data ? <img src={data} alt={label} className="h-12 w-12 rounded object-cover" /> : null;
}

export default function PeopleGallery({ open, onOpenChange, people, onShowAt, t }: PeopleGalleryProps) {
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const chosen = people.find((p) => p.row.key === chosenKey) ?? null;
  const match = chosen?.row.outcome?.status === "match" ? chosen.row.outcome.match : undefined;

  const nameOf = (row: FaceRow) =>
    row.outcome?.status === "match" && row.outcome.match ? row.outcome.match.name : t("verifyVideo.unknown");
  const facesText = (n: number) => (n === 1 ? t("verifyVideo.faceCount") : t("verifyVideo.facesCount")).replace("{n}", String(n));
  const change = (next: boolean) => {
    if (!next) setChosenKey(null);
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="flex max-h-[85vh] max-w-4xl flex-col" data-testid="people-gallery">
        <DialogHeader className="pr-8 text-left">
          <div className="flex items-center gap-3">
            {chosen && (
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setChosenKey(null)}>
                <ArrowLeft className="h-4 w-4" /> {t("verifyVideo.allPeople")}
              </Button>
            )}
            {match && <EnrolledPhoto personId={match.personId} label={t("verifyVideo.enrolled")} />}
            <div className="min-w-0">
              <DialogTitle className="break-words">{chosen ? nameOf(chosen.row) : `${t("verifyVideo.people")} (${people.length})`}</DialogTitle>
              <DialogDescription>
                {chosen
                  ? `${match ? `${Math.round(match.confidence * 100)}% ${t("verifyVideo.confidence")} · ` : ""}${facesText(chosen.faces.length)} · ${t("verifyVideo.faceHint")}`
                  : t("verifyVideo.peopleHint")}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto p-1">
          {chosen ? (
            <ul className={GRID} data-testid="person-faces">
              {chosen.faces.map((f) => (
                <li key={f.url}>
                  <button type="button" className={`${CARD} border-border`} onClick={() => { change(false); onShowAt(chosen.row, f.t); }} aria-label={`${nameOf(chosen.row)}, ${clock(f.t)}`}>
                    <img src={f.url} alt="" loading="lazy" className="aspect-square w-full bg-black object-cover" />
                    <span className="block px-2 py-1.5 font-mono text-xs tabular-nums text-muted-foreground">{clock(f.t)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <ul className={GRID} data-testid="people-list">
              {people.map(({ row, faces }) => {
                const matched = row.outcome?.status === "match";
                return (
                  <li key={row.key}>
                    <button type="button" className={`${CARD} ${matched ? "border-success/60" : "border-border"}`} onClick={() => setChosenKey(row.key)}>
                      <img src={row.thumbnail} alt="" loading="lazy" className="aspect-square w-full bg-black object-cover" />
                      <span className="block space-y-0.5 px-2 py-1.5">
                        <span className={`flex items-center gap-1.5 text-sm font-medium ${matched ? "text-success" : "text-foreground"}`}>
                          {row.outcome ? <UserRound className="h-3.5 w-3.5 flex-shrink-0" /> : <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />}
                          <span className="truncate" title={nameOf(row)}>{row.outcome ? nameOf(row) : t("verifyVideo.verifying")}</span>
                        </span>
                        <span className="block text-xs text-muted-foreground">{facesText(faces.length)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
