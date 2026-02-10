import { Monitor, Server, Database, Shield, Camera, Brain, Webhook, CreditCard, Layers, ArrowRight } from "lucide-react";

const components = [
  { name: "Web Application", desc: "React SPA · Armani Design System", icon: Monitor, color: "text-primary" },
  { name: "API Gateway", desc: "REST + WebSocket · Rate Limiting", icon: Server, color: "text-foreground" },
  { name: "Auth Service", desc: "JWT · RBAC · SSO-Ready · MFA", icon: Shield, color: "text-foreground" },
  { name: "Tenant Database", desc: "PostgreSQL · RLS · Per-Tenant Isolation", icon: Database, color: "text-foreground" },
  { name: "Camera Ingest Workers", desc: "RTSP/ONVIF · Frame Extraction", icon: Camera, color: "text-foreground" },
  { name: "Face Detection Service", desc: "CNN · Alignment · Quality Scoring", icon: Brain, color: "text-foreground" },
  { name: "Vector DB / Face Index", desc: "Per-Tenant Namespace · ANN Search", icon: Layers, color: "text-foreground" },
  { name: "Event Store", desc: "Time-Series · Retention Policies", icon: Database, color: "text-foreground" },
  { name: "Webhooks / Notifications", desc: "Match · Unknown · Camera Events", icon: Webhook, color: "text-foreground" },
  { name: "Billing Service", desc: "Stripe · Metered Usage · Invoices", icon: CreditCard, color: "text-foreground" },
];

const SystemDesign = () => {
  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">System Architecture</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Platform component topology</p>
      </div>

      {/* Architecture flow */}
      <div className="space-y-3">
        {components.map((comp, i) => (
          <div key={comp.name} className="flex items-center gap-4 opacity-0 animate-fade-in" style={{ animationDelay: `${i * 60}ms` }}>
            {/* Connector line */}
            {i > 0 && (
              <div className="w-[52px] flex justify-center -mt-3 -mb-3">
                <div className="w-px h-3 bg-border" />
              </div>
            )}
            <div className="glass-card rounded p-5 flex items-center gap-5 flex-1 hover:border-primary/20 transition-all duration-500">
              <div className="w-10 h-10 rounded bg-surface-elevated flex items-center justify-center flex-shrink-0">
                <comp.icon className={`w-5 h-5 ${comp.color}`} strokeWidth={1} />
              </div>
              <div className="flex-1">
                <p className="text-sm text-foreground">{comp.name}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{comp.desc}</p>
              </div>
              {i < components.length - 1 && (
                <ArrowRight className="w-4 h-4 text-muted-foreground/30" strokeWidth={1} />
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Data flow note */}
      <div className="glass-card rounded p-6 max-w-2xl opacity-0 animate-fade-in" style={{ animationDelay: "700ms" }}>
        <p className="text-xs text-muted-foreground tracking-widest uppercase mb-3">Data Flow</p>
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>1. Camera streams ingested via RTSP/ONVIF workers</p>
          <p>2. Frames extracted and passed to face detection CNN</p>
          <p>3. Detected faces aligned, normalized, quality-scored</p>
          <p>4. Face embeddings generated and matched against tenant vector index</p>
          <p>5. Match/detect events stored in event store</p>
          <p>6. Webhooks fired for configured event types</p>
          <p>7. Real-time updates pushed to dashboard via WebSocket</p>
        </div>
      </div>
    </div>
  );
};

export default SystemDesign;
