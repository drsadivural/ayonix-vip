import { useState } from "react";
import { Search, Filter, ChevronDown } from "lucide-react";

const events = [
  { id: 1, time: "2025-02-10 14:32:07", camera: "Entrance A", person: "Dr. Sarah Chen", confidence: 98.7, type: "match" },
  { id: 2, time: "2025-02-10 14:31:45", camera: "Lobby B", person: "Unknown", confidence: 0, type: "detect" },
  { id: 3, time: "2025-02-10 14:30:22", camera: "Parking C", person: "James Okoro", confidence: 95.2, type: "match" },
  { id: 4, time: "2025-02-10 14:29:58", camera: "Gate D", person: "Marcus Webb", confidence: 97.1, type: "blacklist" },
  { id: 5, time: "2025-02-10 14:28:33", camera: "Entrance A", person: "Unknown", confidence: 0, type: "detect" },
  { id: 6, time: "2025-02-10 14:27:10", camera: "Lobby B", person: "Elena Vasquez", confidence: 93.8, type: "match" },
  { id: 7, time: "2025-02-10 14:25:47", camera: "Hall E", person: "Unknown", confidence: 0, type: "detect" },
  { id: 8, time: "2025-02-10 14:24:01", camera: "Roof Access", person: "Aisha Patel", confidence: 91.5, type: "match" },
  { id: 9, time: "2025-02-10 14:22:38", camera: "Entrance A", person: "Unknown", confidence: 0, type: "detect" },
  { id: 10, time: "2025-02-10 14:20:15", camera: "Basement", person: "Director Li Wei", confidence: 99.1, type: "match" },
];

const EventHistory = () => {
  const [filter, setFilter] = useState("all");
  const [expandedRow, setExpandedRow] = useState<number | null>(null);

  const filtered = filter === "all" ? events : events.filter(e => e.type === filter);

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Event History</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">
          {events.length} events recorded today
        </p>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-4 opacity-0 animate-fade-in">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <input
            placeholder="Search events…"
            className="w-full bg-card border border-border rounded pl-10 pr-4 py-2.5 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors"
          />
        </div>
        <div className="flex gap-2">
          {[
            { label: "All", value: "all" },
            { label: "Matches", value: "match" },
            { label: "Detections", value: "detect" },
            { label: "Alerts", value: "blacklist" },
          ].map((f) => (
            <button
              key={f.value}
              onClick={() => setFilter(f.value)}
              className={`px-3 py-1.5 text-xs rounded border transition-colors ${
                filter === f.value
                  ? "border-primary/50 text-foreground bg-primary/10"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "150ms" }}>
        <div className="grid grid-cols-[180px_1fr_1fr_100px_80px_40px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Timestamp</span>
          <span>Camera</span>
          <span>Identity</span>
          <span>Confidence</span>
          <span>Type</span>
          <span />
        </div>
        {filtered.map((event) => (
          <div key={event.id}>
            <div
              className="grid grid-cols-[180px_1fr_1fr_100px_80px_40px] gap-4 px-6 py-4 border-b border-border/30 hover:bg-accent/30 transition-colors cursor-pointer"
              onClick={() => setExpandedRow(expandedRow === event.id ? null : event.id)}
            >
              <span className="text-sm text-muted-foreground font-mono">{event.time.split(" ")[1]}</span>
              <span className="text-sm text-foreground">{event.camera}</span>
              <span className={`text-sm ${event.person === "Unknown" ? "text-muted-foreground italic" : "text-foreground"}`}>
                {event.person}
              </span>
              <span className="text-sm text-muted-foreground">
                {event.confidence > 0 ? `${event.confidence}%` : "—"}
              </span>
              <span>
                {event.type === "blacklist" ? (
                  <span className="text-xs px-2 py-0.5 rounded bg-destructive/20 text-destructive">Alert</span>
                ) : event.type === "match" ? (
                  <span className="text-xs px-2 py-0.5 rounded bg-success/20 text-success">Match</span>
                ) : (
                  <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground">Detect</span>
                )}
              </span>
              <ChevronDown
                className={`w-4 h-4 text-muted-foreground transition-transform ${
                  expandedRow === event.id ? "rotate-180" : ""
                }`}
                strokeWidth={1.5}
              />
            </div>
            {expandedRow === event.id && (
              <div className="px-6 py-4 bg-accent/20 border-b border-border/30 text-sm text-muted-foreground space-y-1 animate-fade-in">
                <p>Full timestamp: {event.time}</p>
                <p>Camera: {event.camera}</p>
                <p>Detection source: Live RTSP stream</p>
                <p>Face quality score: 92/100</p>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default EventHistory;
