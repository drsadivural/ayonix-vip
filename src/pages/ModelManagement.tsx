import { useState } from "react";
import { Box, RefreshCw, Check, AlertTriangle, ArrowRight, GitCompare } from "lucide-react";
import type { ModelInfo } from "@/types/pipeline";

const models: ModelInfo[] = [
  {
    id: "m1", name: "ArcFace-R100", version: "3.2.1", hash: "a7b3c9d2e1f0",
    architecture: "ResNet-100", embeddingDim: 512, trainingDataset: "MS1MV3 (5.8M)",
    status: "active", deployedAt: "2025-01-15",
    metrics: { lfw: 99.83, cfpFp: 98.14, ageDb: 98.02 },
  },
  {
    id: "m2", name: "ArcFace-R50", version: "3.1.0", hash: "f4e5d6c7b8a9",
    architecture: "ResNet-50", embeddingDim: 512, trainingDataset: "MS1MV2 (5.1M)",
    status: "staged", deployedAt: "2024-11-22",
    metrics: { lfw: 99.71, cfpFp: 97.68, ageDb: 97.45 },
  },
  {
    id: "m3", name: "CosFace-R34", version: "2.0.0", hash: "c1d2e3f4a5b6",
    architecture: "ResNet-34", embeddingDim: 256, trainingDataset: "CASIA-WebFace",
    status: "deprecated", deployedAt: "2024-06-10",
    metrics: { lfw: 99.28, cfpFp: 96.32, ageDb: 95.88 },
  },
];

const statusStyles: Record<string, string> = {
  active: "bg-success/20 text-success",
  staged: "bg-primary/20 text-primary",
  deprecated: "bg-muted text-muted-foreground",
};

const ModelManagement = () => {
  const [compareMode, setCompareMode] = useState(false);

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Model Management</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">Embedding model versions & deployment</p>
        </div>
        <button
          onClick={() => setCompareMode(!compareMode)}
          className={`flex items-center gap-2 px-4 py-2 text-sm rounded border transition-colors ${compareMode ? "border-primary text-primary" : "border-border text-foreground hover:bg-accent"}`}
        >
          <GitCompare className="w-4 h-4" strokeWidth={1.5} />A/B Compare
        </button>
      </div>

      {/* Models */}
      <div className="space-y-4">
        {models.map((m, i) => (
          <div key={m.id} className="glass-card rounded p-6 opacity-0 animate-fade-in" style={{ animationDelay: `${i * 80}ms` }}>
            <div className="flex items-start justify-between">
              <div className="flex items-start gap-4">
                <div className="w-10 h-10 rounded bg-surface-elevated flex items-center justify-center">
                  <Box className="w-5 h-5 text-muted-foreground" strokeWidth={1} />
                </div>
                <div>
                  <div className="flex items-center gap-3">
                    <p className="text-lg font-display text-foreground">{m.name}</p>
                    <span className="text-xs font-mono text-muted-foreground">v{m.version}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded uppercase tracking-widest ${statusStyles[m.status]}`}>{m.status}</span>
                  </div>
                  <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                    <span>{m.architecture}</span>
                    <span>{m.embeddingDim}d</span>
                    <span>{m.trainingDataset}</span>
                    <span className="font-mono">#{m.hash}</span>
                  </div>
                </div>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <p>Deployed {m.deployedAt}</p>
              </div>
            </div>

            {/* Benchmark metrics */}
            <div className="grid grid-cols-3 gap-4 mt-5">
              {[
                { label: "LFW Accuracy", value: m.metrics.lfw },
                { label: "CFP-FP Accuracy", value: m.metrics.cfpFp },
                { label: "AgeDB-30 Accuracy", value: m.metrics.ageDb },
              ].map(metric => (
                <div key={metric.label} className="p-3 bg-surface rounded">
                  <p className="text-xs text-muted-foreground">{metric.label}</p>
                  <p className="text-xl font-display text-foreground mt-1">{metric.value}%</p>
                </div>
              ))}
            </div>

            {/* Actions */}
            <div className="flex items-center gap-3 mt-5">
              {m.status === "staged" && (
                <button className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
                  <ArrowRight className="w-4 h-4" strokeWidth={1.5} />Promote to Active
                </button>
              )}
              {m.status === "active" && (
                <button className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
                  <RefreshCw className="w-4 h-4" strokeWidth={1.5} />Re-embed All Identities
                </button>
              )}
              {compareMode && (
                <button className="text-xs text-primary hover:opacity-80 transition-opacity">
                  Select for comparison
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default ModelManagement;
