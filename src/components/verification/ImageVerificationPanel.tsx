/**
 * Verification by image: a photo from this computer, every face in it found,
 * and for each face who it is among the people enrolled, and the events
 * (camera sightings) it appears in.
 *
 * Each face is read by the engine once: its template is matched against the
 * enrolled people (identify, at the console's match bar and the engine's
 * identity gate, as everywhere) and then searched for among the events' kept
 * faces (gateway-api /events/search). A face the engine reads beside its box
 * rather than in it is no face (see faceAgreement). The photo stays on this
 * computer: only the faces are sent, and nothing is recorded.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { AlertCircle, ImageUp, Loader2, ScanFace, UserCheck, UserX, History } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { recordRun } from "@/lib/activityLog";
import { useTenant } from "@/contexts/TenantContext";
import { useSettings } from "@/stores/settingsStore";
import { isOfflineMode } from "@/lib/offlineMode";
import { getOrCreateImageDetector, getOrCreateImageLandmarker } from "@/lib/preloader";
import { detectFacesTiled, landmarksBox, ZOOM_LEVELS } from "@/lib/tiledFaceDetection";
import { identifyCrop, pictureOf, type VerifyOutcome } from "@/lib/videoVerify";
import { searchByTemplate, type PeriodKey } from "@/hooks/useEventRescan";
import { mapRow, type RealEvent } from "@/hooks/useEventHistory";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { EventThumb } from "@/components/events/EventThumb";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import { ChoiceRow } from "@/components/ChoiceRow";

/** The photo is read at most this many pixels across (faces are found well below it). */
const MAX_SIDE = 2000;
/** Faces read at once. */
const AT_ONCE = 2;
/**
 * Events searched per face: every event of the period the face is in (the
 * server's most). Fewer, taken closest first, made a longer period show
 * other events than a shorter one, not more: 7 and 30 days both stopped at
 * the same count with different photos.
 */
const EVENTS_PER_FACE = 500;
/** Events shown per face before "Show all". */
const EVENTS_SHOWN = 24;

type Probe = NonNullable<Awaited<ReturnType<typeof identifyCrop>>["probe"]>;

/** Newest first, so a longer period lists the shorter one's events first. */
function newestFirst(events: RealEvent[]): RealEvent[] {
  return [...events].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

interface ImageFace {
  id: number;
  /** In the photo's pixels. */
  box: { x: number; y: number; width: number; height: number };
  thumb: string;
  outcome: VerifyOutcome | null;
  /** The face's template, kept so another period searches events again without reading the face again. */
  probe?: Probe | null;
  events: RealEvent[] | null;
  /** Events of the period, and those searched (with a face of the server's engine). */
  coverage?: { total: number; indexed: number };
  eventsError?: string;
}

async function load(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("not an image"));
      el.src = url;
    });
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The face with half its size around it, as the engine is given it. */
function crop(photo: HTMLCanvasElement, box: ImageFace["box"]) {
  const { x, y, w, h, face } = pictureOf(photo.width, photo.height, box);
  const c = document.createElement("canvas");
  c.width = face.width;
  c.height = face.height;
  c.getContext("2d")!.drawImage(photo, x, y, w, h, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL("image/jpeg", 0.92), face };
}

export default function ImageVerificationPanel() {
  const { t } = useI18n();
  const { currentTenant } = useTenant();
  const tenantId = isOfflineMode ? "default" : (currentTenant?.id ?? "");
  const { settings } = useSettings();
  const [photo, setPhoto] = useState<{ url: string; name: string; width: number; height: number } | null>(null);
  const [faces, setFaces] = useState<ImageFace[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [period, setPeriod] = useState<PeriodKey>("30d");
  const [selected, setSelected] = useState<number | null>(null);
  const [viewing, setViewing] = useState<{ events: RealEvent[]; index: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The run in progress; an older one stops when a new photo comes. */
  const runRef = useRef(0);

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  const update = (run: number, id: number, change: Partial<ImageFace>) => {
    if (runRef.current !== run) return;
    setFaces((all) => all.map((f) => (f.id === id ? { ...f, ...change } : f)));
  };

  /** The events a face appears in, over a period. */
  const searchEvents = useCallback(async (run: number, id: number, probe: Probe | null | undefined, when: PeriodKey) => {
    if (!probe || isOfflineMode) {
      update(run, id, { events: [] });
      return;
    }
    try {
      const found = await searchByTemplate(tenantId, probe, { period: when, closeness: "close", limit: EVENTS_PER_FACE });
      update(run, id, { events: newestFirst(found.events.map(mapRow)), coverage: { total: found.total, indexed: found.indexed } });
    } catch (e) {
      update(run, id, { events: [], eventsError: e instanceof Error ? e.message : String(e) });
    }
  }, [tenantId]);

  /** Read one face: who it is, then the events it appears in. */
  const readFace = useCallback(async (run: number, picture: HTMLCanvasElement, f: ImageFace, when: PeriodKey) => {
    if (f.outcome) {
      // Read already: only the period changed, and who it is does not.
      await searchEvents(run, f.id, f.probe, when);
      return;
    }
    const { dataUrl, face } = crop(picture, f.box);
    const outcome = await identifyCrop(dataUrl, tenantId, settings.matchThreshold, face);
    const { probe, ...shown } = outcome;
    update(run, f.id, { outcome: shown, probe: probe ?? null });
    await searchEvents(run, f.id, probe, when);
  }, [tenantId, settings.matchThreshold, searchEvents]);

  const readAll = useCallback(async (picture: HTMLCanvasElement, list: ImageFace[], when: PeriodKey) => {
    const run = ++runRef.current;
    setBusy(true);
    let next = 0;
    const worker = async () => {
      while (next < list.length && runRef.current === run) {
        const f = list[next++];
        await readFace(run, picture, f, when);
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, worker));
    if (runRef.current === run) setBusy(false);
  }, [readFace]);

  const open = useCallback(async (file: File | null | undefined) => {
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      setError(t("verifyImage.notImage"));
      return;
    }
    setError(null);
    setSelected(null);
    setFaces([]);
    runRef.current++;
    let picture: HTMLCanvasElement;
    try {
      picture = await load(file);
    } catch {
      setError(t("verifyImage.notImage"));
      return;
    }
    canvasRef.current = picture;
    setPhoto({ url: URL.createObjectURL(file), name: file.name, width: picture.width, height: picture.height });
    setBusy(true);
    try {
      const detector = await getOrCreateImageDetector(0.3);
      // The face check turns down patterns and the backs of heads.
      const landmarker = await getOrCreateImageLandmarker().catch(() => null);
      const findFace = landmarker ? (c: HTMLCanvasElement) => landmarksBox(landmarker.detect(c).faceLandmarks[0]) : undefined;
      const { faces: found } = detectFacesTiled(picture, detector, { findFace, levels: ZOOM_LEVELS });
      const list: ImageFace[] = found
        .map((b, i) => {
          const box = { x: b.x, y: b.y, width: b.width, height: b.height };
          return { id: i + 1, box, thumb: crop(picture, box).dataUrl, outcome: null, events: null };
        })
        .sort((a, b) => a.box.x - b.box.x)
        .map((f, i) => ({ ...f, id: i + 1 }));
      setFaces(list);
      if (list.length === 0) {
        setBusy(false);
        return;
      }
      await readAll(picture, list, period);
    } catch (e) {
      console.error("Image verification failed:", e);
      setError(t("verifyImage.failed"));
      setBusy(false);
    }
  }, [period, readAll, t]);

  /** Another period: the events searched again, for each face read. */
  const changePeriod = (p: PeriodKey) => {
    setPeriod(p);
    const picture = canvasRef.current;
    if (!picture || faces.length === 0) return;
    const again = faces.map((f) => ({ ...f, events: null, coverage: undefined, eventsError: undefined }));
    setFaces(again);
    void readAll(picture, again, p);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    void open(e.dataTransfer.files?.[0]);
  };

  const matched = faces.filter((f) => f.outcome?.status === "match").length;

  // The photo read to the end is kept for the Calendar, once.
  const recordedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!photo || busy || error || recordedRef.current === photo.url || faces.some((f) => !f.outcome)) return;
    recordedRef.current = photo.url;
    void recordRun(tenantId, { kind: "image", fileName: photo.name, faces: faces.length, matched });
  }, [photo, busy, error, faces, matched, tenantId]);
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-display tracking-wide text-foreground flex items-center gap-2">
          <ScanFace className="w-5 h-5 text-primary" strokeWidth={1.5} />
          {t("verifyImage.title")}
        </h2>
        <p className="text-muted-foreground text-sm mt-1 tracking-wide">{t("verifyImage.subtitle")}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-4">
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileRef.current?.click();
              }
            }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`flex flex-col items-center justify-center gap-2 rounded border-2 border-dashed px-4 py-6 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
            }`}
            data-testid="verify-image-drop"
          >
            <ImageUp className={`w-6 h-6 ${photo ? "text-primary" : "text-muted-foreground"}`} />
            <p className="text-sm text-foreground">{photo ? <span className="font-medium">{photo.name}</span> : t("verifyImage.dropHere")}</p>
            <p className="text-xs text-muted-foreground">{photo ? t("verifyImage.replaceHint") : t("verifyImage.formatHint")}</p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/*"
            className="hidden"
            data-testid="verify-image-file"
            onChange={(e) => { void open(e.target.files?.[0]); e.target.value = ""; }}
          />

          {photo && (
            <div className="relative bg-black rounded overflow-hidden" data-testid="verify-image-photo">
              <img src={photo.url} alt="" className="w-full h-auto block" />
              {faces.map((f) => {
                const o = f.outcome;
                const tone = !o ? "border-primary/70" : o.status === "match" ? "border-success" : o.status === "nomatch" ? "border-muted-foreground" : "border-muted-foreground/40 border-dashed";
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelected(f.id)}
                    aria-label={`${t("verifyImage.face")} ${f.id}`}
                    className={`absolute border-2 rounded-sm ${tone} ${selected === f.id ? "ring-2 ring-primary" : ""}`}
                    style={{ left: pct(f.box.x, photo.width), top: pct(f.box.y, photo.height), width: pct(f.box.width, photo.width), height: pct(f.box.height, photo.height) }}
                    data-testid="verify-image-box"
                  >
                    <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-background/90 px-1 text-10 font-medium text-foreground">
                      {f.id}{o?.status === "match" && o.match ? ` · ${o.match.name}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
              <AlertCircle className="w-3.5 h-3.5" /> {error}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h3 className="text-sm font-medium text-foreground">
              {t("verifyImage.results")}
              {faces.length > 0 && (
                <span className="ml-2 text-xs text-muted-foreground font-normal">
                  {t("verifyImage.summary").replace("{faces}", String(faces.length)).replace("{matched}", String(matched))}
                </span>
              )}
            </h3>
            {!isOfflineMode && (
              <ChoiceRow<PeriodKey>
                label={t("verifyImage.eventsFrom")}
                value={period}
                onChange={changePeriod}
                disabled={busy}
                options={[
                  { value: "24h", label: t("verifyImage.period24h") },
                  { value: "7d", label: t("verifyImage.period7d") },
                  { value: "30d", label: t("verifyImage.period30d") },
                  { value: "all", label: t("verifyImage.periodAll") },
                ]}
              />
            )}
          </div>

          {busy && faces.length === 0 && (
            <p className="flex items-center gap-2 text-xs text-primary"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {t("verifyImage.finding")}</p>
          )}
          {!busy && photo && faces.length === 0 && !error && (
            <p className="text-sm text-muted-foreground" data-testid="verify-image-none">{t("verifyImage.noFaces")}</p>
          )}
          {!photo && <p className="text-sm text-muted-foreground">{t("verifyImage.empty")}</p>}

          <ul className="space-y-3" data-testid="verify-image-results">
            {faces.map((f) => (
              <FaceResult
                key={f.id}
                face={f}
                selected={selected === f.id}
                onSelect={() => setSelected(f.id)}
                onOpenEvent={(index) => f.events && setViewing({ events: f.events, index })}
                t={t}
              />
            ))}
          </ul>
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
}

function FaceResult({ face, selected, onSelect, onOpenEvent, t }: {
  face: ImageFace;
  selected: boolean;
  onSelect: () => void;
  onOpenEvent: (index: number) => void;
  t: (k: string) => string;
}) {
  const o = face.outcome;
  const match = o?.status === "match" ? o.match : undefined;
  const { data: enrolled } = usePersonThumbnail(match?.personId ?? null);
  const [all, setAll] = useState(false);
  const shown = face.events ? (all ? face.events : face.events.slice(0, EVENTS_SHOWN)) : [];
  return (
    <li
      className={`rounded border p-3 bg-card/40 ${selected ? "border-primary" : "border-border"}`}
      onClick={onSelect}
      data-testid="verify-image-face"
    >
      <div className="flex items-start gap-3">
        <div className="relative flex-shrink-0">
          <img src={face.thumb} alt="" className="w-16 h-16 rounded object-cover bg-black" />
          <span className="absolute -top-1 -left-1 rounded-full bg-primary text-primary-foreground text-10 w-4 h-4 flex items-center justify-center">{face.id}</span>
        </div>
        <div className="flex-1 min-w-0">
          {!o && <span className="flex items-center gap-1.5 text-xs text-primary"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {t("verifyVideo.verifying")}</span>}
          {match && (
            <div className="flex items-center gap-2">
              {enrolled && <img src={enrolled} alt="" className="w-10 h-10 rounded object-cover border border-border/50" />}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-sm font-medium text-foreground truncate">
                  <UserCheck className="w-4 h-4 text-success flex-shrink-0" /> <span className="truncate">{match.name}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  {t("verifyImage.enrolledMatch")} · <span className="text-success">{Math.round(match.confidence * 100)}%</span>
                </div>
              </div>
            </div>
          )}
          {o?.status === "nomatch" && <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><UserX className="w-4 h-4" /> {t("verifyImage.notEnrolled")}</span>}
          {o?.status === "noface" && <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><ScanFace className="w-4 h-4" /> {t("verifyVideo.noFace")}</span>}
          {o?.status === "error" && <span className="flex items-center gap-1.5 text-sm text-destructive"><AlertCircle className="w-4 h-4" /> {o.error || t("verifyVideo.error")}</span>}
        </div>
      </div>

      {o && o.status !== "noface" && o.status !== "error" && !isOfflineMode && (
        <div className="mt-3 border-t border-border/50 pt-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
            <History className="w-3.5 h-3.5" /> {t("verifyImage.events")}
            {face.events && <span>({face.events.length})</span>}
            {face.coverage && face.coverage.indexed < face.coverage.total && (
              <span className="text-muted-foreground/70">
                · {t("verifyImage.coverage").replace("{indexed}", String(face.coverage.indexed)).replace("{total}", String(face.coverage.total))}
              </span>
            )}
          </div>
          {!face.events && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />}
          {face.eventsError && <p className="text-xs text-destructive">{face.eventsError}</p>}
          {face.events && face.events.length === 0 && !face.eventsError && <p className="text-xs text-muted-foreground/70">{t("verifyImage.noEvents")}</p>}
          {face.events && face.events.length > 0 && (
            <div className="flex flex-wrap gap-2" data-testid="verify-image-events">
              {shown.map((ev, i) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onOpenEvent(i); }}
                  className="flex flex-col items-center gap-0.5 rounded p-1 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={`${new Date(ev.timestamp).toLocaleString()} · ${ev.cameraName}${ev.personName ? ` · ${ev.personName}` : ""}`}
                  data-testid="verify-image-event"
                >
                  <EventThumb event={ev} className="w-12 h-12" />
                  <span className="text-10 text-muted-foreground font-mono">{new Date(ev.timestamp).toLocaleDateString()}</span>
                  {typeof ev.similarity === "number" && <span className="text-10 text-success">{Math.round(ev.similarity * 100)}%</span>}
                </button>
              ))}
              {face.events.length > shown.length && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setAll(true); }}
                  className="self-center text-xs text-primary hover:underline px-1"
                  data-testid="verify-image-events-all"
                >
                  {t("verifyImage.showAll").replace("{n}", String(face.events.length))}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}
