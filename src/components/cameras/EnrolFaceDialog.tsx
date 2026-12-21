/**
 * Enrol a face a camera saw: add it to someone enrolled already, or enrol a
 * new person with it (the Cameras page, beside the camera's video). The face's
 * photo becomes one of the person's enrolment photos, so they are recognised
 * from it from now on.
 */
import { useEffect, useMemo, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { Loader2, ScanFace, Search, UserPlus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ChoiceRow } from "@/components/ChoiceRow";
import { toast } from "sonner";
import { useI18n } from "@/contexts/I18nContext";
import { usePersons, type PersonRow } from "@/hooks/useEnrollment";
import { usePersonThumbnails, type PersonPhoto } from "@/hooks/usePersonThumbnails";
import { useStoredPhoto } from "@/lib/eventPhotos";
import {
  enrolledMessage, matchingPeople, sameNamed, useEnrolFace, PERSON_CATEGORIES, type PersonCategory,
} from "@/hooks/useEnrolFace";
import type { CameraFace } from "@/hooks/useCameraFaces";

type Mode = "existing" | "new";

const fullName = (p: PersonRow) => [p.display_name, p.surname].filter(Boolean).join(" ");

function PersonThumb({ photo, name }: { photo: PersonPhoto | undefined; name: string }) {
  const shown = useStoredPhoto(photo?.link, photo?.path);
  return shown.src ? (
    <img src={shown.src} alt="" aria-hidden className="h-8 w-8 rounded object-cover flex-shrink-0" onError={shown.onError} />
  ) : (
    <div className="h-8 w-8 rounded bg-muted flex items-center justify-center flex-shrink-0 text-10 text-muted-foreground" aria-hidden>
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}

export function EnrolFaceDialog({ face, tenantId, onClose }: {
  /** The face to enrol: one of the camera's events. */
  face: CameraFace;
  tenantId: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { data: people = [], isLoading: loadingPeople } = usePersons();
  const enrol = useEnrolFace(tenantId);
  // A recognised face is most often added to that person; an unknown one, a new person.
  const [mode, setMode] = useState<Mode>(face.matched && face.personId ? "existing" : "new");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(face.matched ? face.personId : null);
  const [name, setName] = useState("");
  const [surname, setSurname] = useState("");
  const [category, setCategory] = useState<PersonCategory>("Employee");
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);

  const shown = useMemo(() => {
    const list = matchingPeople(people, query);
    // The one chosen stays in sight while the search changes.
    const pick = chosen ? people.find((p) => p.id === chosen) : null;
    return pick && !list.some((p) => p.id === pick.id) ? [pick, ...list] : list;
  }, [people, query, chosen]);
  const { photos } = usePersonThumbnails(shown, tenantId);
  const twin = mode === "new" ? sameNamed(people, name, surname) : null;

  useEffect(() => setError(null), [mode, chosen, name]);

  const ready = mode === "existing" ? !!chosen : name.trim().length > 0;
  const submit = () => {
    if (!ready || enrol.isPending) return;
    const target = mode === "existing"
      ? { kind: "existing" as const, personId: chosen! }
      : { kind: "new" as const, displayName: name, surname, category };
    enrol.mutate({ eventId: face.id, target }, {
      onSuccess: (r) => {
        toast.success(enrolledMessage(r));
        onClose();
      },
      onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    });
  };

  const when = new Date(face.at);
  return (
    <Dialog open onOpenChange={(o) => !o && !enrol.isPending && onClose()}>
      <DialogContent className="max-w-md grid-cols-1" data-testid="enrol-face-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-body text-lg font-semibold">
            <UserPlus className="h-4 w-4 text-brand" strokeWidth={1.5} />{t("cameras.enrolTitle")}
          </DialogTitle>
          <DialogDescription>
            Add this face to someone enrolled already, or enrol a new person with it. It is kept with their enrolment
            photos, and they are recognised from it from now on.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 min-w-0">
          <div className="flex items-center gap-3">
            {face.photo && !broken ? (
              <img src={face.photo} alt={t("cameras.enrolFacePhoto")} className="h-20 w-20 rounded object-cover flex-shrink-0" onError={() => setBroken(true)} />
            ) : (
              <div className="h-20 w-20 rounded bg-muted flex items-center justify-center flex-shrink-0">
                <ScanFace className="h-8 w-8 text-muted-foreground/50" strokeWidth={1.2} />
              </div>
            )}
            <div className="min-w-0 text-sm">
              <div className="truncate text-foreground">
                {face.matched ? `${t("cameras.enrolSeenAs")} ${face.name || t("cameras.enrolRecognised")}` : t("cameras.enrolUnknown")}
              </div>
              <div className="text-xs text-muted-foreground" title={when.toLocaleString()}>
                {face.matched ? `${Math.round(face.confidence * 100)}% · ` : ""}
                {formatDistanceToNowStrict(when, { addSuffix: true })}
              </div>
            </div>
          </div>

          <ChoiceRow label={t("cameras.enrolAs")} value={mode} onChange={setMode} disabled={enrol.isPending}
            options={[{ value: "existing", label: t("cameras.enrolExisting") }, { value: "new", label: t("cameras.enrolNew") }]} />

          {mode === "existing" ? (
            <div className="space-y-2 min-w-0">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("cameras.enrolSearch")}
                  aria-label={t("cameras.enrolSearch")} className="pl-8" disabled={enrol.isPending} autoFocus />
              </div>
              {loadingPeople ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />{t("cameras.enrolLoadingPeople")}
                </p>
              ) : people.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">{t("cameras.enrolNobody")}</p>
              ) : shown.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">{t("cameras.enrolNoMatch")}</p>
              ) : (
                <ul role="listbox" aria-label={t("cameras.enrolPeople")} className="max-h-56 overflow-y-auto space-y-1 pr-1">
                  {shown.map((p) => (
                    <li key={p.id} role="option" aria-selected={chosen === p.id}>
                      <button type="button" onClick={() => setChosen(p.id)} disabled={enrol.isPending}
                        className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left text-sm transition-colors ${
                          chosen === p.id ? "border-primary/50 bg-primary/10 text-foreground" : "border-border/40 text-muted-foreground hover:text-foreground"
                        }`}>
                        <PersonThumb photo={photos[p.id]} name={p.display_name ?? "?"} />
                        <span className="min-w-0 flex-1 truncate">{fullName(p)}</span>
                        {p.tags?.[0] && <span className="text-10 text-muted-foreground">{p.tags[0]}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="enrol-name" className="text-xs uppercase tracking-wider text-muted-foreground">{t("cameras.enrolName")}</Label>
                  <Input id="enrol-name" value={name} onChange={(e) => setName(e.target.value)} disabled={enrol.isPending} autoFocus maxLength={200} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="enrol-surname" className="text-xs uppercase tracking-wider text-muted-foreground">{t("cameras.enrolSurname")}</Label>
                  <Input id="enrol-surname" value={surname} onChange={(e) => setSurname(e.target.value)} disabled={enrol.isPending} maxLength={200} />
                </div>
              </div>
              <ChoiceRow label={t("cameras.enrolCategory")} value={category} onChange={setCategory} disabled={enrol.isPending}
                options={PERSON_CATEGORIES.map((c) => ({ value: c, label: c }))} />
              {twin && (
                <p className="text-xs text-warning" role="status">
                  {fullName(twin)} {t("cameras.enrolTwin")}{" "}
                  <button type="button" className="underline" onClick={() => { setChosen(twin.id); setMode("existing"); }}>
                    {t("cameras.enrolAddToThem")}
                  </button>
                </p>
              )}
            </div>
          )}

          {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={enrol.isPending}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={!ready || enrol.isPending}>
            {enrol.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" strokeWidth={1.5} />}
            {t("cameras.enrol")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
