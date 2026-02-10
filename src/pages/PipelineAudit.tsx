import { useState } from "react";
import { Search, ChevronDown, Shield, Eye, ScanFace } from "lucide-react";
import type { PipelineAuditRecord } from "@/types/pipeline";

const mockAuditRecords: PipelineAuditRecord[] = [
  {
    eventId: "evt_a1b2c3", tenantId: "t1", cameraId: "cam_entrance_a", timestamp: "2025-02-10 14:32:07.234",
    probeQuality: { score: 87, yaw: 5.2, pitch: -3.1, roll: 1.8, blur: 0.08, illumination: 0.72, occlusion: 0.02, interocularDistance: 68, cropMargin: 0.22, passed: true, rejectReasons: [] },
    matchMode: "1:N", candidates: [
      { personId: "p1", personName: "Dr. Sarah Chen", gallery: "VIP", similarity: 0.943, calibratedScore: 98.7, rank: 1 },
      { personId: "p6", personName: "Director Li Wei", gallery: "VIP", similarity: 0.412, calibratedScore: 32.1, rank: 2 },
    ],
    decision: "match", thresholdUsed: 0.55, riskPreset: "balanced", modelVersion: "3.2.1", pipelineVersion: "1.4.0", detectionModel: "SCRFD v2.1", processingTimeMs: 42,
  },
  {
    eventId: "evt_d4e5f6", tenantId: "t1", cameraId: "cam_lobby_b", timestamp: "2025-02-10 14:31:45.891",
    probeQuality: { score: 34, yaw: 42.1, pitch: 18.3, roll: 5.2, blur: 0.35, illumination: 0.41, occlusion: 0.18, interocularDistance: 28, cropMargin: 0.08, passed: false, rejectReasons: ["pose_yaw", "blur", "resolution"] },
    matchMode: "1:N", candidates: [],
    decision: "rejected_quality", thresholdUsed: 0.55, riskPreset: "balanced", modelVersion: "3.2.1", pipelineVersion: "1.4.0", detectionModel: "SCRFD v2.1", processingTimeMs: 8,
  },
  {
    eventId: "evt_g7h8i9", tenantId: "t1", cameraId: "cam_parking_c", timestamp: "2025-02-10 14:30:22.567",
    probeQuality: { score: 91, yaw: 2.1, pitch: -1.5, roll: 0.8, blur: 0.03, illumination: 0.85, occlusion: 0.0, interocularDistance: 82, cropMargin: 0.28, passed: true, rejectReasons: [] },
    matchMode: "1:1", candidates: [
      { personId: "p2", personName: "James Okoro", gallery: "Employees", similarity: 0.912, calibratedScore: 95.2, rank: 1 },
    ],
    decision: "match", thresholdUsed: 0.62, riskPreset: "balanced", modelVersion: "3.2.1", pipelineVersion: "1.4.0", detectionModel: "SCRFD v2.1", processingTimeMs: 38,
  },
  {
    eventId: "evt_j0k1l2", tenantId: "t1", cameraId: "cam_gate_d", timestamp: "2025-02-10 14:29:58.123",
    probeQuality: { score: 78, yaw: 8.4, pitch: 5.2, roll: 3.1, blur: 0.12, illumination: 0.68, occlusion: 0.08, interocularDistance: 55, cropMargin: 0.18, passed: true, rejectReasons: [] },
    matchMode: "1:N", candidates: [
      { personId: "p4", personName: "Marcus Webb", gallery: "Blacklist", similarity: 0.938, calibratedScore: 97.1, rank: 1 },
    ],
    decision: "match", thresholdUsed: 0.55, riskPreset: "balanced", modelVersion: "3.2.1", pipelineVersion: "1.4.0", detectionModel: "SCRFD v2.1", processingTimeMs: 45,
  },
  {
    eventId: "evt_m3n4o5", tenantId: "t1", cameraId: "cam_entrance_a", timestamp: "2025-02-10 14:28:33.456",
    probeQuality: { score: 62, yaw: 15.3, pitch: 8.7, roll: 2.4, blur: 0.18, illumination: 0.55, occlusion: 0.05, interocularDistance: 42, cropMargin: 0.14, passed: true, rejectReasons: [] },
    matchMode: "1:N", candidates: [
      { personId: "p99", personName: "Unknown", gallery: "-", similarity: 0.382, calibratedScore: 28.4, rank: 1 },
    ],
    decision: "unknown", thresholdUsed: 0.55, riskPreset: "balanced", modelVersion: "3.2.1", pipelineVersion: "1.4.0", detectionModel: "SCRFD v2.1", processingTimeMs: 51,
  },
];

const decisionStyles: Record<string, string> = {
  match: "bg-success/20 text-success",
  no_match: "bg-destructive/20 text-destructive",
  unknown: "bg-muted text-muted-foreground",
  rejected_quality: "bg-warning/20 text-warning",
};

const PipelineAudit = () => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modeFilter, setModeFilter] = useState<string>("all");

  const filtered = modeFilter === "all" ? mockAuditRecords : mockAuditRecords.filter(r => r.matchMode === modeFilter || r.decision === modeFilter);

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Pipeline Audit</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Cryptographically-auditable match & enrollment records</p>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-4 opacity-0 animate-fade-in">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <input placeholder="Search by event ID, person, camera…" className="w-full bg-card border border-border rounded pl-10 pr-4 py-2.5 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors" />
        </div>
        <div className="flex gap-2">
          {[
            { label: "All", value: "all" },
            { label: "1:1", value: "1:1" },
            { label: "1:N", value: "1:N" },
            { label: "Rejected", value: "rejected_quality" },
          ].map(f => (
            <button
              key={f.value}
              onClick={() => setModeFilter(f.value)}
              className={`px-3 py-1.5 text-xs rounded border transition-colors ${modeFilter === f.value ? "border-primary/50 text-foreground bg-primary/10" : "border-border text-muted-foreground hover:text-foreground"}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Records */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "100ms" }}>
        <div className="grid grid-cols-[160px_120px_80px_80px_60px_80px_60px_40px] gap-3 px-6 py-3 text-[10px] text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Timestamp</span><span>Camera</span><span>Mode</span><span>Decision</span><span>Quality</span><span>Score</span><span>Time</span><span />
        </div>
        {filtered.map(r => (
          <div key={r.eventId}>
            <div
              onClick={() => setExpandedId(expandedId === r.eventId ? null : r.eventId)}
              className="grid grid-cols-[160px_120px_80px_80px_60px_80px_60px_40px] gap-3 px-6 py-4 border-b border-border/30 hover:bg-accent/20 transition-colors cursor-pointer"
            >
              <span className="text-xs text-muted-foreground font-mono">{r.timestamp.split(" ")[1]}</span>
              <span className="text-xs text-foreground">{r.cameraId.replace("cam_", "").replace("_", " ")}</span>
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                {r.matchMode === "1:1" ? <Shield className="w-3 h-3" strokeWidth={1.5} /> : <ScanFace className="w-3 h-3" strokeWidth={1.5} />}
                {r.matchMode}
              </span>
              <span className={`text-[10px] px-2 py-0.5 rounded self-center w-fit ${decisionStyles[r.decision]}`}>
                {r.decision.replace("_", " ")}
              </span>
              <span className={`text-xs ${r.probeQuality.passed ? "text-success" : "text-warning"}`}>
                {r.probeQuality.score}
              </span>
              <span className="text-xs text-foreground">
                {r.candidates[0]?.calibratedScore ? `${r.candidates[0].calibratedScore}%` : "—"}
              </span>
              <span className="text-xs text-muted-foreground">{r.processingTimeMs}ms</span>
              <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform self-center ${expandedId === r.eventId ? "rotate-180" : ""}`} strokeWidth={1.5} />
            </div>

            {expandedId === r.eventId && (
              <div className="px-6 py-5 bg-accent/10 border-b border-border/30 animate-fade-in space-y-4">
                {/* Pipeline metadata */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                  <div><p className="text-muted-foreground">Event ID</p><p className="text-foreground font-mono">{r.eventId}</p></div>
                  <div><p className="text-muted-foreground">Model</p><p className="text-foreground font-mono">v{r.modelVersion}</p></div>
                  <div><p className="text-muted-foreground">Pipeline</p><p className="text-foreground font-mono">v{r.pipelineVersion}</p></div>
                  <div><p className="text-muted-foreground">Detection</p><p className="text-foreground font-mono">{r.detectionModel}</p></div>
                  <div><p className="text-muted-foreground">Risk Preset</p><p className="text-foreground">{r.riskPreset}</p></div>
                  <div><p className="text-muted-foreground">Threshold</p><p className="text-foreground font-mono">{r.thresholdUsed}</p></div>
                  <div><p className="text-muted-foreground">Processing</p><p className="text-foreground">{r.processingTimeMs}ms</p></div>
                  <div><p className="text-muted-foreground">Tenant</p><p className="text-foreground font-mono">{r.tenantId}</p></div>
                </div>

                {/* Quality details */}
                <div>
                  <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-2">Probe Quality Assessment</p>
                  <div className="grid grid-cols-3 md:grid-cols-5 gap-2 text-xs">
                    <div className="p-2 bg-surface rounded">
                      <p className="text-muted-foreground">Score</p>
                      <p className={`font-mono ${r.probeQuality.passed ? "text-success" : "text-warning"}`}>{r.probeQuality.score}/100</p>
                    </div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">Yaw</p><p className="text-foreground font-mono">{r.probeQuality.yaw}°</p></div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">Pitch</p><p className="text-foreground font-mono">{r.probeQuality.pitch}°</p></div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">Blur</p><p className="text-foreground font-mono">{r.probeQuality.blur}</p></div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">Illum</p><p className="text-foreground font-mono">{r.probeQuality.illumination}</p></div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">Occlusion</p><p className="text-foreground font-mono">{r.probeQuality.occlusion}</p></div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">IOD</p><p className="text-foreground font-mono">{r.probeQuality.interocularDistance}px</p></div>
                    <div className="p-2 bg-surface rounded"><p className="text-muted-foreground">Margin</p><p className="text-foreground font-mono">{r.probeQuality.cropMargin}</p></div>
                  </div>
                  {r.probeQuality.rejectReasons.length > 0 && (
                    <div className="mt-2 flex gap-1.5">
                      {r.probeQuality.rejectReasons.map(reason => (
                        <span key={reason} className="text-[10px] px-2 py-0.5 rounded bg-warning/20 text-warning">{reason}</span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Candidates */}
                {r.candidates.length > 0 && r.decision !== "rejected_quality" && (
                  <div>
                    <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-2">Match Candidates (Top-K)</p>
                    <div className="space-y-1">
                      {r.candidates.map(c => (
                        <div key={c.personId} className="flex items-center justify-between p-2 bg-surface rounded text-xs">
                          <div className="flex items-center gap-3">
                            <span className="text-muted-foreground w-6">#{c.rank}</span>
                            <span className="text-foreground">{c.personName}</span>
                            <span className="text-[10px] text-muted-foreground">{c.gallery}</span>
                          </div>
                          <div className="flex items-center gap-4">
                            <span className="text-muted-foreground">sim: <span className="font-mono text-foreground">{c.similarity.toFixed(3)}</span></span>
                            <span className="text-muted-foreground">cal: <span className="font-mono text-foreground">{c.calibratedScore}%</span></span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default PipelineAudit;
