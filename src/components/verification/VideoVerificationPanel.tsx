/**
 * Verify from a video file: the Verification console's "Video file" view.
 * Play a video from this computer and recognise the faces in it against the
 * enrolled gallery.
 *
 * While it plays, every face in the frame is looked for twice a second — the
 * whole frame, then closer views of it (lib/tiledFaceDetection), so faces far
 * from the camera are found too — and a paused frame, or Capture Frame, is
 * looked at more closely still. Each face is followed from look to look
 * (lib/videoFaceTracks) and drawn on the video with what recognition said
 * about it. A face is sent to the server once — the same detect→embed→
 * identify pipeline as a camera, so a non-face is dropped and a stranger
 * reads as "no match" rather than a false high score — and again only when it
 * comes back bigger after an inconclusive answer. Only the face crops leave
 * the browser; the video itself is never uploaded.
 *
 * The console keeps this view mounted while the live cameras (or another page)
 * show, so the clip and its results are still there on coming back; `active`
 * is false meanwhile, and the video is paused so nobody's unseen clip keeps
 * playing or sending faces.
 */
import { useState, useRef, useCallback, useEffect, useMemo, type DragEvent } from "react";
import { AlertCircle, Loader2, Camera, Play, Pause, SkipForward, SkipBack, Upload, Video, Zap, ZapOff, UserCheck, UserX, ScanFace, FileVideo } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/contexts/I18nContext";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { useSettings } from "@/stores/settingsStore";
import { getOrCreateImageDetector, getOrCreateImageLandmarker, warmupRecognitionPipeline } from "@/lib/preloader";
import { affordableLevels, detectFacesTiled, landmarksBox, ZOOM_LEVELS, type FaceBox } from "@/lib/tiledFaceDetection";
import { identifyCrop, pictureOf, type CropFace, type VerifyOutcome } from "@/lib/videoVerify";
import { matchFloor, type Calibration } from "@/lib/calibration";
import { assignFaces, boxAt, cosine, FaceGroups, HOLD_S, lookGap, rowsFrom, shownAt, withSighting, worthRetrying, type Box, type FaceRow, type FaceTrack } from "@/lib/videoFaceTracks";
import { drawVideoFaces, type OverlayFace } from "@/lib/videoFaceOverlay";
import { computeContainMapping } from "@/lib/videoCoordMapper";
import { categoryOf } from "@/lib/matchAlerts";
import { CATEGORY_COLORS } from "@/types/verification";
import { VideoPeople } from "@/lib/videoPeople";
import VideoTimeline from "@/components/verification/VideoTimeline";
import { lookBelowFace, lookOfBody, personBoxes, snapshotOf, type NBox } from "@/lib/personAppearance";
import type { BodySighting } from "@/lib/personTracker";
import type { ObjectDetector } from "@mediapipe/tasks-vision";

const getDetector = () => getOrCreateImageDetector(0.3);

/**
 * How often faces are looked for while the video plays: twice a second, or
 * less often where a look takes long (no graphics acceleration), so looking
 * takes at most about a third of the page's time and the player stays smooth.
 */
const LOOK_EVERY_MS = 500;
const MAX_LOOK_GAP_MS = 2000;
const LOOK_SHARE = 3;

/** The wait between looks while playing, for looks that take `lookMs`. */
const lookWait = (lookMs: number) => Math.min(MAX_LOOK_GAP_MS, Math.max(LOOK_EVERY_MS, lookMs * LOOK_SHARE));
/** Video seconds from one look to the next while playing. */
const lookEveryS = (lookMs: number, rate: number) => ((lookWait(lookMs) + lookMs) / 1000) * Math.max(1, rate);
/**
 * How closely a frame is looked at (the tiles its long side is cut into). A
 * still frame (paused, sought, Capture Frame) at every level, for the
 * smallest faces; while it plays, the closest look this computer can make in
 * PLAYING_LOOK_MS (every level with graphics acceleration, fewer without).
 */
const STILL_LEVELS = ZOOM_LEVELS;
const PLAYING_CHOICES = [ZOOM_LEVELS, [2, 3, 4], [2, 3]];
const PLAYING_LOOK_MS = 150;
/** Faces being recognised at once; the rest wait their turn. */
const MAX_IN_FLIGHT = 3;

function isVideoFile(file: Pick<File, "type" | "name">): boolean {
  if (file.type) return file.type.startsWith("video/");
  return /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(file.name);
}

/**
 * The face with a margin of half its size: as a JPEG data URL for the server
 * to find and read it, as an object URL for the results list, and where the
 * face is in it (the server's face must be that one, not one in the margin).
 */
function facePicture(frame: HTMLCanvasElement, bb: Box): { dataUrl: string; url: string; face: CropFace } {
  const { x, y, w, h, face } = pictureOf(frame.width, frame.height, bb);
  const fc = document.createElement("canvas");
  fc.width = face.width;
  fc.height = face.height;
  fc.getContext("2d")!.drawImage(frame, x, y, w, h, 0, 0, fc.width, fc.height);
  const dataUrl = fc.toDataURL("image/jpeg", 0.92);
  const binary = atob(dataUrl.split(",")[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { dataUrl, url: URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" })), face };
}

interface OverlayLabels {
  pending: string;
  nomatch: string;
  error: string;
}

/** Whether the server read a real face in this track's box (someone recognised, or not enrolled). */
function isConfirmedFace(tr: FaceTrack): boolean {
  return tr.outcome?.status === "match" || tr.outcome?.status === "nomatch";
}

/** How a face is drawn on the video: its box now, and what recognition said. */
function overlayFace(tr: FaceTrack, now: number, labels: OverlayLabels): OverlayFace {
  const box = boxAt(tr, now);
  const o = tr.outcome;
  if (!o) return { box, tone: "pending", label: labels.pending };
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

  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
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
  /** The first look warms the detector up (shaders, compilation): not a measure of it. */
  const warmedRef = useRef(false);
  /** Each face's template (unit length) and which faces are one person. */
  const probesRef = useRef(new Map<string, { vec: Float32Array; cal: Calibration | null }>());
  const groupsRef = useRef(new FaceGroups());
  /** People followed through their faces being lost (see VideoPeople). */
  const peopleRef = useRef(new VideoPeople());
  /** The person detector: null before it is asked for, false while loading (or when it could not be). */
  const personDetectorRef = useRef<ObjectDetector | false | null>(null);
  /** Faces waiting to be recognised, and how many are being recognised now. */
  const queueRef = useRef<Array<{ id: string; tries: number; image: string; face: CropFace }>>([]);
  const inFlightRef = useRef(0);
  const matcherRef = useRef({ tenantId, matchThreshold });

  useEffect(() => { autoCaptureRef.current = autoCapture; }, [autoCapture]);
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { matcherRef.current = { tenantId, matchThreshold }; }, [tenantId, matchThreshold]);

  // Warm the recognition backend as soon as the page opens, so the first
  // match does not wait out a cold model load.
  useEffect(() => { warmupRecognitionPipeline(tenantId); }, [tenantId]);

  // Our object URLs go with the page.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
      tracksRef.current.forEach((tr) => URL.revokeObjectURL(tr.thumbnail));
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
    tracksRef.current.forEach((tr) => URL.revokeObjectURL(tr.thumbnail));
    queueRef.current = [];
    probesRef.current.clear();
    groupsRef.current.clear();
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
    if (bar !== null) {
      for (const [other, seen] of probesRef.current) {
        if (other !== id && cosine(vec, seen.vec) >= bar) groupsRef.current.join(other, id);
      }
    }
    probesRef.current.set(id, { vec, cal: probe.calibration });
  }, []);

  // ─── Recognition, a few faces at a time ───
  const pump = useCallback(() => {
    while (inFlightRef.current < MAX_IN_FLIGHT && queueRef.current.length > 0) {
      const job = queueRef.current.shift()!;
      inFlightRef.current += 1;
      const { tenantId: tid, matchThreshold: threshold } = matcherRef.current;
      void identifyCrop(job.image, tid, threshold, job.face)
        .then(({ probe, ...outcome }: VerifyOutcome) => {
          // A reply for a face since cleared, or sent again since, is stale.
          const current = tracksRef.current;
          const i = current.findIndex((tr) => tr.id === job.id && tr.tries === job.tries);
          if (i === -1) return;
          if (probe) sameAs(job.id, probe, threshold);
          const next = current.slice();
          next[i] = { ...current[i], outcome };
          commit(next);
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
  const absorb = useCallback((frame: HTMLCanvasElement, found: readonly FaceBox[], t: number, bodies: BodySighting[] | null = null) => {
    const before = tracksRef.current;
    const boxes: Box[] = found.map((f) => ({ x: f.x, y: f.y, width: f.width, height: f.height }));
    const assignment = assignFaces(before, boxes, t, lookGap(lookEveryS(lookMsRef.current, videoRef.current?.playbackRate ?? 1)));
    const next = before.slice();
    const sends: Array<{ id: string; tries: number; image: string; face: CropFace }> = [];
    const replaced: string[] = [];
    boxes.forEach((box, i) => {
      const ti = assignment[i];
      if (ti >= 0) {
        const tr = next[ti];
        let updated: FaceTrack = { ...tr, seenAt: withSighting(tr.seenAt, { t, box }), seen: tr.seen + 1 };
        if (worthRetrying(tr, box.width)) {
          const pic = facePicture(frame, box);
          replaced.push(tr.thumbnail);
          updated = { ...updated, thumbnail: pic.url, sentWidth: box.width, tries: tr.tries + 1, outcome: null };
          sends.push({ id: tr.id, tries: updated.tries, image: pic.dataUrl, face: pic.face });
        }
        next[ti] = updated;
      } else {
        const pic = facePicture(frame, box);
        const id = `vf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        next.push({ id, seenAt: [{ t, box }], seen: 1, thumbnail: pic.url, sentWidth: box.width, tries: 1, outcome: null });
        sends.push({ id, tries: 1, image: pic.dataUrl, face: pic.face });
      }
    });
    // A new face that is someone followed before (back on the body followed
    // all along, or where a face was lost a moment ago) is that person: one
    // line in the results, and their name meanwhile. It is recognised again
    // all the same, and that answer replaces the name.
    const W = frame.width || 1;
    const H = frame.height || 1;
    const snap = snapshotOf(frame, W, H);
    const asNBox = (b: Box): NBox => ({ x: b.x / W, y: b.y / H, w: b.width / W, h: b.height / H });
    const newIds = new Set(sends.filter((s) => s.tries === 1).map((s) => s.id));
    const faces = boxes.map((box, i) => {
      const trackId = assignment[i] >= 0 ? next[assignment[i]].id : next[before.length + boxes.slice(0, i).filter((_, k) => assignment[k] < 0).length].id;
      const nbox = asNBox(box);
      return { trackId, box: nbox, look: snap ? lookBelowFace(snap, nbox) : null, isNew: newIds.has(trackId) };
    });
    const earlier = peopleRef.current.look(t, bodies?.map((b) => ({ ...b, look: snap ? lookOfBody(snap, b.box) : null })) ?? null, faces);
    for (const [id, link] of earlier) {
      if (link.kind === "look") continue; // looks alone: a lead, not this person for sure
      groupsRef.current.join(link.trackId, id);
      const was = next.find((tr) => tr.id === link.trackId)?.outcome;
      const i = next.findIndex((tr) => tr.id === id);
      if (i >= 0 && was?.status === "match") next[i] = { ...next[i], outcome: was };
    }
    commit(next);
    replaced.forEach((url) => URL.revokeObjectURL(url));
    if (sends.length > 0) {
      queueRef.current.push(...sends);
      pump();
    }
  }, [commit, pump]);

  /**
   * Look for faces in the frame shown: `still` frames (paused, sought,
   * Capture Frame) more closely. Resolves to how many were found, or null
   * when it could not look (another look running, video not ready).
   */
  const look = useCallback(async (still: boolean): Promise<number | null> => {
    const el = videoRef.current;
    if (busyRef.current || !el || el.readyState < 2 || !el.videoWidth) return null;
    busyRef.current = true;
    try {
      const frame = document.createElement("canvas");
      frame.width = el.videoWidth;
      frame.height = el.videoHeight;
      frame.getContext("2d")!.drawImage(el, 0, 0);
      const t = el.currentTime;
      const detector = await getDetector();
      // The face check (a face mesh) turns down patterns and the backs of
      // heads that a close look takes for faces.
      const landmarker = await getOrCreateImageLandmarker().catch(() => null);
      const findFace = landmarker ? (crop: HTMLCanvasElement) => landmarksBox(landmarker.detect(crop).faceLandmarks[0]) : undefined;
      const levels = still ? STILL_LEVELS : [...affordableLevels(frame.width, frame.height, msPerViewRef.current, PLAYING_LOOK_MS, PLAYING_CHOICES)];
      const started = performance.now();
      const { faces, views } = detectFacesTiled(frame, detector, { findFace, levels });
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
      if (pd) {
        try {
          bodies = personBoxes(pd.detect(frame), frame.width, frame.height).map((box) => ({ box }));
        } catch {
          bodies = null;
        }
      }
      const ms = performance.now() - started;
      const smooth = (was: number, now: number) => (was ? was * 0.5 + now * 0.5 : now);
      if (warmedRef.current) {
        msPerViewRef.current = smooth(msPerViewRef.current, ms / Math.max(1, views));
        if (!still) lookMsRef.current = smooth(lookMsRef.current, ms);
      }
      warmedRef.current = true;
      setStats((s) => ({ ...s, framesProcessed: s.framesProcessed + 1 }));
      absorb(frame, faces, t, bodies);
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
      const found = await look(true);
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
    clearFaces();
  }, [clearFaces, t]);

  const onDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    openFile(e.dataTransfer.files);
  }, [openFile]);

  // ─── Playback wiring ───
  useEffect(() => {
    const el = videoRef.current;
    if (!video || !el) return;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onTime = () => {
      setCurrentTime(el.currentTime);
      setDuration(el.duration || 0);
    };
    // A still frame (paused, sought) is looked at closely, so pausing
    // anywhere shows every face in that frame and who each is.
    let retry = 0;
    const onStill = () => {
      window.clearTimeout(retry);
      if (!el.paused || !autoCaptureRef.current || !activeRef.current) return;
      if (busyRef.current) {
        retry = window.setTimeout(onStill, 120);
        return;
      }
      look(true).catch(lookFailed);
    };
    // A video just loaded has no picture to copy until it plays or seeks: a
    // step past the start gives the first frame, whose faces are then shown.
    const onLoaded = () => {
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

  // While it plays: a look twice a second, or as often as this computer
  // keeps up with (one at a time).
  useEffect(() => {
    if (!isPlaying || !autoCapture) return;
    let timer = 0;
    let stopped = false;
    const schedule = () => {
      const wait = lookWait(lookMsRef.current);
      timer = window.setTimeout(async () => {
        if (stopped) return;
        if (autoCaptureRef.current) await look(false).catch(lookFailed);
        if (!stopped) schedule();
      }, wait);
    };
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [isPlaying, autoCapture, look, lookFailed]);

  // ─── The faces, drawn on the video ───
  const labels = useMemo<OverlayLabels>(() => ({
    pending: t("verifyVideo.verifying"),
    nomatch: t("verifyVideo.overlayNoMatch"),
    error: t("verifyVideo.error"),
  }), [t]);

  useEffect(() => {
    if (!video || !active) return;
    let raf = 0;
    const draw = () => {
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
      // A face stays drawn until the next look could have seen it again.
      const hold = Math.max(HOLD_S, 1.2 * lookEveryS(lookMsRef.current, el.playbackRate));
      // Only faces the server confirmed are drawn: a box the browser's
      // detector put on shelves, a sign or the back of a head is not a face
      // until the server reads one in it, and never is if it reads none.
      const faces = tracksRef.current.filter((tr) => isConfirmedFace(tr) && shownAt(tr, now, hold)).map((tr) => overlayFace(tr, now, labels));
      if (faces.length > 0) drawVideoFaces(ctx, faces, computeContainMapping(el.videoWidth, el.videoHeight, cw, ch), cw, ch);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [video, active, labels]);

  const seek = useCallback((delta: number) => {
    if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime + delta);
  }, []);

  /** The timeline moved the video to `t`: shown at once, its faces looked at when it settles. */
  const seekTo = useCallback((t: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(t, el.duration || t));
    setCurrentTime(el.currentTime);
  }, []);

  /** Show a result where it first appeared: the video paused at that moment. */
  const showRow = useCallback((row: FaceRow) => {
    const el = videoRef.current;
    if (!el) return;
    el.pause();
    el.currentTime = row.firstT;
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play();
    else el.pause();
  }, []);

  // Faces seen: sightings of faces the server confirmed, not every box the
  // browser's detector proposed (shelves, signs, the backs of heads).
  const facesSeen = useMemo(() => tracks.reduce((n, tr) => n + (isConfirmedFace(tr) ? tr.seen : 0), 0), [tracks]);

  // Groups change only with a reply, which commits new tracks: one memo key.
  const rows = useMemo(() => rowsFrom(tracks, (id) => groupsRef.current.root(id)), [tracks]);

  const summary = useMemo(() => {
    let matched = 0, none = 0, pending = 0;
    for (const r of rows) {
      if (!r.outcome) pending++;
      else if (r.outcome.status === "match") matched++;
      else none++;
    }
    return { matched, none, pending, total: rows.length };
  }, [rows]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-display tracking-wide text-foreground flex items-center gap-2">
          <FileVideo className="w-5 h-5 text-primary" strokeWidth={1.5} />
          {t("verifyVideo.title")}
        </h2>
        <p className="text-muted-foreground text-sm mt-1 tracking-wide">{t("verifyVideo.subtitle")}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: upload + player */}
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
            data-testid="verify-video-drop"
          >
            {video ? <Video className="w-6 h-6 text-primary" /> : <Upload className="w-6 h-6 text-muted-foreground" />}
            <p className="text-sm text-foreground">
              {video ? <span className="font-medium">{video.name}</span> : t("verifyVideo.dropHere")}
            </p>
            <p className="text-xs text-muted-foreground">
              {video ? t("verifyVideo.replaceHint") : t("verifyVideo.formatHint")}
            </p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/*"
            className="hidden"
            data-testid="verify-video-file"
            onChange={(e) => { openFile(e.target.files); e.target.value = ""; }}
          />

          {video && (
            <div className="space-y-3">
              <div className="relative aspect-video bg-black rounded overflow-hidden">
                <video ref={videoRef} src={video.url} className="w-full h-full object-contain" playsInline />
                {/* The faces found, and who each is, over the picture. */}
                <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-none" data-testid="verify-video-overlay" aria-hidden="true" />
              </div>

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

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" onClick={() => seek(-10)} className="h-7 px-1.5" aria-label="Back 10 seconds"><SkipBack className="w-3 h-3" /></Button>
                  <Button variant="outline" size="sm" onClick={() => seek(-5)} className="h-7 px-1.5 text-xs">-5s</Button>
                  <Button variant="outline" size="sm" onClick={togglePlay} className="h-7 px-2 gap-1" aria-label={isPlaying ? "Pause" : "Play"}>
                    {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => seek(5)} className="h-7 px-1.5 text-xs">+5s</Button>
                  <Button variant="outline" size="sm" onClick={() => seek(10)} className="h-7 px-1.5" aria-label="Forward 10 seconds"><SkipForward className="w-3 h-3" /></Button>
                </div>
                <span className="text-xs text-muted-foreground font-mono">
                  {currentTime.toFixed(1)}s / {duration.toFixed(1)}s
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Button variant={autoCapture ? "default" : "outline"} size="sm" onClick={() => setAutoCapture(!autoCapture)} className="gap-1.5 text-xs h-8">
                  {autoCapture ? <Zap className="w-3 h-3" /> : <ZapOff className="w-3 h-3" />}
                  {t("verifyVideo.autoDetect")} {autoCapture ? t("verifyVideo.on") : t("verifyVideo.off")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void captureFrame()} disabled={capturing} className="gap-1.5 text-xs h-8 flex-1">
                  {capturing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                  {t("verifyVideo.captureFrame")}
                </Button>
              </div>

              {autoCapture && isPlaying && (
                <div className="flex items-center gap-2 text-xs text-primary/70 bg-primary/5 px-3 py-1.5 rounded border border-primary/10">
                  <Zap className="w-3 h-3 animate-pulse" />
                  {t("verifyVideo.findingWhilePlaying")}
                </div>
              )}

              <div className="flex items-center gap-4 text-xs text-muted-foreground/70 px-1">
                <span>{t("verifyVideo.frames")}: {stats.framesProcessed}</span>
                <span>{t("verifyVideo.facesSeen")}: {facesSeen}</span>
                <span>{t("verifyVideo.distinctFaces")}: {rows.length}</span>
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
              <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}
        </div>

        {/* Right: recognition results */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-foreground flex items-center gap-2">
              <ScanFace className="w-4 h-4 text-primary" strokeWidth={1.5} />
              {t("verifyVideo.results")}
            </h2>
            {rows.length > 0 && (
              <div className="flex items-center gap-3 text-xs">
                <span className="text-success flex items-center gap-1"><UserCheck className="w-3.5 h-3.5" /> {summary.matched}</span>
                <span className="text-muted-foreground flex items-center gap-1"><UserX className="w-3.5 h-3.5" /> {summary.none}</span>
                {summary.pending > 0 && <span className="text-primary flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {summary.pending}</span>}
                <button onClick={clearFaces} className="text-muted-foreground hover:text-foreground underline underline-offset-2">{t("verifyVideo.clear")}</button>
              </div>
            )}
          </div>

          {rows.length === 0 ? (
            <div className="rounded border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground">
              {t("verifyVideo.noResultsYet")}
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground/80">{t("verifyVideo.rowHint")}</p>
              <ul className="space-y-2 max-h-[70vh] overflow-y-auto pr-1" data-testid="verify-results">
                {rows.map((row) => (
                  <ResultRow key={row.key} row={row} t={t} onShow={showRow} />
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ResultRow({ row, t, onShow }: { row: FaceRow; t: (k: string) => string; onShow: (row: FaceRow) => void }) {
  const o = row.outcome;
  const conf = o?.match ? Math.round(o.match.confidence * 100) : 0;
  const confClass = conf >= 70 ? "text-success" : conf >= 50 ? "text-primary" : "text-muted-foreground";

  let label: React.ReactNode;
  let who: string;
  if (!o) {
    who = t("verifyVideo.verifying");
    label = <span className="flex items-center gap-1.5 text-xs text-primary"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {who}</span>;
  } else if (o.status === "match" && o.match) {
    who = o.match.name;
    label = (
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground truncate">
          <UserCheck className="w-4 h-4 text-success flex-shrink-0" /> <span className="truncate">{o.match.name}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          <span className={confClass}>{conf}% {t("verifyVideo.confidence")}</span>
          {o.match.cosine != null && <span className="ml-2 font-mono">cos {o.match.cosine.toFixed(3)}</span>}
        </div>
      </div>
    );
  } else if (o.status === "nomatch") {
    who = t("verifyVideo.noMatch");
    label = <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><UserX className="w-4 h-4" /> {who}</span>;
  } else if (o.status === "noface") {
    who = t("verifyVideo.noFace");
    label = <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><ScanFace className="w-4 h-4" /> {who}</span>;
  } else {
    who = t("verifyVideo.error");
    label = <span className="flex items-center gap-1.5 text-sm text-destructive"><AlertCircle className="w-4 h-4" /> {who}</span>;
  }

  return (
    <li>
      <button
        type="button"
        onClick={() => onShow(row)}
        aria-label={`${who}, ${row.firstT.toFixed(1)}s`}
        className="w-full flex items-center gap-3 rounded border border-border p-2 bg-card/40 text-left transition-colors hover:border-primary/40 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <img src={row.thumbnail} alt="" className="w-14 h-14 rounded object-cover flex-shrink-0 bg-black" />
        <div className="flex-1 min-w-0">{label}</div>
        <div className="text-right text-xs text-muted-foreground/70 flex-shrink-0">
          <div className="font-mono">{row.firstT.toFixed(1)}s</div>
          {row.seen > 1 && <div>×{row.seen}</div>}
        </div>
      </button>
    </li>
  );
}
