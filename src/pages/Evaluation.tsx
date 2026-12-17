import { useState } from "react";
import { Upload, Play, Download, FileText, Check, Clock, AlertCircle } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Area, AreaChart } from "recharts";
import type { EvaluationRun } from "@/types/pipeline";
import { scaledPx } from "@/lib/typography";

// Mock ROC data
const rocData = Array.from({ length: 50 }, (_, i) => {
  const far = Math.pow(10, -4 + (i / 50) * 4);
  const tar = 1 - 0.15 * Math.exp(-far * 100);
  return { far: far.toFixed(5), tar: (tar * 100).toFixed(2), tarNum: tar * 100 };
});

const detData = Array.from({ length: 50 }, (_, i) => {
  const fpr = (i / 50) * 0.1;
  const fnr = 0.08 * Math.exp(-fpr * 30) + 0.005;
  return { fpr: (fpr * 100).toFixed(3), fnr: (fnr * 100).toFixed(3), fnrNum: fnr * 100 };
});

const cmcData = Array.from({ length: 20 }, (_, i) => ({
  rank: i + 1,
  rate: Math.min(100, 92 + (8 * (1 - Math.exp(-i * 0.5)))),
}));

const mockRuns: EvaluationRun[] = [
  {
    id: "eval_1", name: "LFW Benchmark v3.2.1", status: "completed", createdAt: "2025-02-08 10:00",
    completedAt: "2025-02-08 10:45",
    config: { datasetName: "LFW", totalPairs: 6000, totalProbes: 3000, gallerySize: 5749, modelVersion: "3.2.1", preprocessingConfig: "cfg_a7b3c9", detectionModel: "SCRFD v2.1", alignmentVersion: "affine_v3", inferenceDevice: "GPU (A100)", tenantId: "t1", operatorId: "u1" },
    results: {
      verification: { eer: 0.0017, farAtFrr001: 0.00012, farAtFrr01: 0.0008, frrAtFar0001: 0.032, frrAtFar001: 0.015, auc: 0.9991, rocPoints: [], detPoints: [] },
      identification: { rank1: 99.12, rank5: 99.78, rank10: 99.91, fnirAtFpir0001: 0.042, fnirAtFpir001: 0.018, cmc: [] },
    },
  },
  {
    id: "eval_2", name: "Internal Dataset Q1", status: "running", createdAt: "2025-02-10 09:30",
    config: { datasetName: "Internal-Q1-2025", totalPairs: 15000, totalProbes: 8000, gallerySize: 12400, modelVersion: "3.2.1", preprocessingConfig: "cfg_a7b3c9", detectionModel: "SCRFD v2.1", alignmentVersion: "affine_v3", inferenceDevice: "GPU (A100)", tenantId: "t1", operatorId: "u1" },
  },
  {
    id: "eval_3", name: "CFP-FP Benchmark v3.1.0", status: "completed", createdAt: "2025-01-20 14:00",
    completedAt: "2025-01-20 14:32",
    config: { datasetName: "CFP-FP", totalPairs: 7000, totalProbes: 3500, gallerySize: 500, modelVersion: "3.1.0", preprocessingConfig: "cfg_f4e5d6", detectionModel: "SCRFD v2.0", alignmentVersion: "affine_v2", inferenceDevice: "GPU (V100)", tenantId: "t1", operatorId: "u1" },
    results: {
      verification: { eer: 0.0186, farAtFrr001: 0.0032, farAtFrr01: 0.012, frrAtFar0001: 0.089, frrAtFar001: 0.045, auc: 0.9968, rocPoints: [], detPoints: [] },
      identification: { rank1: 97.68, rank5: 99.14, rank10: 99.45, fnirAtFpir0001: 0.082, fnirAtFpir001: 0.038, cmc: [] },
    },
  },
];

const statusIcons: Record<string, React.ElementType> = { completed: Check, running: Clock, pending: Clock, failed: AlertCircle };
const statusStyles: Record<string, string> = { completed: "text-success", running: "text-primary", pending: "text-muted-foreground", failed: "text-destructive" };

const Evaluation = () => {
  const [selectedRun, setSelectedRun] = useState<EvaluationRun | null>(mockRuns[0]);

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Evaluation</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">NIST-style benchmark evaluation · Reproducible runs</p>
        </div>
        <div className="flex gap-3">
          <button className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
            <Upload className="w-4 h-4" strokeWidth={1.5} />Upload Dataset
          </button>
          <button className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
            <Play className="w-4 h-4" strokeWidth={1.5} />New Evaluation
          </button>
        </div>
      </div>

      {/* Runs list */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in">
        <div className="grid grid-cols-[1fr_120px_100px_100px_100px_80px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Run</span><span>Dataset</span><span>Model</span><span>Pairs</span><span>Device</span><span>Status</span>
        </div>
        {mockRuns.map(run => {
          const Icon = statusIcons[run.status];
          return (
            <div
              key={run.id}
              onClick={() => setSelectedRun(run)}
              className={`grid grid-cols-[1fr_120px_100px_100px_100px_80px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/20 transition-colors cursor-pointer ${selectedRun?.id === run.id ? "bg-accent/20" : ""}`}
            >
              <div>
                <p className="text-sm text-foreground">{run.name}</p>
                <p className="text-10 text-muted-foreground">{run.createdAt}</p>
              </div>
              <span className="text-xs text-muted-foreground self-center">{run.config.datasetName}</span>
              <span className="text-xs text-muted-foreground self-center font-mono">v{run.config.modelVersion}</span>
              <span className="text-xs text-muted-foreground self-center">{run.config.totalPairs.toLocaleString()}</span>
              <span className="text-xs text-muted-foreground self-center">{run.config.inferenceDevice}</span>
              <span className={`flex items-center gap-1 text-xs self-center ${statusStyles[run.status]}`}>
                <Icon className="w-3 h-3" strokeWidth={1.5} />{run.status}
              </span>
            </div>
          );
        })}
      </div>

      {/* Results */}
      {selectedRun?.results && (
        <div className="space-y-8">
          {/* Run config */}
          <div className="glass-card rounded p-6 opacity-0 animate-fade-in">
            <p className="text-xs text-muted-foreground tracking-widest uppercase mb-4">Run Configuration (Reproducibility Record)</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
              {Object.entries(selectedRun.config).map(([k, v]) => (
                <div key={k}>
                  <p className="text-muted-foreground">{k.replace(/([A-Z])/g, ' $1').trim()}</p>
                  <p className="text-foreground font-mono mt-0.5">{String(v)}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Verification Metrics */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="glass-card rounded p-6 opacity-0 animate-fade-in" style={{ animationDelay: "100ms" }}>
              <p className="text-xs text-muted-foreground tracking-widest uppercase mb-4">1:1 Verification Metrics</p>
              <div className="grid grid-cols-3 gap-4 mb-6">
                {[
                  { label: "EER", value: `${(selectedRun.results.verification.eer * 100).toFixed(2)}%` },
                  { label: "AUC", value: selectedRun.results.verification.auc.toFixed(4) },
                  { label: "FAR@FRR=0.1%", value: `${(selectedRun.results.verification.farAtFrr001 * 100).toFixed(3)}%` },
                  { label: "FAR@FRR=1%", value: `${(selectedRun.results.verification.farAtFrr01 * 100).toFixed(3)}%` },
                  { label: "FRR@FAR=0.01%", value: `${(selectedRun.results.verification.frrAtFar0001 * 100).toFixed(2)}%` },
                  { label: "FRR@FAR=0.1%", value: `${(selectedRun.results.verification.frrAtFar001 * 100).toFixed(2)}%` },
                ].map(m => (
                  <div key={m.label} className="p-3 bg-surface rounded">
                    <p className="text-10 text-muted-foreground">{m.label}</p>
                    <p className="text-lg font-display text-foreground mt-1">{m.value}</p>
                  </div>
                ))}
              </div>
              {/* ROC Chart */}
              <p className="text-xs text-muted-foreground tracking-widest uppercase mb-3">ROC Curve</p>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={rocData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="far" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) }} />
                    <YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) }} domain={[90, 100]} />
                    <Tooltip contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 4, fontSize: scaledPx(11), color: "hsl(var(--popover-foreground))" }} />
                    <Area type="monotone" dataKey="tarNum" stroke="hsl(var(--brand))" fill="hsl(var(--brand) / 0.1)" strokeWidth={1.5} name="TAR %" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="glass-card rounded p-6 opacity-0 animate-fade-in" style={{ animationDelay: "200ms" }}>
              <p className="text-xs text-muted-foreground tracking-widest uppercase mb-4">1:N Identification Metrics</p>
              <div className="grid grid-cols-3 gap-4 mb-6">
                {[
                  { label: "Rank-1", value: `${selectedRun.results.identification.rank1}%` },
                  { label: "Rank-5", value: `${selectedRun.results.identification.rank5}%` },
                  { label: "Rank-10", value: `${selectedRun.results.identification.rank10}%` },
                  { label: "FNIR@FPIR=0.01%", value: `${(selectedRun.results.identification.fnirAtFpir0001 * 100).toFixed(1)}%` },
                  { label: "FNIR@FPIR=0.1%", value: `${(selectedRun.results.identification.fnirAtFpir001 * 100).toFixed(1)}%` },
                ].map(m => (
                  <div key={m.label} className="p-3 bg-surface rounded">
                    <p className="text-10 text-muted-foreground">{m.label}</p>
                    <p className="text-lg font-display text-foreground mt-1">{m.value}</p>
                  </div>
                ))}
              </div>
              {/* CMC Chart */}
              <p className="text-xs text-muted-foreground tracking-widest uppercase mb-3">CMC Curve</p>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={cmcData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="rank" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) }} />
                    <YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) }} domain={[90, 100]} />
                    <Tooltip contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 4, fontSize: scaledPx(11), color: "hsl(var(--popover-foreground))" }} />
                    <Line type="monotone" dataKey="rate" stroke="hsl(var(--brand))" strokeWidth={1.5} dot={false} name="ID Rate %" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Export */}
          <div className="flex gap-3 opacity-0 animate-fade-in" style={{ animationDelay: "300ms" }}>
            <button className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
              <Download className="w-4 h-4" strokeWidth={1.5} />Export CSV
            </button>
            <button className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
              <FileText className="w-4 h-4" strokeWidth={1.5} />Generate PDF Report
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default Evaluation;
