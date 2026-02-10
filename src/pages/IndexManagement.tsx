import { useState } from "react";
import { Database, RefreshCw, Check, AlertTriangle, AlertCircle, Trash2 } from "lucide-react";
import type { IndexStatus } from "@/types/pipeline";

const mockIndex: IndexStatus = {
  totalIdentities: 12840,
  totalEmbeddings: 48920,
  indexVersion: "idx_v3.2.1_20250208",
  lastRebuilt: "2025-02-08 03:00 UTC",
  health: {
    missingEmbeddings: 3,
    duplicateTemplates: 12,
    staleTemplates: 28,
    orphanedEmbeddings: 5,
    status: "warning",
  },
};

const galleries = [
  { name: "Employees", identities: 8420, embeddings: 33680, status: "healthy" },
  { name: "VIP", identities: 156, embeddings: 780, status: "healthy" },
  { name: "Blacklist", identities: 342, embeddings: 1368, status: "healthy" },
  { name: "Visitors", identities: 3922, embeddings: 13092, status: "warning" },
];

const IndexManagement = () => {
  const [rebuilding, setRebuilding] = useState(false);

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Index Management</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Vector index status, health checks & maintenance</p>
      </div>

      {/* Overview */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {[
          { label: "Total Identities", value: mockIndex.totalIdentities.toLocaleString() },
          { label: "Total Embeddings", value: mockIndex.totalEmbeddings.toLocaleString() },
          { label: "Index Version", value: mockIndex.indexVersion },
          { label: "Last Rebuilt", value: mockIndex.lastRebuilt },
        ].map((s, i) => (
          <div key={s.label} className="stat-card opacity-0 animate-fade-in" style={{ animationDelay: `${i * 80}ms` }}>
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className="text-xl font-display text-foreground mt-2">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Health Checks */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-4">Health Checks</h2>
        <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "200ms" }}>
          {[
            { label: "Missing Embeddings", value: mockIndex.health.missingEmbeddings, desc: "Identities without computed embeddings", severity: mockIndex.health.missingEmbeddings > 0 ? "warning" : "ok" },
            { label: "Duplicate Templates", value: mockIndex.health.duplicateTemplates, desc: "Templates with near-identical embeddings", severity: mockIndex.health.duplicateTemplates > 5 ? "warning" : "ok" },
            { label: "Stale Templates", value: mockIndex.health.staleTemplates, desc: "Templates not updated since last model change", severity: mockIndex.health.staleTemplates > 10 ? "warning" : "ok" },
            { label: "Orphaned Embeddings", value: mockIndex.health.orphanedEmbeddings, desc: "Embeddings without linked identity", severity: mockIndex.health.orphanedEmbeddings > 0 ? "error" : "ok" },
          ].map((check) => (
            <div key={check.label} className="flex items-center justify-between px-6 py-4 border-b border-border/30 last:border-0">
              <div className="flex items-center gap-4">
                {check.severity === "ok" ? (
                  <Check className="w-4 h-4 text-success" strokeWidth={1.5} />
                ) : check.severity === "warning" ? (
                  <AlertTriangle className="w-4 h-4 text-warning" strokeWidth={1.5} />
                ) : (
                  <AlertCircle className="w-4 h-4 text-destructive" strokeWidth={1.5} />
                )}
                <div>
                  <p className="text-sm text-foreground">{check.label}</p>
                  <p className="text-xs text-muted-foreground">{check.desc}</p>
                </div>
              </div>
              <span className="text-lg font-display text-foreground">{check.value}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Galleries */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-4">Gallery Namespaces</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {galleries.map((g, i) => (
            <div key={g.name} className="glass-card rounded p-5 space-y-3 opacity-0 animate-fade-in" style={{ animationDelay: `${300 + i * 80}ms` }}>
              <div className="flex items-center justify-between">
                <Database className="w-5 h-5 text-muted-foreground" strokeWidth={1} />
                {g.status === "healthy" ? (
                  <Check className="w-4 h-4 text-success" strokeWidth={1.5} />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-warning" strokeWidth={1.5} />
                )}
              </div>
              <p className="text-sm text-foreground">{g.name}</p>
              <div className="text-xs text-muted-foreground space-y-0.5">
                <p>{g.identities.toLocaleString()} identities</p>
                <p>{g.embeddings.toLocaleString()} embeddings</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Actions */}
      <div className="flex gap-3 opacity-0 animate-fade-in" style={{ animationDelay: "500ms" }}>
        <button
          onClick={() => { setRebuilding(true); setTimeout(() => setRebuilding(false), 3000); }}
          disabled={rebuilding}
          className="flex items-center gap-2 px-6 py-2.5 bg-primary text-primary-foreground text-sm rounded hover:opacity-90 transition-opacity disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${rebuilding ? "animate-spin" : ""}`} strokeWidth={1.5} />
          {rebuilding ? "Rebuilding…" : "Rebuild Index"}
        </button>
        <button className="flex items-center gap-2 px-6 py-2.5 border border-border text-foreground text-sm rounded hover:bg-accent transition-colors">
          <Trash2 className="w-4 h-4" strokeWidth={1.5} />Clean Orphans
        </button>
      </div>
    </div>
  );
};

export default IndexManagement;
