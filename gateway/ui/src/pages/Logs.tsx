import { useEffect, useState, useRef } from "react";
import { FileText, Download, RefreshCw, Loader2 } from "lucide-react";
import { getLogs } from "@/lib/api";
import GlassCard from "@/components/GlassCard";

export default function Logs() {
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval>>();

  const load = async () => {
    try {
      const data = await getLogs(300);
      setLines(Array.isArray(data) ? data : []);
    } catch { /* endpoint not ready */ }
    setLoading(false);
  };

  useEffect(() => {
    load();
    if (autoRefresh) {
      intervalRef.current = setInterval(load, 3000);
    }
    return () => clearInterval(intervalRef.current);
  }, [autoRefresh]);

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [lines]);

  const handleExport = () => {
    const blob = new Blob([lines.join("\n")], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `gateway-logs-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
  };

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Logs</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">Real-time gateway service logs</p>
        </div>
        <div className="flex gap-3 items-center">
          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
            <input type="checkbox" checked={autoRefresh} onChange={e => setAutoRefresh(e.target.checked)}
              className="rounded border-border" />
            Auto-refresh
          </label>
          <button onClick={load} className="flex items-center gap-2 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors">
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} /> Refresh
          </button>
          <button onClick={handleExport} disabled={lines.length === 0}
            className="flex items-center gap-2 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
            <Download className="w-3.5 h-3.5" strokeWidth={1.5} /> Export
          </button>
        </div>
      </div>

      <GlassCard className="overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-20"><Loader2 className="w-6 h-6 text-muted-foreground animate-spin" /></div>
        ) : lines.length === 0 ? (
          <div className="p-12 text-center">
            <FileText className="w-12 h-12 text-muted-foreground/20 mx-auto mb-4" strokeWidth={1} />
            <p className="text-sm text-muted-foreground">No logs available. The gateway service may not be running.</p>
          </div>
        ) : (
          <div ref={containerRef} className="h-[60vh] overflow-y-auto p-4 font-mono text-xs text-muted-foreground leading-6">
            {lines.map((line, i) => (
              <div key={i} className={`${line.includes("ERROR") ? "text-destructive" : line.includes("WARNING") ? "text-warning" : ""}`}>
                {line}
              </div>
            ))}
          </div>
        )}
      </GlassCard>
    </div>
  );
}
