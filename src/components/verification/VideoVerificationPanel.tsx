/**
 * Verify from a video file: the Verification console's "Video file" view.
 * Play a video from this computer and recognise the faces in it against the
 * enrolled gallery.
 *
 * While it plays, every face in the frame is looked for several times a second with a
 * detector that finds every face of a crowd (lib/crowdFaces; where it cannot
 * load, MediaPipe's, looking at the frame in closer and closer tiles) and a
 * paused frame, or Capture Frame, is looked at more closely still. Each face is followed from look to look
 * (lib/videoFaceTracks) and drawn on the video with what recognition said
 * about it. A face is sent to the server once — the same detect→embed→
 * identify pipeline as a camera, so a non-face is dropped and a stranger
 * reads as "no match" rather than a false high score — and again only when it
 * comes back bigger after an inconclusive answer. Only the face crops leave
 * the browser; the video itself is never uploaded.
 *
 * With Pre-process on (the default) a video is gone through once before it is
 * played (lib/videoPrepare): every face found, followed and recognised, so it
 * plays with all boxes and names in place from the first frame. Off, or
 * skipped with Play now, faces are found and recognised while it plays.
 *
 * The console keeps this view mounted while the live cameras (or another page)
 * show, so the clip and its results are still there on coming back; `active`
 * is false meanwhile, and the video is paused so nobody's unseen clip keeps
 * playing or sending faces.
 */
import { useState, useRef, useCallback, useEffect, useMemo, type DragEvent, type MouseEvent, type PointerEvent } from "react";
import { AlertCircle, Loader2, Camera, Play, Pause, SkipForward, SkipBack, Upload, Video, Zap, ZapOff, UserX, ScanFace, Clock, Repeat, Maximize, CheckCircle2, UserRound, Users, Film, Download, ZoomIn, ZoomOut, Crosshair, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import { recordRun } from "@/lib/activityLog";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { useSettings } from "@/stores/settingsStore";
import { getOrCreateImageDetector, getOrCreateImageLandmarker, warmupRecognitionPipeline } from "@/lib/preloader";
import { affordableLevels, detectFacesTiled, landmarksBox, ZOOM_LEVELS, type FaceBox } from "@/lib/tiledFaceDetection";
import { identifyCrop, pictureOf, type CropFace, type VerifyOutcome } from "@/lib/videoVerify";
import { affordableSide, CROWD_THRESHOLD, FAINT_THRESHOLD, getCrowdDetector, lookSize, PLAYING_SIDES, STILL_SIDE, type CrowdDetector } from "@/lib/crowdFaces";
import { matchFloor, type Calibration } from "@/lib/calibration";
import { assignLook, BETTER_WAITING, boxAt, cosine, FaceGroups, glide, isDrawn, isSureFace, lookGap, nextToRecognise, onVideoAt, pictureQuality, rowsFrom, rowsInView, settle, withLook, withSighting, worthRetrying, SAME_PLACE_COSINE, seenTogether, shotsOf, wantsShot, type Box, type Drawn, type FaceRow, type FaceTrack } from "@/lib/videoFaceTracks";
import { canPlayThrough, playThrough, prepareMoments, seekFrame, videoLoaded } from "@/lib/videoPrepare";
import { drawVideoFaces, type OverlayFace } from "@/lib/videoFaceOverlay";
import { computeContainMapping } from "@/lib/videoCoordMapper";
import { centredOn, CLICK_ZOOM, easeTo, faceNear, panBy, wheelFactor, WHOLE, zoomAt, zoomedMapping, zoomForFace, type ZoomView } from "@/lib/videoZoom";
import { download, savedName, saveProcessedVideo } from "@/lib/videoExport";
import PeopleGallery from "@/components/verification/PeopleGallery";
import { categoryOf } from "@/lib/matchAlerts";
import { CATEGORY_COLORS } from "@/types/verification";
import { VideoPeople } from "@/lib/videoPeople";
import VideoTimeline from "@/components/verification/VideoTimeline";
import VideoTimelinePanel from "@/components/verification/VideoTimelinePanel";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { appearanceAt, appearancesOf, clock, type Appearance } from "@/lib/videoAppearances";
import { lookBelowFace, lookOfBody, personBoxes, snapshotOf, type NBox } from "@/lib/personAppearance";
import type { BodySighting } from "@/lib/personTracker";
import type { ObjectDetector } from "@mediapipe/tasks-vision";

const getDetector = () => getOrCreateImageDetector(0.3);

/**
 * How often faces are looked for while the video plays: as often as this
 * computer can, up to about seven times a second (small faces in a crowd move
 * past their own width in half a second). The looking is done off the page's
 * thread, so the player stays smooth; a pause between looks leaves the
 * computer time for the rest.
 */
const LOOK_EVERY_MS = 80;
const MAX_LOOK_GAP_MS = 2000;
const LOOK_SHARE = 0.3;
/** Except on a still frame, bodies are looked for this far apart (video seconds): that is done on the page's thread. */
const BODIES_EVERY_S = 0.5;

/** The wait between looks while playing, for looks that take `lookMs`. */
const lookWait = (lookMs: number) => Math.min(MAX_LOOK_GAP_MS, Math.max(LOOK_EVERY_MS, lookMs * LOOK_SHARE));
/** Longest a box stays past the last look (video seconds): while playing, by how often looks come; on a still frame. */
const SHORTEST_HOLD_S = 0.4;
const LONGEST_HOLD_S = 0.8;
const STILL_HOLD_S = 0.1;
/** Video seconds from one look to the next while playing. */
const lookEveryS = (lookMs: number, rate: number) => ((lookWait(lookMs) + lookMs) / 1000) * Math.max(1, rate);
/** How long a box lasts past the look that saw it: until the next look's answer is in, and a little more. */
const playingHoldS = (lookMs: number, rate: number) =>
  Math.min(LONGEST_HOLD_S, Math.max(SHORTEST_HOLD_S, 1.3 * (lookEveryS(lookMs, rate) + (lookMs / 1000) * Math.max(1, rate))));
/** Its faces found, a video is ready to play once they are recognised, or after this long: the rest are recognised as it plays, those on it first. */
const RECOGNISE_WAIT_S = 30;
/** How much of the progress bar finding the faces is; recognising them is the rest. */
const SCAN_SHARE = 0.7;
/** A click on the player waits this long for a second one (a double click zooms). */
const DOUBLE_CLICK_MS = 230;
/** The view follows a face zoomed to; this long (s) after it was last seen it stays where it is. */
const FOLLOW_LOST_S = 2;
/**
 * How closely MediaPipe's detector looks at a frame (the tiles its long side is cut into). A
 * still frame (paused, sought, Capture Frame) at every level, for the
 * smallest faces; while it plays, the closest look this computer can make in
 * PLAYING_LOOK_MS (every level with graphics acceleration, fewer without).
 */
const STILL_LEVELS = [...ZOOM_LEVELS, 8];
const PLAYING_CHOICES = [[...ZOOM_LEVELS, 8], ZOOM_LEVELS, [2, 3, 4], [2, 3]];
const PLAYING_LOOK_MS = 250;

/** One look's faces, how long it took, and what that is per unit of work. */
interface Looked {
  faces: FaceBox[];
  /** What it is not sure of: only ever a face already followed. */
  faint?: FaceBox[];
  ms: number;
  views?: number;
  megapixels?: number;
}

/** What a look is for: a still frame, the video as it plays, or going through it beforehand. */
type LookFor = "still" | "playing" | "prepare";

/** A look with the crowd detector, as closely as this computer can afford while playing. */
async function lookAtCrowd(crowd: CrowdDetector, frame: HTMLCanvasElement, mode: LookFor, msPerMp: number): Promise<Looked> {
  const side = mode === "still" ? STILL_SIDE : mode === "prepare" ? PLAYING_SIDES[0] : affordableSide(frame.width, frame.height, msPerMp, PLAYING_LOOK_MS);
  const { width, height } = lookSize(frame.width, frame.height, side);
  const started = performance.now();
  const found = await crowd.detect(frame, side, FAINT_THRESHOLD);
  const faces = found.filter((f) => f.score >= CROWD_THRESHOLD);
  const faint = found.filter((f) => f.score < CROWD_THRESHOLD);
  return { faces, faint, ms: performance.now() - started, megapixels: (width * height) / 1e6 };
}

/** A look with MediaPipe's detector, in closer and closer tiles. */
async function lookInTiles(frame: HTMLCanvasElement, still: boolean, msPerView: number): Promise<Looked> {
  const detector = await getDetector();
  // The face check (a face mesh) turns down patterns and the backs of heads
  // that a close look takes for faces. Every face must pass it, however sure
  // the detector is: up close it puts boxes on shirts and hands. Without the
  // check (it failed to load), only the faces it is surest of are kept.
  const landmarker = await getOrCreateImageLandmarker().catch(() => null);
  const findFace = landmarker ? (crop: HTMLCanvasElement) => landmarksBox(landmarker.detect(crop).faceLandmarks[0]) : undefined;
  const levels = still ? STILL_LEVELS : [...affordableLevels(frame.width, frame.height, msPerView, PLAYING_LOOK_MS, PLAYING_CHOICES)];
  const started = performance.now();
  const { faces, views } = detectFacesTiled(frame, detector, { findFace, levels, confirmAll: true });
  return { faces, ms: performance.now() - started, views };
}

/**
 * Faces being recognised at once; the rest wait their turn. The server reads
 * one at a time (about one a second without a graphics card): more at once
 * only makes each answer later, for faces chosen too long ago.
 */
const MAX_IN_FLIGHT = 2;

function isVideoFile(file: Pick<File, "type" | "name">): boolean {
  if (file.type) return file.type.startsWith("video/");
  return /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(file.name);
}

/**
 * The face with a margin of half its size: as a JPEG data URL for the server
 * to find and read it, as an object URL for the results list, and where the
 * face is in it (the server's face must be that one, not one in the margin).
 */
function facePicture(frame: HTMLCanvasElement, bb: Box): { dataUrl: string; url: string; again: () => string; face: CropFace } {
  const { x, y, w, h, face } = pictureOf(frame.width, frame.height, bb);
  const fc = document.createElement("canvas");
  fc.width = face.width;
  fc.height = face.height;
  fc.getContext("2d")!.drawImage(frame, x, y, w, h, 0, 0, fc.width, fc.height);
  const dataUrl = fc.toDataURL("image/jpeg", 0.92);
  const binary = atob(dataUrl.split(",")[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: "image/jpeg" });
  // `again`: a second URL of the picture, to keep when the first one goes.
  return { dataUrl, url: URL.createObjectURL(blob), again: () => URL.createObjectURL(blob), face };
}

/** A face's pictures go with it. */
function releasePictures(tr: FaceTrack): void {
  URL.revokeObjectURL(tr.thumbnail);
  tr.shots?.forEach((s) => URL.revokeObjectURL(s.url));
}

/** A face's picture waiting to be recognised. */
interface Job {
  id: string;
  tries: number;
  image: string;
  face: CropFace;
}

interface OverlayLabels {
  nomatch: string;
  error: string;
}

/** Whether the server read a real face in this track's box (someone recognised, or not enrolled). */
function isConfirmedFace(tr: FaceTrack): boolean {
  return tr.outcome?.status === "match" || tr.outcome?.status === "nomatch";
}

/** How a face is drawn on the video: in `box`, with what recognition said. */
function overlayFace(tr: FaceTrack, box: Box, labels: OverlayLabels): OverlayFace {
  const o = tr.outcome;
  // Surely a face, the server's answer still to come: a plain box, no label.
  if (!o) return { box, tone: "pending", label: "" };
  if (o.status === "match" && o.match) {
    const category = categoryOf(o.match.tags);
    return {
      box,
      tone: "match",
      label: `${o.match.name} ${Math.round(o.match.confidence * 100)}%`,
      color: category === "Guest" ? undefined : CATEGORY_COLORS[category],
    };
  }
  if (o.status === "nomatch") return { box, tone: "nomatch", label: labels.nomatch };
  // The server found no face there (the back of a head, a pattern): a faint
  // box, no label, and not in the list.
  if (o.status === "noface") return { box, tone: "noface", label: "" };
  return { box, tone: "error", label: labels.error };
}

const ZOOM_BUTTON = "flex h-7 items-center justify-center rounded transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

export interface VideoVerificationPanelProps {
  /** False while the view is hidden (live cameras, or another page showing). */
  active?: boolean;
}

export default function VideoVerificationPanel({ active = true }: VideoVerificationPanelProps) {
  const { t } = useI18n();
  const { currentTenant } = useTenant();
  const tenantId = isOfflineMode ? "default" : (currentTenant?.id ?? "");
  // The same match bar as live recognition (Settings → match threshold).
  const { settings } = useSettings();
  const matchThreshold = settings.matchThreshold;

  const [video, setVideo] = useState<{ url: string; name: string } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [tracks, setTracks] = useState<FaceTrack[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [stats, setStats] = useState({ framesProcessed: 0 });

  // ─── Processing the video before it plays ───
  const [preprocess, setPreprocess] = useState(true);
  /** How far it has got: looks taken, then faces waiting for the server. Null when not running. */
  const [prep, setPrep] = useState<{ stage: "scan" | "recognise"; done: number; total: number; secondsLeft?: number } | null>(null);
  /** The video processed (its URL), and the one whose processing was skipped. */
  const [prepared, setPrepared] = useState<{ url: string } | null>(null);
  const [skipped, setSkipped] = useState<string | null>(null);
  const skippedRef = useRef(skipped);
  skippedRef.current = skipped;
  const preparedRef = useRef(prepared);
  preparedRef.current = prepared;
  /** While it runs, the player is moved by it alone. */
  const preparingRef = useRef(false);
  /** While its looks are being taken. */
  const scanningRef = useRef(false);
  /** The next look to take, to go on where it stopped (another view was open meanwhile). */
  const prepAtRef = useRef<{ url: string; next: number }>({ url: "", next: 0 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const autoCaptureRef = useRef(autoCapture);
  const activeRef = useRef(active);
  const tracksRef = useRef<FaceTrack[]>([]);
  const videoUrlRef = useRef<string | null>(null);
  /** A look is running: looks never overlap. */
  const busyRef = useRef(false);
  /** How long a look while playing takes here, and one view of it (ms, smoothed). */
  const lookMsRef = useRef(0);
  const msPerViewRef = useRef(0);
  const msPerMpRef = useRef(0);
  /** The first look warms the detector up (shaders, compilation): not a measure of it. */
  const warmedRef = useRef(false);
  /** Every moment of the video looked at, in order: a face not seen in the latest is not drawn. */
  const looksRef = useRef<number[]>([]);
  /** Each face's template (unit length) and which faces are one person. */
  const probesRef = useRef(new Map<string, { vec: Float32Array; cal: Calibration | null }>());
  const groupsRef = useRef(new FaceGroups());
  /** Faces that came up where another was lost: one person if their templates agree (SAME_PLACE_COSINE). */
  const placesRef = useRef<Array<[string, string]>>([]);
  /** Those of them that are one person by their templates: only these share a name. */
  const alikeRef = useRef(new FaceGroups());
  /** People followed through their faces being lost (see VideoPeople). */
  const peopleRef = useRef(new VideoPeople());
  /** The person detector: null before it is asked for, false while loading (or when it could not be). */
  const personDetectorRef = useRef<ObjectDetector | false | null>(null);
  /** The moment of the video bodies were last looked for. */
  const bodiesAtRef = useRef(-1);
  /** Faces waiting to be recognised, and how many are being recognised now. */
  const queueRef = useRef<Job[]>([]);
  const inFlightRef = useRef(0);
  const matcherRef = useRef({ tenantId, matchThreshold });

  useEffect(() => { autoCaptureRef.current = autoCapture; }, [autoCapture]);
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { matcherRef.current = { tenantId, matchThreshold }; }, [tenantId, matchThreshold]);

  // Warm the recognition backend as soon as the page opens, so the first
  // match does not wait out a cold model load.
  useEffect(() => { warmupRecognitionPipeline(tenantId); }, [tenantId]);
  // The detector too, once the view is shown: the first look then does not
  // wait for it. (A failed load is reported, and got round, at the look.)
  useEffect(() => { if (active) getCrowdDetector().catch(() => {}); }, [active]);

  // Our object URLs go with the page.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
      tracksRef.current.forEach(releasePictures);
      tracksRef.current = [];
      queueRef.current = [];
    };
  }, []);

  // Hidden (Live cameras chosen, or another page open): pause, so a clip
  // nobody is watching does not keep playing, or keep sending faces.
  useEffect(() => {
    if (!active) videoRef.current?.pause();
  }, [active]);

  /** The faces, for the list (state) and for the drawing loop (ref), at once. */
  const commit = useCallback((next: FaceTrack[]) => {
    tracksRef.current = next;
    setTracks(next);
  }, []);

  const clearFaces = useCallback(() => {
    tracksRef.current.forEach(releasePictures);
    queueRef.current = [];
    looksRef.current = [];
    probesRef.current.clear();
    groupsRef.current.clear();
    placesRef.current = [];
    alikeRef.current.clear();
    peopleRef.current.clear();
    commit([]);
    setStats({ framesProcessed: 0 });
  }, [commit]);

  /**
   * Faces followed apart (lost in a crowd, gone and back) that are one
   * person: this face is the same as any whose template is as close as a
   * match needs to be (the probe's calibrated bar, never below the engine's
   * identity gate). Without a calibration there is no safe bar: none join.
   */
  const sameAs = useCallback((id: string, probe: NonNullable<VerifyOutcome["probe"]>, confidence: number) => {
    const n = Math.hypot(...probe.embedding) || 1;
    const vec = Float32Array.from(probe.embedding, (v) => v / n);
    const bar = probe.calibration ? matchFloor(probe.calibration, confidence) : null;
    const membersOf = (groups: FaceGroups, of: string) => tracksRef.current.filter((tr) => groups.root(tr.id) === groups.root(of));
    // Two faces in the video at one moment are two people, however alike
    // (side by side, the server can read the one in the other's picture).
    const join = (groups: FaceGroups, other: string) => {
      if (groups.root(other) !== groups.root(id) && !seenTogether(membersOf(groups, id), membersOf(groups, other))) groups.join(other, id);
    };
    if (bar !== null) {
      for (const [other, seen] of probesRef.current) {
        if (other !== id && cosine(vec, seen.vec) >= bar) {
          join(groupsRef.current, other);
          join(alikeRef.current, other);
        }
      }
    }
    probesRef.current.set(id, { vec, cal: probe.calibration });
    for (const [a, b] of placesRef.current) {
      const other = a === id ? b : b === id ? a : null;
      const seen = other && probesRef.current.get(other);
      if (other && seen && cosine(vec, seen.vec) >= SAME_PLACE_COSINE) join(groupsRef.current, other);
    }
  }, []);

  // ─── Recognition, a few faces at a time ───
  const pump = useCallback(() => {
    while (inFlightRef.current < MAX_IN_FLIGHT && queueRef.current.length > 0) {
      const next = nextToRecognise(queueRef.current, tracksRef.current, videoRef.current?.currentTime ?? 0, undefined, scanningRef.current);
      if (next === -1) break; // each waits for its best picture
      const [job] = queueRef.current.splice(next, 1);
      inFlightRef.current += 1;
      const { tenantId: tid, matchThreshold: threshold } = matcherRef.current;
      void identifyCrop(job.image, tid, threshold, job.face)
        .then(({ probe, ...outcome }: VerifyOutcome) => {
          // A reply for a face since cleared, or sent again since, is stale.
          const current = tracksRef.current;
          const i = current.findIndex((tr) => tr.id === job.id && tr.tries === job.tries);
          if (i === -1) return;
          if (probe) sameAs(job.id, probe, threshold);
          const after = current.slice();
          after[i] = { ...current[i], outcome: settle(current[i].outcome, outcome) };
          commit(after);
        })
        .finally(() => {
          inFlightRef.current -= 1;
          pump();
        });
    }
  }, [commit, sameAs]);

  /**
   * One look's faces, found at video time `t`: continue the faces being
   * followed, start the new ones, and send what needs recognising.
   */
  const absorb = useCallback((frame: HTMLCanvasElement, sure: readonly FaceBox[], faint: readonly FaceBox[], t: number, bodies: BodySighting[] | null = null) => {
    looksRef.current = withLook(looksRef.current, t);
    const before = tracksRef.current;
    const asBox = (f: FaceBox): Box => ({ x: f.x, y: f.y, width: f.width, height: f.height });
    const kept = assignLook(before, sure.map(asBox), faint.map(asBox), t, lookGap(lookEveryS(lookMsRef.current, videoRef.current?.playbackRate ?? 1)), looksRef.current);
    const found = kept.map((k) => (k.box < sure.length ? sure[k.box] : faint[k.box - sure.length]));
    const boxes = found.map(asBox);
    const assignment = kept.map((k) => k.track);
    const next = before.slice();
    const sends: Job[] = [];
    const replaced: string[] = [];
    boxes.forEach((box, i) => {
      const ti = assignment[i];
      const quality = pictureQuality(found[i]);
      if (ti >= 0) {
        const tr = next[ti];
        let updated: FaceTrack = { ...tr, seenAt: withSighting(tr.seenAt, { t, box }), seen: tr.seen + 1, score: Math.max(tr.score ?? 0, found[i].score) };
        // Still waiting its turn: it goes with the best picture seen so far.
        // Answered inconclusively: again, with a clearly better one.
        const job = queueRef.current.find((q) => q.id === tr.id);
        const isSure = kept[i].box < sure.length;
        const better = isSure && quality >= (tr.sentQuality ?? 0) * BETTER_WAITING;
        const send = better && (!!job || worthRetrying(tr, quality));
        const keep = isSure && wantsShot(tr.shots ?? [], t);
        const pic = send || keep ? facePicture(frame, box) : null;
        if (pic && keep) updated = { ...updated, shots: [...(tr.shots ?? []), { t, url: send ? pic.again() : pic.url }] };
        if (pic && send) {
          replaced.push(tr.thumbnail);
          updated = { ...updated, thumbnail: pic.url, sentWidth: box.width, sentQuality: quality, tries: job ? tr.tries : tr.tries + 1 };
          if (job) Object.assign(job, { image: pic.dataUrl, face: pic.face });
          else sends.push({ id: tr.id, tries: updated.tries, image: pic.dataUrl, face: pic.face });
        }
        next[ti] = updated;
      } else {
        const pic = facePicture(frame, box);
        const id = `vf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        next.push({ id, seenAt: [{ t, box }], seen: 1, score: found[i].score, thumbnail: pic.url, sentWidth: box.width, sentQuality: quality, tries: 1, outcome: null, shots: [{ t, url: pic.again() }] });
        sends.push({ id, tries: 1, image: pic.dataUrl, face: pic.face });
      }
    });
    // A new face that is someone followed before (back on the body followed
    // all along, or where a face was lost a moment ago) is one line in the
    // results while nobody is recognised, if their templates agree (sameAs).
    // Never a name: in a crowd the next face there can be someone else's, so
    // a name comes only from the server reading this very face.
    const W = frame.width || 1;
    const H = frame.height || 1;
    const snap = snapshotOf(frame, W, H);
    const asNBox = (b: Box): NBox => ({ x: b.x / W, y: b.y / H, w: b.width / W, h: b.height / H });
    const known = new Set(before.map((tr) => tr.id));
    const faces = boxes.map((box, i) => {
      const trackId = assignment[i] >= 0 ? next[assignment[i]].id : next[before.length + boxes.slice(0, i).filter((_, k) => assignment[k] < 0).length].id;
      const nbox = asNBox(box);
      return { trackId, box: nbox, look: snap ? lookBelowFace(snap, nbox) : null, isNew: !known.has(trackId) };
    });
    const earlier = peopleRef.current.look(t, bodies?.map((b) => ({ ...b, look: snap ? lookOfBody(snap, b.box) : null })) ?? null, faces);
    for (const [id, link] of earlier) {
      if (link.kind === "look") continue; // looks alone: a lead, not this person for sure
      placesRef.current.push([link.trackId, id]);
    }
    commit(next);
    replaced.forEach((url) => URL.revokeObjectURL(url));
    queueRef.current.push(...sends);
    pump();
  }, [commit, pump]);

  /**
   * Look for faces in the frame shown: still frames (paused, sought,
   * Capture Frame) most closely. Resolves to how many were found, or null
   * when it could not look (another look running, video not ready). `at`: the
   * moment of the frame shown, where the player's clock has already gone on.
   */
  const look = useCallback(async (mode: LookFor, at?: number): Promise<number | null> => {
    const el = videoRef.current;
    if (busyRef.current || !el || el.readyState < 2 || !el.videoWidth) return null;
    busyRef.current = true;
    try {
      const frame = document.createElement("canvas");
      frame.width = el.videoWidth;
      frame.height = el.videoHeight;
      frame.getContext("2d")!.drawImage(el, 0, 0);
      const t = at ?? el.currentTime;
      const clip = videoUrlRef.current;
      const crowd = await getCrowdDetector().catch((e) => {
        console.warn("[VideoCheck] crowd detector unavailable; using the close-up looks:", e);
        return null;
      });
      const looked = crowd ? await lookAtCrowd(crowd, frame, mode, msPerMpRef.current) : await lookInTiles(frame, mode === "still", msPerViewRef.current);
      // Another video was opened meanwhile: these faces are not in it.
      if (videoUrlRef.current !== clip) return null;
      const { faces } = looked;
      const started = performance.now() - looked.ms;
      // People's bodies, to follow them while their faces are lost. The
      // person detector loads in the background; looks go on without it.
      if (personDetectorRef.current === null) {
        personDetectorRef.current = false;
        void import("@/lib/personDetector")
          .then((m) => m.getPersonDetector("IMAGE"))
          .then((d) => {
            personDetectorRef.current = d;
          })
          .catch((e) => console.warn("[VideoCheck] person detector unavailable; following faces only:", e));
      }
      const pd = personDetectorRef.current;
      let bodies: BodySighting[] | null = null;
      if (pd && (mode === "still" || Math.abs(t - bodiesAtRef.current) >= BODIES_EVERY_S)) {
        bodiesAtRef.current = t;
        try {
          bodies = personBoxes(pd.detect(frame), frame.width, frame.height).map((box) => ({ box }));
        } catch {
          bodies = null;
        }
      }
      const ms = performance.now() - started;
      const smooth = (was: number, now: number) => (was ? was * 0.5 + now * 0.5 : now);
      if (warmedRef.current) {
        if (looked.megapixels) msPerMpRef.current = smooth(msPerMpRef.current, looked.ms / looked.megapixels);
        if (looked.views) msPerViewRef.current = smooth(msPerViewRef.current, ms / looked.views);
        if (mode === "playing") lookMsRef.current = smooth(lookMsRef.current, ms);
      }
      warmedRef.current = true;
      setStats((s) => ({ ...s, framesProcessed: s.framesProcessed + 1 }));
      absorb(frame, faces, looked.faint ?? [], t, bodies);
      return faces.length;
    } finally {
      busyRef.current = false;
    }
  }, [absorb]);

  const lookFailed = useCallback((err: unknown) => {
    console.error("Video verification detection error:", err);
    setError(t("verifyVideo.detectFailed"));
  }, [t]);

  const captureFrame = useCallback(async () => {
    const el = videoRef.current;
    if (!el || el.readyState < 2) {
      setError(t("verifyVideo.notReady"));
      return;
    }
    setCapturing(true);
    setError(null);
    try {
      // Let a look already running finish first.
      for (let waited = 0; busyRef.current && waited < 40; waited++) await new Promise((r) => setTimeout(r, 50));
      const found = await look("still");
      if (found === 0) setError(t("verifyVideo.noFaceFrame"));
    } catch (err) {
      lookFailed(err);
    } finally {
      setCapturing(false);
    }
  }, [look, lookFailed, t]);

  const openFile = useCallback((files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!isVideoFile(file)) {
      setError(t("verifyVideo.chooseVideo"));
      return;
    }
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    const url = URL.createObjectURL(file);
    videoUrlRef.current = url;
    setVideo({ url, name: file.name });
    setError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPrepared(null);
    setSkipped(null);
    prepAtRef.current = { url, next: 0 };
    clearFaces();
  }, [clearFaces, t]);

  const preparing = !!video && preprocess && active && prepared?.url !== video.url && skipped !== video.url;
  useEffect(() => {
    const el = videoRef.current;
    if (!preparing || !video || !el) return;
    const url = video.url;
    let stopped = false;
    preparingRef.current = true;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const run = async () => {
      if (!el.paused) el.pause();
      const loaded = await videoLoaded(el);
      if (stopped) return;
      const moments = loaded ? prepareMoments(el.duration) : [];
      if (moments.length === 0) throw new Error("the video did not load, or its length is unknown");
      let failures = 0;
      scanningRef.current = true;
      const carefully = (at?: number) => look("prepare", at).catch((e) => { console.warn("[VideoCheck] a look failed:", e); return null; });
      let first = prepAtRef.current.url === url ? prepAtRef.current.next : 0;
      if (canPlayThrough(el)) {
        while (busyRef.current && !stopped) await pause(20);
        if (first > 0 || el.currentTime > 0.01) await seekFrame(el, moments[first] ?? 0);
        if (stopped) return;
        first = await playThrough(el, moments, first, async (i, at) => {
          setPrep({ stage: "scan", done: i, total: moments.length });
          prepAtRef.current = { url, next: i + 1 };
          await carefully(at);
        }, () => stopped);
        if (stopped) return;
      }
      // What was not gone through that way: the player is moved to each moment.
      let coming: Promise<boolean> | null = null;
      for (let i = first; i < moments.length; i++) {
        setPrep({ stage: "scan", done: i, total: moments.length });
        // A look already running (the video was playing) finishes first.
        while (busyRef.current && !stopped) await pause(20);
        if (stopped) return;
        const there: boolean = await (coming ?? seekFrame(el, moments[i]));
        if (stopped) return;
        const looking = there ? carefully() : null;
        // The look has its own copy of the frame: the player goes on to the next meanwhile.
        coming = i + 1 < moments.length ? seekFrame(el, moments[i + 1]) : null;
        const found = await looking;
        if (stopped) return;
        // A frame that cannot be shown or looked at is passed over; several in a row are not.
        failures = found === null ? failures + 1 : 0;
        if (failures >= 5) throw new Error("several frames in a row could not be looked at");
        prepAtRef.current = { url, next: i + 1 };
      }
      // Glimpses that never became sure faces are not worth the server's time.
      const sure = new Set(tracksRef.current.filter(isSureFace).map((tr) => tr.id));
      queueRef.current = queueRef.current.filter((q) => sure.has(q.id));
      scanningRef.current = false;
      pump();
      const total = queueRef.current.length + inFlightRef.current;
      const began = performance.now();
      for (let left = total; left > 0 && performance.now() - began < RECOGNISE_WAIT_S * 1000; left = queueRef.current.length + inFlightRef.current) {
        const done = total - left;
        // At the pace of the answers so far, once there are a few to go by.
        const secondsLeft = done >= 3 ? ((performance.now() - began) / 1000 / done) * left : undefined;
        setPrep({ stage: "recognise", done, total, secondsLeft });
        await pause(100);
        if (stopped) return;
      }
      setPrepared({ url });
    };
    run()
      .catch((e) => {
        if (stopped) return;
        console.warn("[VideoCheck] not processed beforehand:", e);
        setSkipped(url);
        setError(t("verifyVideo.cannotPrepare"));
      });
    return () => {
      // Done, skipped or switched off: the player is the user's, at the start.
      // (Only hidden: it goes on from here when shown again.)
      stopped = true;
      preparingRef.current = false;
      scanningRef.current = false;
      setPrep(null);
      if (activeRef.current && videoUrlRef.current === url) {
        el.currentTime = 0;
        setCurrentTime(0);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new language does not start it again
  }, [preparing, video, look, pump]);

  /** Play without waiting for the rest: what is not processed yet is found while it plays. */
  const playNow = () => {
    if (!video) return;
    const all = prep?.stage === "recognise";
    if (all) setPrepared({ url: video.url });
    else setSkipped(video.url);
    playNextRef.current = true;
  };
  const playNextRef = useRef(false);
  useEffect(() => {
    if (preparing || !playNextRef.current) return;
    playNextRef.current = false;
    void videoRef.current?.play()?.catch(() => {});
  }, [preparing]);
  /** Clear: the faces go, and are found again as the video plays (or processed again, with the switch). */
  const clearAll = () => {
    clearFaces();
    setPrepared(null);
    setSkipped(video?.url ?? null);
    prepAtRef.current = { url: "", next: 0 };
  };
  const isPrepared = !!video && prepared?.url === video.url;

  const onDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    openFile(e.dataTransfer.files);
  }, [openFile]);

  // ─── Playback wiring ───
  useEffect(() => {
    const el = videoRef.current;
    if (!video || !el) return;
    const onPlay = () => setIsPlaying(!preparingRef.current);
    const onPause = () => setIsPlaying(false);
    const onTime = () => {
      // Being processed, it runs out of sight: the page shows its start.
      if (preparingRef.current) {
        setDuration(el.duration || 0);
        return;
      }
      setCurrentTime(el.currentTime);
      setDuration(el.duration || 0);
    };
    // A still frame (paused, sought) is looked at closely, so pausing
    // anywhere shows every face in that frame and who each is.
    let retry = 0;
    const onStill = () => {
      window.clearTimeout(retry);
      // Being processed, or processed already: its faces are known.
      if (preparingRef.current || preparedRef.current?.url === video.url) return;
      if (!el.paused || !autoCaptureRef.current || !activeRef.current) return;
      if (busyRef.current) {
        retry = window.setTimeout(onStill, 120);
        return;
      }
      look("still").catch(lookFailed);
    };
    // A video just loaded has no picture to copy until it plays or seeks: a
    // step past the start gives the first frame, whose faces are then shown.
    const onLoaded = () => {
      if (preparingRef.current) return;
      if (el.currentTime === 0) el.currentTime = 0.001;
      else onStill();
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("loadedmetadata", onTime);
    el.addEventListener("loadeddata", onLoaded);
    el.addEventListener("pause", onStill);
    el.addEventListener("seeked", onStill);
    return () => {
      window.clearTimeout(retry);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("loadedmetadata", onTime);
      el.removeEventListener("loadeddata", onLoaded);
      el.removeEventListener("pause", onStill);
      el.removeEventListener("seeked", onStill);
    };
  }, [video, look, lookFailed]);

  // While it plays: a look several times a second, or as often as this computer
  // keeps up with (one at a time).
  useEffect(() => {
    if (!isPlaying || !autoCapture || isPrepared) return;
    let timer = 0;
    let stopped = false;
    const schedule = () => {
      const wait = lookWait(lookMsRef.current);
      timer = window.setTimeout(async () => {
        if (stopped) return;
        if (autoCaptureRef.current) await look("playing").catch(lookFailed);
        if (!stopped) schedule();
      }, wait);
    };
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [isPlaying, autoCapture, isPrepared, look, lookFailed]);

  // ─── The faces, drawn on the video ───
  const labels = useMemo<OverlayLabels>(() => ({
    nomatch: t("verifyVideo.overlayNoMatch"),
    error: t("verifyVideo.error"),
  }), [t]);

  /** Whether a face is on the video at `now`: while the looks see it there, and it may be drawn. */
  const isOnVideo = useCallback((tr: FaceTrack, now: number) => {
    const el = videoRef.current;
    if (!el || !isDrawn(tr)) return false;
    // A box stays until the next look, which moves it or takes it away; on a
    // still frame, only the faces seen in that very frame.
    const hold = preparingRef.current ? 0 : el.paused ? STILL_HOLD_S : playingHoldS(lookMsRef.current, el.playbackRate);
    return onVideoAt(tr, now, looksRef.current, hold);
  }, []);

  // ─── Zoom ───
  /** Where the view is, and where it is going (see videoZoom). */
  const viewRef = useRef<ZoomView>(WHOLE);
  const goalRef = useRef<ZoomView>(WHOLE);
  /** The face the view follows, and when (page's clock) it was last seen. */
  const followRef = useRef<{ id: string; seen: number } | null>(null);
  /** The faces drawn in the last frame, to know which one the mouse is on. */
  const shownRef = useRef<Array<{ id: string; box: Box }>>([]);
  const movedAtRef = useRef(0);
  const [zoomShown, setZoomShown] = useState(1);
  const [following, setFollowing] = useState(false);

  const follow = useCallback((id: string | null) => {
    followRef.current = id ? { id, seen: performance.now() } : null;
    setFollowing(!!id);
  }, []);
  const goTo = useCallback((goal: ZoomView) => {
    goalRef.current = goal;
    setZoomShown(goal.s);
    if (goal.s === 1) follow(null);
  }, [follow]);
  const resetZoom = useCallback(() => goTo(WHOLE), [goTo]);
  const stopFollowing = useCallback(() => {
    follow(null);
    goalRef.current = viewRef.current;
  }, [follow]);
  const zoomBy = (factor: number) => goTo(zoomAt(goalRef.current, factor, 0.5, 0.5));

  /** A frame of the way to where the view is going; following a face, that is wherever the face is. */
  const moveView = useCallback((el: HTMLVideoElement, now: number, at: number, cw: number, ch: number) => {
    const f = followRef.current;
    if (f) {
      // The same face may go on as another track of that person, once it was lost for a moment.
      const person = alikeRef.current.root(f.id);
      const there = tracksRef.current.filter((x) => alikeRef.current.root(x.id) === person && isOnVideo(x, now));
      const tr = there.find((x) => x.id === f.id) ?? there[0];
      if (tr) {
        f.id = tr.id;
        f.seen = at;
        const m = computeContainMapping(el.videoWidth, el.videoHeight, cw, ch);
        const b = boxAt(tr, now);
        goalRef.current = centredOn(goalRef.current.s, ((b.x + b.width / 2) * m.scale + m.offsetX) / cw, ((b.y + b.height / 2) * m.scale + m.offsetY) / ch);
      } else if (at - f.seen > FOLLOW_LOST_S * 1000) follow(null);
    }
    const was = viewRef.current;
    const v = easeTo(was, goalRef.current, Math.min(0.1, (at - movedAtRef.current) / 1000));
    movedAtRef.current = at;
    if (v === was) return;
    viewRef.current = v;
    el.style.transform = v.s === 1 ? "" : `translate(${v.x * 100}%, ${v.y * 100}%) scale(${v.s})`;
  }, [follow, isOnVideo]);

  /** Where on the player the mouse is (fractions), and the face there. */
  const pointAt = useCallback((e: { clientX: number; clientY: number }) => {
    const el = videoRef.current;
    const r = playerRef.current?.getBoundingClientRect();
    if (!el || !r?.width || !r.height) return null;
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    const m = zoomedMapping(computeContainMapping(el.videoWidth || 1, el.videoHeight || 1, r.width, r.height), viewRef.current, r.width, r.height);
    const face = faceNear(shownRef.current, (px * r.width - m.offsetX) / m.scale, (py * r.height - m.offsetY) / m.scale);
    return { px, py, face, share: face ? (face.box.height * m.scale) / viewRef.current.s / r.height : 0 };
  }, []);

  // The wheel zooms where the mouse is; on a face, the view then follows it.
  // Not through React: its wheel listeners cannot keep the page from scrolling.
  useEffect(() => {
    const player = playerRef.current;
    if (!video || !player) return;
    goTo(WHOLE);
    const onWheel = (e: WheelEvent) => {
      if (preparingRef.current) return;
      const factor = wheelFactor(e);
      // All of it showing already: the page scrolls on.
      if (factor <= 1 && goalRef.current.s === 1) return;
      e.preventDefault();
      const at = pointAt(e);
      if (!at) return;
      goTo(zoomAt(goalRef.current, factor, at.px, at.py));
      if (factor > 1 && at.face && followRef.current?.id !== at.face.id) follow(at.face.id);
      else if (factor > 1 && !at.face) follow(null);
    };
    player.addEventListener("wheel", onWheel, { passive: false });
    return () => player.removeEventListener("wheel", onWheel);
  }, [video, goTo, follow, pointAt]);

  /** Dragging a zoomed picture moves it. */
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const draggedRef = useRef(false);
  const clickTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(clickTimer.current), []);
  const onPointerDown = (e: PointerEvent<HTMLVideoElement>) => {
    draggedRef.current = false;
    if (e.button !== 0 || goalRef.current.s === 1) return;
    dragRef.current = { x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLVideoElement>) => {
    const d = dragRef.current;
    const r = playerRef.current?.getBoundingClientRect();
    if (!d || !r?.width) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    if (!d.moved) follow(null);
    draggedRef.current = true;
    goalRef.current = panBy(goalRef.current, (e.clientX - d.x) / r.width, (e.clientY - d.y) / r.height);
    dragRef.current = { x: e.clientX, y: e.clientY, moved: true };
  };
  const endDrag = () => { dragRef.current = null; };
  const onPlayerClick = () => {
    if (draggedRef.current) return;
    window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(togglePlay, DOUBLE_CLICK_MS);
  };
  /** On a face: that face, followed. Elsewhere: closer there, or all of it again. */
  const onPlayerDoubleClick = (e: MouseEvent<HTMLVideoElement>) => {
    window.clearTimeout(clickTimer.current);
    const at = pointAt(e);
    if (!at || preparingRef.current) return;
    if (at.face && followRef.current?.id !== at.face.id) {
      goTo(zoomAt(goalRef.current, Math.max(1, zoomForFace(at.share) / goalRef.current.s), at.px, at.py));
      follow(at.face.id);
    } else if (goalRef.current.s > 1) resetZoom();
    else goTo(zoomAt(WHOLE, CLICK_ZOOM, at.px, at.py));
  };

  useEffect(() => {
    if (!video || !active) return;
    let raf = 0;
    let drawn = new Map<string, Drawn>();
    const draw = (clock: number) => {
      raf = requestAnimationFrame(draw);
      const el = videoRef.current;
      const canvas = overlayRef.current;
      if (!el || !canvas) return;
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (!cw || !ch) return;
      const dpr = window.devicePixelRatio || 1;
      const bw = Math.round(cw * dpr);
      const bh = Math.round(ch * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      if (!el.videoWidth || !el.videoHeight) return;
      const now = el.currentTime;
      moveView(el, now, clock, cw, ch);
      if (preparingRef.current) return;
      const next = new Map<string, Drawn>();
      const shown: Array<{ id: string; box: Box }> = [];
      const faces = tracksRef.current.filter((tr) => isOnVideo(tr, now)).map((tr) => {
        const box = el.paused ? boxAt(tr, now) : glide(tr, now, clock, drawn.get(tr.id));
        next.set(tr.id, { box, now, clock });
        shown.push({ id: tr.id, box });
        return overlayFace(tr, box, labels);
      });
      drawn = next;
      shownRef.current = shown;
      const m = zoomedMapping(computeContainMapping(el.videoWidth, el.videoHeight, cw, ch), viewRef.current, cw, ch);
      // Zoomed in, only the faces in view: a label must not be left at the edge without its box.
      const visible = faces.filter(({ box: b }) => (b.x + b.width) * m.scale + m.offsetX > 0 && b.x * m.scale + m.offsetX < cw && (b.y + b.height) * m.scale + m.offsetY > 0 && b.y * m.scale + m.offsetY < ch);
      if (visible.length > 0) drawVideoFaces(ctx, visible, m, cw, ch);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [video, active, labels, isOnVideo, moveView]);

  const seek = useCallback((delta: number) => {
    if (videoRef.current && !preparingRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime + delta);
  }, []);

  /** The timeline moved the video to `t`: shown at once, its faces looked at when it settles. */
  const seekTo = useCallback((t: number) => {
    const el = videoRef.current;
    if (!el || preparingRef.current) return;
    el.currentTime = Math.max(0, Math.min(t, el.duration || t));
    setCurrentTime(el.currentTime);
  }, []);

  /** Show a result where it first appeared: the video paused at that moment. */
  const showRow = useCallback((row: FaceRow) => {
    const el = videoRef.current;
    if (!el || preparingRef.current) return;
    el.pause();
    el.currentTime = row.firstT;
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el || preparingRef.current) return;
    if (el.paused) void el.play();
    else el.pause();
  }, []);

  // Faces seen: sightings of faces the server confirmed, not every box the
  // browser's detector proposed (shelves, signs, the backs of heads).
  const facesSeen = useMemo(() => tracks.reduce((n, tr) => n + (isConfirmedFace(tr) ? tr.seen : 0), 0), [tracks]);

  // Groups change only with a reply, which commits new tracks: one memo key.
  const rows = useMemo(() => rowsFrom(tracks, (id) => groupsRef.current.root(id), (id) => alikeRef.current.root(id)), [tracks]);
  // Who is on the video now, first: the list follows it as it plays.
  const { inView, others } = useMemo(
    () => (preparing ? { inView: [] as FaceRow[], others: rows } : rowsInView(rows, tracks, (tr) => isOnVideo(tr, currentTime))),
    [rows, tracks, currentTime, preparing, isOnVideo],
  );

  const summary = useMemo(() => {
    let matched = 0, none = 0, pending = 0;
    for (const r of rows) {
      if (!r.outcome) pending++;
      else if (r.outcome.status === "match") matched++;
      else none++;
    }
    return { matched, none, pending, total: rows.length };
  }, [rows]);

  // Kept for the Calendar, once a video: when it is processed, or, played
  // without that, when it has played to its end, or gives way to another.
  const runRef = useRef<{ url: string; name: string; recorded: boolean; faces: number; matched: number; seconds: number } | null>(null);
  const recordVideo = useCallback((whole: boolean) => {
    const run = runRef.current;
    if (!run || run.recorded || (!whole && run.faces === 0)) return;
    run.recorded = true;
    void recordRun(tenantId, { kind: "video", fileName: run.name, faces: run.faces, matched: run.matched, details: { seconds: Math.round(run.seconds), whole } });
  }, [tenantId]);
  const recordRef = useRef(recordVideo);
  recordRef.current = recordVideo;
  useEffect(() => {
    if (!video) return;
    if (runRef.current?.url !== video.url) {
      recordVideo(false);
      runRef.current = { url: video.url, name: video.name, recorded: false, faces: 0, matched: 0, seconds: 0 };
    }
    // Clear empties the list, not what was found.
    if (summary.total > 0) Object.assign(runRef.current!, { faces: summary.total, matched: summary.matched });
    if (duration > 0) runRef.current!.seconds = duration;
    if (isPrepared) recordVideo(true);
  }, [video, summary, duration, isPrepared, recordVideo]);
  useEffect(() => {
    const el = videoRef.current;
    if (!video || !el) return;
    const onEnded = () => { if (!preparingRef.current) recordRef.current(true); };
    el.addEventListener("ended", onEnded);
    return () => el.removeEventListener("ended", onEnded);
  }, [video]);
  useEffect(() => () => recordRef.current(false), []);

  // The result whose appearances are listed (Detections): the one chosen, or
  // else the first person recognised, or the first face.
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const selected = rows.find((r) => r.key === chosenKey) ?? inView[0] ?? rows.find((r) => r.outcome?.status === "match") ?? rows[0] ?? null;
  const appearanceMap = useMemo(() => {
    const byId = new Map(tracks.map((tr) => [tr.id, tr]));
    const out = new Map<string, Appearance[]>();
    for (const r of rows) out.set(r.key, appearancesOf(r.trackIds.map((id) => byId.get(id)).filter((tr): tr is FaceTrack => !!tr)));
    return out;
  }, [rows, tracks]);
  const detections = selected ? appearanceMap.get(selected.key) ?? [] : [];
  const detectionNow = appearanceAt(detections, currentTime);

  // ─── The people, and all their faces ───
  const [showPeople, setShowPeople] = useState(false);
  const people = useMemo(() => {
    if (!showPeople) return [];
    const byId = new Map(tracks.map((tr) => [tr.id, tr]));
    const known = (r: FaceRow) => (r.outcome?.status === "match" ? 0 : 1);
    return [...rows].sort((a, b) => known(a) - known(b)).map((row) => ({ row, faces: shotsOf(row, byId) }));
  }, [showPeople, rows, tracks]);

  // ─── Saving the video with its faces ───
  /** Waiting for it to be processed, for the last answers, or being recorded (0 to 1). */
  const [saving, setSaving] = useState<{ stage: "process" | "names" | "record"; share: number; left?: number } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const saveRef = useRef<AbortController | null>(null);
  const stopSaving = useCallback(() => {
    saveRef.current?.abort();
    saveRef.current = null;
    setSaving(null);
  }, []);
  // Another video, or the page left: what was being saved is no longer wanted.
  useEffect(() => {
    setSaved(null);
    return stopSaving;
  }, [video, stopSaving]);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;

  const saveVideo = async () => {
    if (!video || saveRef.current) return;
    const stop = new AbortController();
    saveRef.current = stop;
    const pause = () => new Promise((r) => setTimeout(r, 200));
    setSaved(null);
    setError(null);
    try {
      // A video not processed yet is, first: its faces are what is saved.
      if (preparedRef.current?.url !== video.url) {
        setSaving({ stage: "process", share: 0 });
        videoRef.current?.pause();
        setPreprocess(true);
        setSkipped(null);
        skippedRef.current = null;
        while (preparedRef.current?.url !== video.url) {
          await pause();
          if (stop.signal.aborted) return;
          if (skippedRef.current === video.url) return;
        }
      }
      // Every face's answer: it plays with names still to come, but is not saved without them.
      const total = queueRef.current.length + inFlightRef.current;
      for (let left = total; left > 0; left = queueRef.current.length + inFlightRef.current) {
        setSaving({ stage: "names", share: 1 - left / Math.max(total, left), left });
        await pause();
        if (stop.signal.aborted) return;
      }
      setSaving({ stage: "record", share: 0 });
      let drawn = new Map<string, Drawn>();
      const facesAt = (now: number) => {
        // The recording's own time moves the boxes, not how fast this computer records.
        const at = now * 1000;
        const next = new Map<string, Drawn>();
        const faces = tracksRef.current
          .filter((tr) => isDrawn(tr) && onVideoAt(tr, now, looksRef.current, playingHoldS(lookMsRef.current, 1)))
          .map((tr) => {
            const box = glide(tr, now, at, drawn.get(tr.id));
            next.set(tr.id, { box, now, clock: at });
            return overlayFace(tr, box, labelsRef.current);
          });
        drawn = next;
        return faces;
      };
      let shown = -1;
      const blob = await saveProcessedVideo(video.url, facesAt, (share) => {
        const p = Math.floor(share * 100);
        if (p !== shown && !stop.signal.aborted) setSaving({ stage: "record", share });
        shown = p;
      }, stop.signal);
      if (!blob || stop.signal.aborted) return;
      const name = savedName(video.name, blob.type);
      download(blob, name);
      setSaved(name);
    } catch (e) {
      if (stop.signal.aborted) return;
      console.warn("[VideoCheck] not saved:", e);
      setError(t("verifyVideo.cannotSave"));
    } finally {
      if (saveRef.current === stop) {
        saveRef.current = null;
        setSaving(null);
      }
    }
  };

  const [rate, setRate] = useState(1);
  const changeRate = (r: number) => {
    setRate(r);
    if (videoRef.current) videoRef.current.playbackRate = r;
  };
  const fullscreen = () => {
    const el = playerRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void el.requestFullscreen?.();
  };

  /** A result chosen: its appearances listed, the video at its first. */
  const choose = useCallback((row: FaceRow) => {
    setChosenKey(row.key);
    showRow(row);
  }, [showRow]);

  /** A detection chosen: the video paused at the start of that appearance. */
  const showAt = useCallback((t: number) => {
    const el = videoRef.current;
    if (!el || preparingRef.current) return;
    el.pause();
    el.currentTime = t;
    setCurrentTime(t);
  }, []);

  const changePreprocess = (on: boolean) => {
    setPreprocess(on);
    // Switched on with a video open: that video is processed too.
    if (on) setSkipped(null);
  };
  const preprocessSwitch = (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground" title={t("verifyVideo.preprocessHint")}>
      <Switch checked={preprocess} onCheckedChange={changePreprocess} aria-label={t("verifyVideo.preprocess")} data-testid="verify-video-preprocess" />
      {t("verifyVideo.preprocess")}
    </label>
  );
  // One bar for the whole of it: finding the faces, then recognising them.
  const part = prep && prep.total > 0 ? prep.done / prep.total : 0;
  const percent = !prep ? 0 : Math.round(100 * (prep.stage === "scan" ? part * SCAN_SHARE : SCAN_SHARE + part * (1 - SCAN_SHARE)));

  const dropZone = (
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
      className={`flex aspect-video flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
      }`}
      data-testid="verify-video-drop"
    >
      <Upload className="w-8 h-8 text-muted-foreground" />
      <p className="text-sm text-foreground">{t("verifyVideo.dropHere")}</p>
      <p className="text-xs text-muted-foreground">{t("verifyVideo.formatHint")}</p>
    </div>
  );

  return (
    <div
      className="space-y-4"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={onDrop}
    >
      {/* Title, the file and its length, and Replace video. */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="space-y-1.5 min-w-0">
          <h2 className="text-xl font-display tracking-wide text-foreground flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded border-2 border-primary text-primary">
              <Play className="w-3.5 h-3.5" fill="currentColor" />
            </span>
            {t("verifyVideo.inspection")}
          </h2>
          {video ? (
            <div className="flex items-center gap-3 text-sm text-foreground/90 flex-wrap">
              <span className="flex items-center gap-1.5 min-w-0"><Video className="w-4 h-4 text-muted-foreground flex-shrink-0" /><span className="truncate font-medium">{video.name}</span></span>
              <span className="h-4 w-px bg-border" />
              <span className="flex items-center gap-1.5"><Clock className="w-4 h-4 text-muted-foreground" />{t("verifyVideo.duration")} {clock(duration)}</span>
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">{t("verifyVideo.subtitle")}</p>
          )}
        </div>
        {video && (
          <div className="flex items-center gap-4">
            {preprocessSwitch}
            <Button variant="outline" size="sm" onClick={() => void saveVideo()} disabled={!!saving} title={t("verifyVideo.saveHint")} className="gap-2" data-testid="verify-video-save">
              <Download className="w-4 h-4" /> {t("verifyVideo.save")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} className="gap-2" data-testid="verify-video-replace">
              <Repeat className="w-4 h-4" /> {t("verifyVideo.replace")}
            </Button>
          </div>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,video/*"
        className="hidden"
        data-testid="verify-video-file"
        onChange={(e) => { openFile(e.target.files); e.target.value = ""; }}
      />

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,36%)] gap-4">
        {/* Left: the player and its timeline */}
        <div className="space-y-4 min-w-0">
          {!video ? (
            <>
              {dropZone}
              <div className="space-y-1">
                {preprocessSwitch}
                <p className="text-xs text-muted-foreground">{t("verifyVideo.preprocessHint")}</p>
              </div>
            </>
          ) : (
            <div className="rounded-lg border border-border bg-card p-3 space-y-3">
              <div ref={playerRef} className={`relative aspect-video bg-black rounded overflow-hidden ${dragging ? "ring-2 ring-primary" : ""}`}>
                <video ref={videoRef} src={video.url} className={`h-full w-full origin-top-left select-none object-contain ${zoomShown > 1 ? "touch-none cursor-grab active:cursor-grabbing" : ""}`} playsInline onClick={onPlayerClick} onDoubleClick={onPlayerDoubleClick} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} data-testid="verify-video-player" />
                {/* The faces found, and who each is, over the picture. */}
                <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-none" data-testid="verify-video-overlay" aria-hidden="true" />
                {!preparing && (
                  <div className="absolute right-2 top-2 flex items-center gap-1 rounded bg-black/65 p-1 text-white" data-testid="verify-video-zoom">
                    {following && (
                      <button type="button" onClick={stopFollowing} className={`${ZOOM_BUTTON} gap-1.5 px-2 text-xs`} title={t("verifyVideo.stopFollowing")}>
                        <Crosshair className="h-3.5 w-3.5 text-success" /> {t("verifyVideo.following")} <X className="h-3 w-3" />
                      </button>
                    )}
                    <button type="button" onClick={() => zoomBy(1 / 1.5)} disabled={zoomShown <= 1} className={`${ZOOM_BUTTON} w-7`} aria-label={t("verifyVideo.zoomOut")}><ZoomOut className="h-4 w-4" /></button>
                    <button type="button" onClick={resetZoom} disabled={zoomShown <= 1} className={`${ZOOM_BUTTON} min-w-11 px-1 text-xs tabular-nums`} aria-label={t("verifyVideo.zoomReset")} title={t("verifyVideo.zoomHint")}>{zoomShown.toFixed(1)}×</button>
                    <button type="button" onClick={() => zoomBy(1.5)} className={`${ZOOM_BUTTON} w-7`} aria-label={t("verifyVideo.zoomIn")} title={t("verifyVideo.zoomHint")}><ZoomIn className="h-4 w-4" /></button>
                  </div>
                )}
                {/* Processed out of sight: this covers the player, and its bar is all that moves. */}
                {preparing && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-neutral-950 px-8 text-white" data-testid="verify-video-preparing">
                    <div className="w-full max-w-lg space-y-3">
                      <div className="flex items-end justify-between gap-4">
                        <div className="min-w-0" role="status">
                          <p className="text-base font-medium">{t("verifyVideo.processing")}</p>
                          <p className="text-sm text-white/70">
                            {prep?.stage === "recognise" ? t("verifyVideo.recognisingLeft").replace("{n}", String(prep.total - prep.done)) : t("verifyVideo.scanning")}
                            {prep?.secondsLeft !== undefined && ` · ${t("verifyVideo.timeLeft").replace("{n}", String(Math.ceil(Math.min(RECOGNISE_WAIT_S, prep.secondsLeft) / 5) * 5))}`}
                          </p>
                        </div>
                        <span className="text-2xl font-medium tabular-nums" aria-hidden="true">{percent}%</span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-white/20" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("verifyVideo.processing")}>
                        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
                      </div>
                    </div>
                    <Button size="sm" variant="secondary" onClick={playNow} className="gap-2" data-testid="verify-video-play-now">
                      <Play className="w-4 h-4" /> {t("verifyVideo.playNow")}
                    </Button>
                  </div>
                )}
              </div>

              {saving && saving.stage !== "process" && (
                <div className="flex items-center gap-4 rounded border border-border bg-muted/40 px-3 py-2" data-testid="verify-video-saving">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-3 text-sm" role="status">
                      <span>{saving.stage === "names" ? t("verifyVideo.saveNames").replace("{n}", String(saving.left ?? 0)) : t("verifyVideo.savingNow")}</span>
                      <span className="tabular-nums">{Math.round(saving.share * 100)}%</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(saving.share * 100)} aria-label={t("verifyVideo.save")}>
                      <div className="h-full bg-primary transition-[width]" style={{ width: `${saving.share * 100}%` }} />
                    </div>
                  </div>
                  <Button variant="outline" size="sm" onClick={stopSaving}>{t("verifyVideo.cancel")}</Button>
                </div>
              )}
              {saved && !saving && (
                <p role="status" className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="h-4 w-4" /> {t("verifyVideo.saved").replace("{name}", saved)}</p>
              )}

              <VideoTimeline
                duration={duration}
                currentTime={currentTime}
                tracks={tracks}
                onSeek={seekTo}
                labels={{
                  slider: t("verifyVideo.timeline"),
                  faceAt: (at, n) => t("verifyVideo.facesAt").replace("{t}", at).replace("{n}", String(n)),
                }}
              />

              <fieldset disabled={preparing} className="flex min-w-0 items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <Button variant="outline" size="icon" onClick={() => seekTo(0)} className="h-9 w-9" aria-label={t("verifyVideo.toStart")}><SkipBack className="w-4 h-4" /></Button>
                  <Button variant="outline" size="sm" onClick={() => seek(-5)} className="h-9 px-3">-5s</Button>
                  <Button size="icon" onClick={togglePlay} className="h-9 w-11" aria-label={isPlaying ? "Pause" : "Play"}>
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => seek(5)} className="h-9 px-3">+5s</Button>
                  <Button variant="outline" size="icon" onClick={() => seekTo(Math.max(0, duration - 0.05))} className="h-9 w-9" aria-label={t("verifyVideo.toEnd")}><SkipForward className="w-4 h-4" /></Button>
                </div>
                <div className="flex items-center gap-3">
                  <select
                    value={rate}
                    onChange={(e) => changeRate(Number(e.target.value))}
                    aria-label={t("verifyVideo.speed")}
                    className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {[0.25, 0.5, 1, 1.5, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
                  </select>
                  <span className="text-sm text-foreground font-mono tabular-nums">{clock(currentTime)} / {clock(duration)}</span>
                  <Button variant="outline" size="icon" onClick={fullscreen} className="h-9 w-9" aria-label={t("verifyVideo.fullscreen")}><Maximize className="w-4 h-4" /></Button>
                </div>
              </fieldset>
            </div>
          )}

          {video && (
            <VideoTimelinePanel
              url={video.url}
              duration={duration}
              currentTime={currentTime}
              tracks={tracks}
              onSeek={seekTo}
              labels={{
                lane: t("verifyVideo.recognitions"),
                faceAt: (at, n) => t("verifyVideo.facesAt").replace("{t}", at).replace("{n}", String(n)),
              }}
            />
          )}

          {error && (
            <div role="alert" className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
              <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}
        </div>

        {/* Right: recognition results, and the selected one's detections */}
        <div className="space-y-4 min-w-0">
          <section className="rounded-lg border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h3 className="text-lg font-medium text-foreground">{t("verifyVideo.results")}</h3>
              <div className="flex items-center gap-3 text-sm">
                <span className="flex items-center gap-1.5 text-foreground"><CheckCircle2 className="w-4 h-4 text-success" /> {t("verifyVideo.matched")} {summary.matched}</span>
                <span className="h-4 w-px bg-border" />
                <span className="flex items-center gap-1.5 text-foreground"><UserRound className="w-4 h-4 text-muted-foreground" /> {t("verifyVideo.unknown")} {summary.none}</span>
                {summary.pending > 0 && <span className="text-primary flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {summary.pending}</span>}
                {rows.length > 0 && (
                  <Button variant="outline" size="sm" className="h-8 gap-2" onClick={() => setShowPeople(true)} data-testid="verify-show-people">
                    <Users className="h-4 w-4" /> {t("verifyVideo.showPeople")}
                  </Button>
                )}
                {rows.length > 0 && !preparing && !saving && <button onClick={clearAll} className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2">{t("verifyVideo.clear")}</button>}
              </div>
            </div>
            {rows.length === 0 ? (
              <div className="rounded border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
                {t("verifyVideo.noResultsYet")}
              </div>
            ) : (
              <ul className="space-y-2 max-h-[45vh] overflow-y-auto pr-1" data-testid="verify-results">
                {[...inView, ...others].map((row, i) => (
                  <ResultCard
                    key={row.key}
                    onNow={i < inView.length}
                    row={row}
                    occurrences={appearanceMap.get(row.key)?.length ?? 1}
                    selected={selected?.key === row.key}
                    t={t}
                    onChoose={choose}
                  />
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-border bg-card overflow-hidden">
            <h3 className="px-4 py-3 text-lg font-medium text-foreground border-b border-border">{t("verifyVideo.detections")}</h3>
            {detections.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">{t("verifyVideo.noDetections")}</p>
            ) : (
              <ol className="max-h-[40vh] overflow-y-auto" data-testid="verify-detections">
                {detections.map((d, i) => (
                  <li key={`${d.start}-${i}`}>
                    <button
                      type="button"
                      onClick={() => showAt(d.start)}
                      aria-current={i === detectionNow ? "true" : undefined}
                      className={`flex w-full items-center gap-4 border-b border-border/60 px-4 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                        i === detectionNow ? "bg-primary/10 ring-1 ring-inset ring-primary text-foreground" : "text-foreground/90 hover:bg-accent/30"
                      }`}
                      data-testid="verify-detection"
                    >
                      <span className="w-6 text-right text-muted-foreground tabular-nums">{i + 1}</span>
                      <Play className="w-4 h-4 text-muted-foreground" />
                      <span className="font-mono tabular-nums">{clock(d.start)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>

      <PeopleGallery open={showPeople} onOpenChange={setShowPeople} people={people} t={t} onShowAt={(row, at) => { setChosenKey(row.key); showAt(at); }} />

      {/* Status bar */}
      {video && (
        <div className="flex items-center gap-4 flex-wrap rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground" data-testid="verify-video-status">
          {isPrepared ? (
            <span className="flex items-center gap-2 font-medium text-success" title={t("verifyVideo.readyHint")} data-testid="verify-video-ready">
              <CheckCircle2 className="w-4 h-4" /> {t("verifyVideo.ready")}
            </span>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAutoCapture(!autoCapture)}
              aria-pressed={autoCapture}
              className={`gap-2 ${autoCapture ? "border-primary text-primary bg-primary/10 hover:bg-primary/15 hover:text-primary" : ""}`}
            >
              {autoCapture ? <ScanFace className="w-4 h-4" /> : <ZapOff className="w-4 h-4" />}
              {t("verifyVideo.autoDetect")} {autoCapture ? t("verifyVideo.on") : t("verifyVideo.off")}
            </Button>
          )}
          <span className="h-5 w-px bg-border" />
          <Button variant="ghost" size="sm" onClick={() => void captureFrame()} disabled={capturing || preparing} className="gap-2">
            {capturing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
            {t("verifyVideo.captureFrame")}
          </Button>
          <span className="h-5 w-px bg-border" />
          <span className="flex items-center gap-2"><Film className="w-4 h-4 text-muted-foreground" />{t("verifyVideo.frames")} <span className="font-medium tabular-nums">{stats.framesProcessed}</span></span>
          <span className="h-5 w-px bg-border" />
          <span className="flex items-center gap-2"><UserRound className="w-4 h-4 text-muted-foreground" />{t("verifyVideo.facesSeen")} <span className="font-medium tabular-nums">{facesSeen}</span></span>
          <span className="h-5 w-px bg-border" />
          <span className="flex items-center gap-2"><Users className="w-4 h-4 text-muted-foreground" />{t("verifyVideo.distinctFaces")} <span className="font-medium tabular-nums">{rows.length}</span></span>
          {autoCapture && isPlaying && !isPrepared && (
            <span className="ml-auto flex items-center gap-1.5 text-xs text-primary/80"><Zap className="w-3.5 h-3.5 animate-pulse" />{t("verifyVideo.findingWhilePlaying")}</span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One result: the face from the video and, for someone recognised, their
 * enrolled photo beside it, with who it is, how sure, how often they appear
 * and when first.
 */
function ResultCard({ row, onNow, occurrences, selected, t, onChoose }: {
  row: FaceRow;
  /** On the video at this moment. */
  onNow: boolean;
  occurrences: number;
  selected: boolean;
  t: (k: string) => string;
  onChoose: (row: FaceRow) => void;
}) {
  const o = row.outcome;
  const match = o?.status === "match" ? o.match : undefined;
  const { data: enrolled } = usePersonThumbnail(match?.personId ?? null);
  const conf = match ? Math.round(match.confidence * 100) : 0;
  const confClass = conf >= 70 ? "text-success" : conf >= 50 ? "text-primary" : "text-muted-foreground";

  let who: string;
  let detail: React.ReactNode = null;
  if (!o) {
    who = t("verifyVideo.verifying");
  } else if (match) {
    who = match.name;
    detail = (
      <span>
        <span className={`whitespace-nowrap ${confClass}`}>{conf}% {t("verifyVideo.confidence")}</span>
      </span>
    );
  } else if (o.status === "nomatch") {
    who = t("verifyVideo.noMatch");
  } else if (o.status === "noface") {
    who = t("verifyVideo.noFace");
  } else {
    who = t("verifyVideo.error");
  }

  const tone = match
    ? selected ? "border-success bg-success/10 ring-1 ring-success" : "border-success/40 bg-success/5"
    : selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border";

  return (
    <li>
      <button
        type="button"
        onClick={() => onChoose(row)}
        aria-label={`${who}, ${row.firstT.toFixed(1)}s`}
        aria-pressed={selected}
        className={`w-full flex items-center gap-3 rounded-lg border p-2.5 text-left transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tone}`}
      >
        <div className="flex flex-shrink-0 gap-1.5">
          <figure className="relative">
            <img src={row.thumbnail} alt="" className="w-16 h-16 rounded object-cover bg-black" />
            <figcaption className="absolute bottom-0 inset-x-0 rounded-b bg-black/60 text-center text-10 leading-4 text-white">{t("verifyVideo.inVideo")}</figcaption>
          </figure>
          {match && (
            <figure className="relative" data-testid="verify-result-enrolled">
              {enrolled ? (
                <img src={enrolled} alt="" className="w-16 h-16 rounded object-cover bg-muted" />
              ) : (
                <div className="w-16 h-16 rounded bg-muted flex items-center justify-center"><UserRound className="w-6 h-6 text-muted-foreground" /></div>
              )}
              <figcaption className="absolute bottom-0 inset-x-0 rounded-b bg-success/80 text-center text-10 leading-4 text-white">{t("verifyVideo.enrolled")}</figcaption>
            </figure>
          )}
        </div>
        <div className="flex-1 min-w-0">
          {match && <div className="text-xs text-muted-foreground" data-testid="verify-result-matched-with">{t("verifyVideo.matchedWith")}</div>}
          <div className={`flex items-center gap-1.5 text-base font-medium ${match ? "text-foreground" : o?.status === "error" ? "text-destructive" : "text-muted-foreground"}`}>
            {!o && <Loader2 className="w-4 h-4 animate-spin text-primary flex-shrink-0" />}
            {o?.status === "nomatch" && <UserX className="w-4 h-4 flex-shrink-0" />}
            {o?.status === "error" && <AlertCircle className="w-4 h-4 flex-shrink-0" />}
            <span className={match ? "break-words line-clamp-2" : "truncate"} title={who}>{who}</span>
          </div>
          {detail && <div className="text-sm mt-0.5">{detail}</div>}
        </div>
        <div className="flex-shrink-0 border-l border-border/70 pl-3 text-right text-xs text-muted-foreground space-y-1">
          {onNow && (
            <div className="flex items-center justify-end gap-1.5 font-medium text-foreground" data-testid="verify-result-now">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" /> {t("verifyVideo.onNow")}
            </div>
          )}
          <div>{(occurrences === 1 ? t("verifyVideo.occurrence") : t("verifyVideo.occurrences")).replace("{n}", String(occurrences))}</div>
          <div>{t("verifyVideo.firstSeen")} <span className="font-mono">{row.firstT.toFixed(1)}s</span></div>
        </div>
      </button>
    </li>
  );
}
