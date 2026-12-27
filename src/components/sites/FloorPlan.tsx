/**
 * A floor's plan with its cameras on it. The plan is an image from the
 * floor-plans bucket (or a blank grid until there is one); cameras are placed
 * as fractions of it, so replacing the image does not move them. Each camera
 * is a marker coloured by its status, with the wedge it sees and a badge when
 * something is open for it. Who may place cameras drags them on from the list
 * and around the plan (pointer events: mouse, pen and touch alike), and sets
 * what each one sees; everyone else looks.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { GripVertical, ImageOff, ImageUp, Loader2, Search, Trash2, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CameraCard } from "./CameraCard";
import {
  usePlanUrl,
  useRemovePlan,
  useSaveCamera,
  useUploadPlan,
  type CameraPatch,
  type FloorRow,
  type Indicators,
  type MapCamera,
  type Structure,
} from "./data";
import { OpenBadges, Problem, StatusDot } from "./parts";
import { ConfirmDelete } from "./StructureDialogs";
import {
  DEFAULT_VIEW,
  PLAN_TYPES,
  STATUS_TONE,
  clamp01,
  fractionIn,
  isInside,
  placeLabel,
  planBox,
  planFileProblem,
  statusOf,
  viewOf,
  wedgePath,
  type View,
} from "./present";
import { useSitesText } from "./strings";

const sameView = (a: View, b: View) => a.heading === b.heading && a.fov === b.fov && a.range === b.range;

export function FloorPlan({ floor, structure, cameras, indicators, canPlace, canPlan, canSeeIncidents, onChangeLocation }: {
  floor: FloorRow;
  structure: Structure;
  cameras: MapCamera[];
  indicators: Indicators | undefined;
  /** May place cameras and set what they see (manage_cameras). */
  canPlace: boolean;
  /** May upload, replace and remove the plan's image (manage_sites). */
  canPlan: boolean;
  canSeeIncidents: boolean;
  onChangeLocation: (camera: MapCamera) => void;
}) {
  const text = useSitesText();
  const planUrl = usePlanUrl(floor.plan_path);
  const upload = useUploadPlan();
  const removePlan = useRemovePlan();
  const saveCamera = useSaveCamera();

  const stage = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ id: string; view: View } | null>(null);
  const [search, setSearch] = useState("");
  // A marker being moved on the plan, and a camera being carried from the list.
  const [moving, setMoving] = useState<{ id: string; x: number; y: number } | null>(null);
  const [carried, setCarried] = useState<{ id: string; name: string; x: number; y: number; over: boolean } | null>(null);
  const press = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const dragged = useRef(false);

  useEffect(() => {
    setSelectedId(null);
    setDraft(null);
    setFileError(null);
    setImageFailed(false);
  }, [floor.id]);
  useEffect(() => setImageFailed(false), [planUrl.data]);

  const box = planBox(floor.plan_width, floor.plan_height);
  const placed = useMemo(() => cameras.filter((c) => c.floor_id === floor.id && c.map_x !== null && c.map_y !== null), [cameras, floor.id]);
  const toPlace = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    return cameras
      .filter((c) => !(c.floor_id === floor.id && c.map_x !== null && c.map_y !== null))
      .filter((c) => !q || c.name.toLocaleLowerCase().includes(q))
      .sort((a, b) => Number(b.floor_id === floor.id) - Number(a.floor_id === floor.id) || a.name.localeCompare(b.name));
  }, [cameras, floor.id, search]);
  const unplacedTotal = cameras.length - placed.length;
  const selected = placed.find((c) => c.id === selectedId) ?? null;

  const save = (id: string, patch: CameraPatch, done?: () => void) =>
    saveCamera.mutate({ id, patch }, { onSuccess: done, onError: (e) => toast.error(text.problem(e)) });

  /** Put a camera on this plan: on this floor, at this spot, seeing the default until told otherwise. */
  const placeAt = (camera: MapCamera, x: number, y: number) => {
    save(camera.id, {
      floor_id: floor.id,
      map_x: clamp01(x),
      map_y: clamp01(y),
      map_heading: camera.map_heading ?? DEFAULT_VIEW.heading,
      map_fov: camera.map_fov ?? DEFAULT_VIEW.fov,
      map_range: camera.map_range ?? DEFAULT_VIEW.range,
    });
    setSelectedId(camera.id);
    setDraft(null);
  };

  // ── Moving a marker ────────────────────────────────────────────────────────
  const markerDown = (e: PointerEvent<HTMLButtonElement>, c: MapCamera) => {
    if (!canPlace || e.button > 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press.current = { id: c.id, x: e.clientX, y: e.clientY, moved: false };
  };
  const markerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p || !stage.current) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return;
    p.moved = true;
    setMoving({ id: p.id, ...fractionIn(stage.current.getBoundingClientRect(), e.clientX, e.clientY) });
  };
  const markerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    press.current = null;
    if (!p?.moved || !stage.current) return;
    dragged.current = true;
    const at = fractionIn(stage.current.getBoundingClientRect(), e.clientX, e.clientY);
    setMoving(null);
    setSelectedId(p.id);
    save(p.id, { map_x: at.x, map_y: at.y });
  };
  const markerCancel = () => {
    press.current = null;
    setMoving(null);
  };
  const markerClick = (c: MapCamera) => {
    // The click that ends a drag is not a pick.
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    setSelectedId((id) => (id === c.id ? null : c.id));
    setDraft(null);
  };
  const markerKey = (e: KeyboardEvent<HTMLButtonElement>, c: MapCamera) => {
    if (!canPlace) return;
    const step = e.shiftKey ? 0.05 : 0.01;
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const d = move[e.key];
    if (!d) return;
    e.preventDefault();
    setSelectedId(c.id);
    save(c.id, { map_x: clamp01((c.map_x ?? 0.5) + d[0]), map_y: clamp01((c.map_y ?? 0.5) + d[1]) });
  };

  // ── Carrying a camera from the list ────────────────────────────────────────
  const overStage = (x: number, y: number) => !!stage.current && isInside(stage.current.getBoundingClientRect(), x, y);
  const carryDown = (e: PointerEvent<HTMLElement>, c: MapCamera) => {
    if (!canPlace || e.button > 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press.current = { id: c.id, x: e.clientX, y: e.clientY, moved: false };
  };
  const carryMove = (e: PointerEvent<HTMLElement>, c: MapCamera) => {
    const p = press.current;
    if (!p || p.id !== c.id) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return;
    p.moved = true;
    setCarried({ id: c.id, name: c.name, x: e.clientX, y: e.clientY, over: overStage(e.clientX, e.clientY) });
  };
  const carryUp = (e: PointerEvent<HTMLElement>, c: MapCamera) => {
    const p = press.current;
    press.current = null;
    setCarried(null);
    if (!p?.moved || !stage.current || !overStage(e.clientX, e.clientY)) return;
    const at = fractionIn(stage.current.getBoundingClientRect(), e.clientX, e.clientY);
    placeAt(c, at.x, at.y);
  };
  const carryCancel = () => {
    press.current = null;
    setCarried(null);
  };

  // ── The plan's image ───────────────────────────────────────────────────────
  const choose = (file: File | undefined) => {
    if (!file) return;
    const problem = planFileProblem(file);
    if (problem) return setFileError(text(problem === "type" ? "planTypeError" : "planSizeError"));
    setFileError(null);
    upload.mutate(
      { floor, file },
      {
        onSuccess: () => toast.success(text("saved")),
        onError: (e) => setFileError(e instanceof Error && e.message === "unreadable" ? text("planUnreadable") : text.problem(e)),
      },
    );
  };

  const view = selected ? (draft?.id === selected.id ? draft.view : viewOf(selected)) : null;
  const dirty = !!selected && !!view && !sameView(view, viewOf(selected));
  const hasImage = !!floor.plan_path && !!planUrl.data && !imageFailed;

  const card = selected && view ? (
            <CameraCard
              camera={selected}
              place={placeLabel(selected, structure.sites, structure.buildings, structure.floors)}
              indicators={indicators}
              canSeeIncidents={canSeeIncidents}
              onClose={() => setSelectedId(null)}
              onChangeLocation={canPlace ? () => onChangeLocation(selected) : undefined}
              editor={canPlace ? {
                view,
                dirty,
                saving: saveCamera.isPending,
                onChange: (v) => setDraft({ id: selected.id, view: v }),
                onSave: () => save(selected.id, { map_heading: view.heading, map_fov: view.fov, map_range: view.range }, () => {
                  setDraft(null);
                  toast.success(text("saved"));
                }),
                onRemove: () => {
                  save(selected.id, { map_x: null, map_y: null });
                  setSelectedId(null);
                  setDraft(null);
                },
              } : undefined}
            />
          ) : (
            <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">{text("selectCamera")}</p>
          );

  return (
    <div className="space-y-4" data-testid="floor-plan">
      <div className="flex flex-wrap items-center gap-2">
        {canPlan && (
          <>
            <input
              ref={fileInput}
              type="file"
              accept={PLAN_TYPES.join(",")}
              className="sr-only"
              data-testid="plan-file"
              aria-label={text(floor.plan_path ? "replacePlan" : "uploadPlan")}
              tabIndex={-1}
              onChange={(e) => {
                choose(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button type="button" variant={floor.plan_path ? "outline" : "default"} onClick={() => fileInput.current?.click()} disabled={upload.isPending}>
              {upload.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <ImageUp aria-hidden />}
              {upload.isPending ? text("uploading") : text(floor.plan_path ? "replacePlan" : "uploadPlan")}
            </Button>
            {floor.plan_path && (
              <Button type="button" variant="outline" onClick={() => setConfirmRemove(true)} disabled={upload.isPending}>
                <Trash2 aria-hidden />
                {text("removePlan")}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">{text("planFormats")}</p>
          </>
        )}
        {!canPlace && <p className="text-xs text-muted-foreground">{text("readOnly")}</p>}
      </div>
      <Problem>{fileError}</Problem>
      {imageFailed || planUrl.isError ? <Problem>{text("planLoadError")}</Problem> : null}

      {/* Narrow: the plan, the chosen camera, the list. Wide: the plan over the list, the camera beside them. */}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="contents xl:block xl:min-w-0 xl:space-y-4">
        <div className="order-1 min-w-0 space-y-2">
          <div
            ref={stage}
            dir="ltr"
            data-testid="plan-stage"
            className={cn(
              "relative w-full select-none overflow-hidden rounded-xl border bg-muted/40",
              carried?.over ? "border-primary ring-2 ring-primary/40" : "border-border",
            )}
            style={{
              aspectRatio: `${box.w} / ${box.h}`,
              ...(hasImage ? {} : {
                backgroundImage: "linear-gradient(hsl(var(--border)) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border)) 1px, transparent 1px)",
                backgroundSize: "10% 10%",
              }),
            }}
          >
            {hasImage ? (
              <img
                src={planUrl.data}
                alt={text("planOf", { name: floor.name })}
                draggable={false}
                onError={() => setImageFailed(true)}
                className="absolute inset-0 h-full w-full bg-white object-fill"
              />
            ) : floor.plan_path && planUrl.isLoading ? (
              <div className="absolute inset-0 grid place-items-center text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" aria-hidden /></div>
            ) : !floor.plan_path ? (
              <p className="absolute inset-x-0 top-2 mx-auto flex w-fit max-w-[90%] items-center gap-2 rounded-md bg-card/90 px-3 py-1.5 text-center text-xs text-muted-foreground shadow-sm">
                <ImageOff className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
                {text("noPlan")}
              </p>
            ) : null}

            <svg viewBox={`0 0 ${box.w} ${box.h}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
              {placed.map((c) => {
                const at = moving?.id === c.id ? moving : { x: c.map_x!, y: c.map_y! };
                const v = selected?.id === c.id && view ? view : viewOf(c);
                const tone = STATUS_TONE[statusOf(c.status)].fill;
                const on = selectedId === c.id;
                return (
                  <path
                    key={c.id}
                    data-testid={`wedge-${c.name}`}
                    d={wedgePath(at.x, at.y, v, box)}
                    fill={tone}
                    fillOpacity={on ? 0.38 : 0.2}
                    stroke={tone}
                    strokeOpacity={on ? 0.95 : 0.6}
                    strokeWidth={on ? 3 : 1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </svg>

            {placed.map((c) => {
              const at = moving?.id === c.id ? moving : { x: c.map_x!, y: c.map_y! };
              const s = statusOf(c.status);
              const on = selectedId === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  data-testid={`marker-${c.name}`}
                  data-status={s}
                  aria-pressed={on}
                  aria-label={text("markerLabel", { name: c.name, status: text(`status.${s}`) })}
                  title={canPlace ? `${c.name} — ${text("moveHint")}` : c.name}
                  onPointerDown={(e) => markerDown(e, c)}
                  onPointerMove={markerMove}
                  onPointerUp={markerUp}
                  onPointerCancel={markerCancel}
                  onClick={() => markerClick(c)}
                  onKeyDown={(e) => markerKey(e, c)}
                  className={cn(
                    "absolute grid h-10 w-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-none",
                    canPlace ? "cursor-grab touch-none active:cursor-grabbing" : "cursor-pointer",
                    on ? "z-20" : "z-10",
                  )}
                  style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}
                >
                  <span className={cn("relative grid h-7 w-7 place-items-center rounded-full shadow-md ring-2", STATUS_TONE[s].marker, on ? "ring-primary ring-offset-2 ring-offset-card" : "ring-white")}>
                    <Video className="h-4 w-4" strokeWidth={2} aria-hidden />
                    <OpenBadges alerts={indicators?.alerts[c.id] ?? 0} incidents={indicators?.incidents[c.id] ?? 0} className="absolute -end-2 -top-2" />
                  </span>
                  <span className="pointer-events-none absolute top-full max-w-[8rem] -translate-y-1 truncate rounded bg-card/90 px-1.5 py-0.5 text-xs leading-tight text-foreground shadow-sm">
                    {c.name}
                  </span>
                </button>
              );
            })}
          </div>

          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden>
            {(["ONLINE", "OFFLINE", "ERROR", "UNKNOWN"] as const).map((s) => (
              <li key={s} className="inline-flex items-center gap-1.5"><StatusDot status={s} />{text(`status.${s}`)}</li>
            ))}
            <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-destructive ring-2 ring-card" />{text("alertBadge")}</li>
            {canSeeIncidents && <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-warning ring-2 ring-card" />{text("incidentBadge")}</li>}
          </ul>
        </div>


          {canPlace && (
            <div className="order-3 min-w-0 rounded-xl border border-border" data-testid="to-place">
              <div className="space-y-1 border-b border-border/60 px-3 py-2.5">
                <h3 className="text-sm font-medium text-foreground">{text("toPlace")}</h3>
                <p className="text-xs text-muted-foreground">{text("toPlaceHint")}</p>
              </div>
              {unplacedTotal > 6 && (
                <div className="relative border-b border-border/60 p-2">
                  <Search className="pointer-events-none absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={text("searchCameras")}
                    aria-label={text("searchCameras")}
                    className="h-10 w-full rounded border border-border bg-card pe-3 ps-8 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                  />
                </div>
              )}
              {toPlace.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-muted-foreground">{text(unplacedTotal === 0 ? "nothingToPlace" : "noMatch")}</p>
              ) : (
                <ul className="grid max-h-72 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-2 [&>li]:min-w-0 [&>li]:border-b [&>li]:border-border/60">
                  {toPlace.map((c) => {
                    const where = c.floor_id === floor.id ? text("onThisFloor") : placeLabel(c, structure.sites, structure.buildings, structure.floors) || text("unassigned");
                    return (
                      <li
                        key={c.id}
                        data-testid={`place-${c.name}`}
                        onPointerDown={(e) => carryDown(e, c)}
                        onPointerMove={(e) => carryMove(e, c)}
                        onPointerUp={(e) => carryUp(e, c)}
                        onPointerCancel={carryCancel}
                        className={cn("flex min-h-[3rem] cursor-grab select-none items-center gap-1 pe-2 active:cursor-grabbing", carried?.id === c.id && "opacity-50")}
                      >
                        <span className="grid h-11 w-9 shrink-0 touch-none place-items-center text-muted-foreground" title={text("dragOnto", { name: c.name })}>
                          <GripVertical className="h-4 w-4" aria-hidden />
                        </span>
                        <StatusDot status={c.status} />
                        <span className="ms-1.5 min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">{c.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">{where}</span>
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-10 shrink-0"
                          aria-label={`${text("place")}: ${c.name}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => placeAt(c, 0.5, 0.5)}
                        >
                          {text("place")}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className="order-2 min-w-0">{card}</div>

      </div>

      {carried && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg"
          style={{ left: carried.x, top: carried.y }}
        >
          <Video className="h-4 w-4" aria-hidden />
          {carried.name}
        </div>
      )}

      {confirmRemove && (
        <ConfirmDelete
          title={text("removePlanTitle")}
          body={text("removePlanText")}
          confirmLabel={text("removePlan")}
          onConfirm={() => removePlan.mutateAsync(floor)}
          onClose={() => setConfirmRemove(false)}
        />
      )}
    </div>
  );
}
