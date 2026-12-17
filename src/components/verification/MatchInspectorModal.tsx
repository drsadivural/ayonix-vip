import { memo, useState, useMemo, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  User, UserX, Camera, Clock, X, Copy, CheckCircle, XCircle,
  ChevronLeft, ChevronRight, Shield,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import type { UnknownRecord } from "@/lib/faceProcessing";
import { useMatchesByPerson, useMatchDaysByPerson, useMatchesByPersonAndDate, type MatchEventRow } from "@/hooks/useMatchHistory";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { useCameras } from "@/hooks/useCameras";
import { useSettings } from "@/stores/settingsStore";
import { toast } from "sonner";

// ─── Types ───

interface AggregatedMatchRow {
  key: string;
  personId: string;
  personName: string;
  category: PersonCategory;
  cameraId: string;
  cameraName: string;
  matchCount: number;
  lastMatchedAt: number;
  bestSimilarity: number;
  lastSimilarity: number;
  enrolledThumbnail?: string;
  lastDetectedFaceThumbnail?: string;
  recentEvents: LiveDetection[];
}

export type DetailTarget =
  | { type: "aggregated-match"; row: AggregatedMatchRow }
  | { type: "unknown"; detection: LiveDetection; unknownRecord: UnknownRecord };

interface MatchInspectorModalProps {
  target: DetailTarget | null;
  onClose: () => void;
  eventsPerSec: number;
}

// ─── Helpers ───

const fmtTime = (ts: string | number) =>
  new Date(typeof ts === "string" ? ts : ts).toLocaleTimeString("en-US", {
    hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
  });

const fmtDate = (ts: string | number) =>
  new Date(typeof ts === "string" ? ts : ts).toLocaleDateString("en-US", {
    day: "2-digit", month: "short", year: "numeric",
  });

// ─── Glass Panel ───

function GlassPanel({ children, className = "", glow = false }: {
  children: React.ReactNode;
  className?: string;
  glow?: boolean;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: "easeOut" }}
      className={`rounded-2xl border backdrop-blur-[20px] ${className}`}
      style={{
        background: "hsl(var(--inspector-ink) / 0.03)",
        borderColor: glow ? "hsl(var(--brand) / 0.4)" : "hsl(var(--brand) / 0.2)",
        boxShadow: glow
          ? "var(--inspector-shadow-card), 0 0 40px hsl(var(--brand) / 0.08)"
          : "var(--inspector-shadow-card)",
      }}
    >
      {children}
    </motion.div>
  );
}

// ─── Confidence Ring ───

function ConfidenceRing({ score, imageSrc, size = 160 }: {
  score: number;
  imageSrc?: string;
  size?: number;
}) {
  const pct = Math.round(score * 100);
  const radius = (size - 12) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - score);

  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        className="absolute inset-0"
        style={{ transform: "rotate(-90deg)" }}
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="hsl(var(--inspector-ink) / 0.06)"
          strokeWidth="3"
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="url(#brandGradientRing)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: 1.2, ease: "easeOut" }}
          style={{ filter: "drop-shadow(0 0 6px hsl(var(--brand) / 0.5))" }}
        />
        <defs>
          <linearGradient id="brandGradientRing" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" style={{ stopColor: "hsl(var(--brand))" }} />
            <stop offset="100%" style={{ stopColor: "hsl(var(--brand-bright))" }} />
          </linearGradient>
        </defs>
      </svg>
      <div
        className="rounded-full overflow-hidden border-2 flex items-center justify-center"
        style={{
          width: size - 24,
          height: size - 24,
          borderColor: "hsl(var(--brand) / 0.3)",
          background: "var(--inspector-well)",
        }}
      >
        {imageSrc ? (
          <img src={imageSrc} alt="" className="w-full h-full object-cover" />
        ) : (
          <User className="w-12 h-12 text-foreground/20" strokeWidth={0.8} />
        )}
      </div>
      <motion.div
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ delay: 0.8, duration: 0.3 }}
        className="absolute -bottom-1 text-sm font-semibold tracking-wide"
        style={{ color: "hsl(var(--primary))" }}
      >
        {pct}%
      </motion.div>
    </div>
  );
}

// ─── Similarity Bar ───

function SimilarityBar({ score }: { score: number }) {
  const pct = Math.round(score * 100);
  return (
    <div className="space-y-3 w-full">
      <div className="flex items-center justify-center gap-2">
        <span className="text-xs uppercase tracking-[0.2em] text-foreground/50">Similarity:</span>
        <span className="text-lg font-semibold" style={{ color: "hsl(var(--primary))" }}>{pct}%</span>
      </div>
      <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: "hsl(var(--inspector-ink) / 0.1)" }}>
        <motion.div
          className="h-full rounded-full"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 1, ease: "easeOut" }}
          style={{
            background: "linear-gradient(90deg, hsl(var(--brand)), hsl(var(--brand-bright)))",
            boxShadow: "0 0 12px hsl(var(--brand) / 0.6)",
          }}
        />
      </div>
    </div>
  );
}

// ─── Live Clock ───

function LiveClock() {
  const [time, setTime] = useState(new Date());
  useEffect(() => {
    const iv = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);
  return (
    <span className="font-mono text-sm text-foreground/70">
      {time.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}
    </span>
  );
}

// ─── Main Modal ───

const MatchInspectorModal = memo(function MatchInspectorModal({
  target,
  onClose,
  eventsPerSec,
}: MatchInspectorModalProps) {
  if (!target) return null;

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-[1600px] w-[96vw] max-h-[92vh] p-0 gap-0 flex flex-col overflow-hidden border-0"
        style={{
          background: "hsl(var(--inspector-surface))",
          boxShadow: "var(--inspector-shadow-modal), 0 0 1px hsl(var(--brand) / 0.3)",
        }}
      >
        <DialogTitle className="sr-only">
          {target.type === "aggregated-match" ? "Ayonix Inspector" : "Event Inspector"}
        </DialogTitle>

        {target.type === "aggregated-match" ? (
          <MatchInspector row={target.row} onClose={onClose} eventsPerSec={eventsPerSec} />
        ) : (
          <UnknownInspector
            detection={target.detection}
            unknownRecord={target.unknownRecord}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
});

export default MatchInspectorModal;

// ─── Match Inspector (Full Redesign) ───

function MatchInspector({
  row,
  onClose,
  eventsPerSec,
}: {
  row: AggregatedMatchRow;
  onClose: () => void;
  eventsPerSec: number;
}) {
  const personId = row.personId;
  const { data: matchHistory = [] } = useMatchesByPerson(personId, 50);
  const { data: thumbnailUrl } = usePersonThumbnail(personId);

  const enrolledSrc = thumbnailUrl || row.enrolledThumbnail;
  const detectedSrc = row.lastDetectedFaceThumbnail;
  const { settings } = useSettings();
  const similarity = row.bestSimilarity;
  // The live matcher's own threshold (a confidence, for a calibrated engine).
  const isMatch = similarity >= settings.matchThreshold;

  const handleCopy = () => {
    const text = `Person: ${row.personName}\nCategory: ${row.category}\nConfidence: ${Math.round(similarity * 100)}%\nCamera: ${row.cameraName}\nID: ${row.personId}`;
    navigator.clipboard.writeText(text);
    toast.success("Details copied");
  };

  const handleConfirm = () => {
    toast.success(`Match confirmed: ${row.personName}`);
    onClose();
  };

  const handleReject = () => {
    toast.error(`Match rejected: ${row.personName}`);
    onClose();
  };

  // Recent events for timeline
  const recentForTimeline = row.recentEvents.slice(0, 10);

  return (
    <div className="flex flex-col h-full max-h-[92vh]">
      {/* ── Header ── */}
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0"
        style={{ borderColor: "hsl(var(--brand) / 0.15)" }}
      >
        <div className="flex items-center gap-4">
          <h2 className="text-26 font-display font-medium tracking-wide text-foreground">
            Ayonix Inspector
          </h2>
          <div className="flex items-center gap-1.5 px-3 py-1 rounded-full" style={{ background: "rgba(16,185,129,0.15)" }}>
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75" style={{ background: "#10B981" }} />
              <span className="relative inline-flex rounded-full h-2 w-2" style={{ background: "#10B981" }} />
            </span>
            <span className="text-11 font-semibold tracking-wider" style={{ color: "#10B981" }}>LIVE</span>
          </div>
        </div>
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2 text-sm text-foreground/50">
            <span className="relative flex h-2 w-2">
              <span className="relative inline-flex rounded-full h-2 w-2" style={{ background: "#10B981" }} />
            </span>
            <span>Camera: <span className="text-foreground/80">{row.cameraName}</span></span>
          </div>
          <LiveClock />
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg transition-colors hover:bg-foreground/5"
          >
            <X className="w-5 h-5 text-foreground/40" />
          </button>
        </div>
      </motion.div>

      {/* ── Main Content: 3 Columns ── */}
      <div className="flex-1 overflow-y-auto min-h-0 px-6 py-5">
        <div className="grid grid-cols-1 lg:grid-cols-[35%_40%_25%] gap-5 max-w-[1600px] mx-auto">

          {/* LEFT — Live Camera Feed Panel */}
          <GlassPanel className="p-4">
            <div className="flex items-center gap-2 mb-3">
              <span
                className="text-10 uppercase tracking-wider font-semibold px-2.5 py-1 rounded"
                style={{ background: "hsl(var(--brand) / 0.15)", color: "hsl(var(--primary))" }}
              >
                Live Camera
              </span>
              <span className="text-11 text-foreground/40 ml-auto">/ 45 FPS</span>
            </div>
            <div className="relative rounded-xl overflow-hidden border" style={{ borderColor: "hsl(var(--brand) / 0.2)" }}>
              {detectedSrc ? (
                <img src={detectedSrc} alt="Live feed" className="w-full aspect-[4/3] object-cover" />
              ) : (
                <div className="w-full aspect-[4/3] flex items-center justify-center" style={{ background: "var(--inspector-well)" }}>
                  <Camera className="w-12 h-12 text-foreground/20" />
                </div>
              )}
              {/* Detection overlay in the brand blue */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.5, duration: 0.5 }}
                className="absolute inset-[15%] border-2 rounded pointer-events-none"
                style={{
                  borderColor: "hsl(var(--brand) / 0.6)",
                  boxShadow: "0 0 20px hsl(var(--brand) / 0.15)",
                }}
              />
              {/* Bottom overlay info */}
              <div className="absolute bottom-0 left-0 right-0 px-3 py-2 flex items-center gap-3"
                style={{ background: "linear-gradient(transparent, rgba(0,0,0,0.8))" }}>
                <span className="text-xs text-white/60">
                  <span className="inline-block w-2 h-2 rounded-sm mr-1.5" style={{ background: "hsl(var(--brand))" }} />
                  ID: <span className="font-semibold text-white/90">#{row.personId.slice(0, 5).toUpperCase()}</span>
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 mt-3">
              <div className="flex items-center gap-1.5">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75" style={{ background: "#10B981" }} />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5" style={{ background: "#10B981" }} />
                </span>
                <span className="text-xs font-semibold text-foreground/80 uppercase tracking-wide">Live Camera</span>
              </div>
              <span className="text-11 text-foreground/40 ml-auto">45 FPS</span>
            </div>
          </GlassPanel>

          {/* CENTER — Match Comparison */}
          <GlassPanel className="p-5 flex flex-col items-center" glow={isMatch}>
            {/* Enrolled vs Detected */}
            <div className="flex gap-5 w-full justify-center mb-5">
              <div className="flex flex-col items-center gap-2 flex-1 max-w-[260px]">
                <span className="text-10 uppercase tracking-[0.2em] text-foreground/40 font-medium">Enrolled</span>
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.4 }}
                  className="w-full aspect-square rounded-xl overflow-hidden border"
                  style={{ borderColor: "hsl(var(--inspector-ink) / 0.08)" }}
                >
                  {enrolledSrc ? (
                    <img src={enrolledSrc} alt="Enrolled" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center" style={{ background: "var(--inspector-well)" }}>
                      <User className="w-16 h-16 text-foreground/20" strokeWidth={0.8} />
                    </div>
                  )}
                </motion.div>
              </div>
              <div className="flex flex-col items-center gap-2 flex-1 max-w-[260px]">
                <span className="text-10 uppercase tracking-[0.2em] text-foreground/40 font-medium">Detected</span>
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.4, delay: 0.1 }}
                  className="w-full aspect-square rounded-xl overflow-hidden border"
                  style={{ borderColor: "hsl(var(--inspector-ink) / 0.08)" }}
                >
                  {detectedSrc ? (
                    <img src={detectedSrc} alt="Detected" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center" style={{ background: "var(--inspector-well)" }}>
                      <Camera className="w-16 h-16 text-foreground/20" strokeWidth={0.8} />
                    </div>
                  )}
                </motion.div>
              </div>
            </div>

            {/* Similarity Bar */}
            <SimilarityBar score={similarity} />

            {/* Match Status */}
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.6, duration: 0.4 }}
              className="mt-4 mb-5"
            >
              <span
                className="text-22 font-display font-medium tracking-[1px]"
                style={{ color: isMatch ? "hsl(var(--primary))" : "#EF4444" }}
              >
                {isMatch ? "MATCH CONFIRMED" : "NO MATCH"}
              </span>
            </motion.div>

            {/* Action Buttons */}
            <div className="flex gap-3 w-full max-w-[400px]">
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={handleConfirm}
                className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold uppercase tracking-wider transition-all"
                style={{
                  background: "linear-gradient(135deg, hsl(var(--primary)), hsl(var(--brand-alt)))",
                  color: "hsl(var(--primary-foreground))",
                }}
              >
                <CheckCircle className="w-4 h-4" />
                Confirm Match
              </motion.button>
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={handleReject}
                className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold uppercase tracking-wider transition-all border"
                style={{
                  background: "rgba(239,68,68,0.15)",
                  borderColor: "rgba(239,68,68,0.3)",
                  color: "#EF4444",
                }}
              >
                <XCircle className="w-4 h-4" />
                Reject Match
              </motion.button>
            </div>
          </GlassPanel>

          {/* RIGHT — Person Profile */}
          <GlassPanel className="p-5 flex flex-col items-center">
            <motion.h3
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.2 }}
              className="text-22 font-display font-medium text-foreground tracking-wide mb-4 uppercase"
            >
              {row.personName}
            </motion.h3>

            <ConfidenceRing score={similarity} imageSrc={enrolledSrc} size={160} />

            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.9 }}
              className="mt-3 mb-5 flex items-center gap-2 px-3 py-1.5 rounded-full"
              style={{ background: "hsl(var(--brand) / 0.1)", border: "1px solid hsl(var(--brand) / 0.2)" }}
            >
              <Shield className="w-3.5 h-3.5" style={{ color: "hsl(var(--primary))" }} />
              <span className="text-11 font-semibold tracking-wider uppercase" style={{ color: "hsl(var(--primary))" }}>
                Verified Identity
              </span>
            </motion.div>

            {/* Info List */}
            <div className="w-full space-y-3 mt-2">
              <InfoRow label="Confidence" value={`${Math.round(similarity * 100)}%`} highlight />
              <InfoRow label="Camera" value={row.cameraName} />
              <InfoRow label="First Seen" value={row.recentEvents.length > 0 ? fmtDate(row.recentEvents[row.recentEvents.length - 1].timestamp) : "—"} />
              <InfoRow label="Last Seen" value={fmtTime(row.lastMatchedAt)} />
              <InfoRow label="Total Matches" value={String(row.matchCount)} />
              <InfoRow label="Category" value={row.category} />
            </div>
          </GlassPanel>
        </div>

        {/* ── Recent Matches Timeline ── */}
        {recentForTimeline.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5, duration: 0.4 }}
            className="mt-5 max-w-[1600px] mx-auto"
          >
            <div className="flex items-center justify-center gap-3 mb-4">
              <div className="h-px flex-1" style={{ background: "hsl(var(--brand) / 0.15)" }} />
              <span className="text-11 uppercase tracking-[0.25em] text-foreground/40 font-medium">
                Recent Matches
              </span>
              <div className="h-px flex-1" style={{ background: "hsl(var(--brand) / 0.15)" }} />
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-thin">
              {recentForTimeline.map((ev, i) => (
                <motion.div
                  key={ev.id + i}
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.6 + i * 0.05, duration: 0.3 }}
                  whileHover={{ scale: 1.02, borderColor: "hsl(var(--brand) / 0.5)" }}
                  className="flex-shrink-0 min-w-[220px] rounded-xl p-3 border transition-all cursor-pointer"
                  style={{
                    background: "hsl(var(--inspector-ink) / 0.03)",
                    borderColor: "hsl(var(--brand) / 0.2)",
                  }}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className="w-10 h-10 rounded-lg overflow-hidden flex-shrink-0 border"
                      style={{ borderColor: "hsl(var(--inspector-ink) / 0.08)" }}
                    >
                      {ev.detectedFaceThumbnail ? (
                        <img src={ev.detectedFaceThumbnail} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center" style={{ background: "var(--inspector-well)" }}>
                          <User className="w-5 h-5 text-foreground/20" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-foreground/90 font-mono">
                        {fmtTime(ev.timestamp)}
                      </div>
                      <div className="text-11 text-foreground/40 truncate">
                        {ev.cameraName} · {Math.round((ev.face.recognition?.confidence ?? 0) * 100)}%
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 mt-2 text-10" style={{ color: "hsl(var(--primary))" }}>
                    <Shield className="w-3 h-3" />
                    <span>Confidence: {Math.round((ev.face.recognition?.confidence ?? 0) * 100)}%</span>
                  </div>
                </motion.div>
              ))}
            </div>
          </motion.div>
        )}
      </div>

      {/* ── Bottom Action Bar ── */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.7, duration: 0.3 }}
        className="flex items-center justify-center gap-4 px-6 py-4 border-t flex-shrink-0"
        style={{ borderColor: "hsl(var(--brand) / 0.1)", background: "var(--inspector-well)" }}
      >
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          onClick={handleConfirm}
          className="w-[240px] flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold uppercase tracking-wider border"
          style={{
            background: "hsl(var(--brand) / 0.08)",
            borderColor: "hsl(var(--brand) / 0.3)",
            color: "hsl(var(--primary))",
          }}
        >
          <CheckCircle className="w-4 h-4" />
          Confirm Match
        </motion.button>
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          onClick={handleReject}
          className="w-[240px] flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold uppercase tracking-wider border"
          style={{
            background: "rgba(239,68,68,0.1)",
            borderColor: "rgba(239,68,68,0.25)",
            color: "#EF4444",
          }}
        >
          <XCircle className="w-4 h-4" />
          Reject Match
        </motion.button>
        <button
          onClick={handleCopy}
          className="ml-4 flex items-center gap-1.5 text-11 text-foreground/30 hover:text-foreground/60 transition-colors px-3 py-2 rounded-lg hover:bg-foreground/5"
        >
          <Copy className="w-3.5 h-3.5" />
          Copy
        </button>
      </motion.div>
    </div>
  );
}

// ─── Info Row ───

function InfoRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between py-2 border-b" style={{ borderColor: "hsl(var(--inspector-ink) / 0.04)" }}>
      <span className="text-13 text-foreground/40">{label}</span>
      <span className={`text-13 font-medium ${highlight ? "" : "text-foreground/80"}`}
        style={highlight ? { color: "hsl(var(--primary))" } : undefined}
      >
        {value}
      </span>
    </div>
  );
}

// ─── Unknown Inspector (kept minimal but styled to match) ───

function UnknownInspector({
  detection,
  unknownRecord,
  onClose,
}: {
  detection: LiveDetection;
  unknownRecord: UnknownRecord;
  onClose: () => void;
}) {
  const durationMs = unknownRecord.lastSeenAt - unknownRecord.firstSeenAt;
  const durationSec = Math.round(durationMs / 1000);
  const durationStr = durationSec < 60 ? `${durationSec}s` : `${Math.floor(durationSec / 60)}m ${durationSec % 60}s`;

  return (
    <div className="flex flex-col h-full max-h-[92vh]">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0"
        style={{ borderColor: "rgba(239,68,68,0.15)" }}
      >
        <div className="flex items-center gap-4">
          <h2 className="text-26 font-display font-medium tracking-wide text-foreground">
            Ayonix Inspector
          </h2>
          <span className="text-11 font-semibold tracking-wider px-3 py-1 rounded-full" style={{ background: "rgba(239,68,68,0.15)", color: "#EF4444" }}>
            NO MATCH
          </span>
        </div>
        <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-foreground/5">
          <X className="w-5 h-5 text-foreground/40" />
        </button>
      </motion.div>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 max-w-[1000px] mx-auto">
          {/* Images */}
          <GlassPanel className="p-5 flex flex-col items-center">
            <span className="text-10 uppercase tracking-[0.2em] text-foreground/40 mb-3">Detected Face</span>
            <div className="w-full max-w-[320px] aspect-square rounded-xl overflow-hidden border" style={{ borderColor: "hsl(var(--inspector-ink) / 0.08)" }}>
              {unknownRecord.lastDetectedFaceThumbnail ? (
                <img src={unknownRecord.lastDetectedFaceThumbnail} alt="Unknown" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center" style={{ background: "var(--inspector-well)" }}>
                  <UserX className="w-16 h-16 text-foreground/20" />
                </div>
              )}
            </div>
          </GlassPanel>

          {/* Details */}
          <GlassPanel className="p-5">
            <h3 className="text-22 font-display font-medium text-foreground mb-5 uppercase">
              Unknown Person
            </h3>
            <div className="space-y-3">
              <InfoRow label="Times Seen" value={`${unknownRecord.count}×`} highlight />
              <InfoRow label="Duration" value={unknownRecord.count > 1 ? durationStr : "—"} />
              <InfoRow label="First Seen" value={`${fmtDate(unknownRecord.firstSeenAt)} · ${fmtTime(unknownRecord.firstSeenAt)}`} />
              <InfoRow label="Last Seen" value={fmtTime(unknownRecord.lastSeenAt)} />
              <InfoRow label="Camera" value={unknownRecord.cameraName} />
            </div>
          </GlassPanel>
        </div>
      </div>

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="flex items-center justify-center px-6 py-4 border-t flex-shrink-0"
        style={{ borderColor: "hsl(var(--inspector-ink) / 0.05)", background: "var(--inspector-well)" }}
      >
        <button
          onClick={onClose}
          className="px-8 py-2.5 rounded-xl text-sm text-foreground/50 hover:text-foreground/80 transition-colors border"
          style={{ borderColor: "hsl(var(--inspector-ink) / 0.1)" }}
        >
          Close
        </button>
      </motion.div>
    </div>
  );
}
