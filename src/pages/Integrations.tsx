import { useState } from "react";
import { Key, Plus, Copy, Trash2, Webhook, Slack, Mail, MessageSquare } from "lucide-react";

const mockKeys = [
  { id: "key_1", name: "Production API", key: "sk_live_••••••••••••4x7n", created: "2025-01-15", lastUsed: "2 hours ago" },
  { id: "key_2", name: "Staging API", key: "sk_test_••••••••••••8m2p", created: "2025-01-20", lastUsed: "5 days ago" },
];

const mockWebhooks = [
  { id: "wh_1", event: "face.matched", url: "https://api.client.com/hooks/match", status: "active" },
  { id: "wh_2", event: "face.unknown", url: "https://api.client.com/hooks/unknown", status: "active" },
  { id: "wh_3", event: "camera.offline", url: "https://api.client.com/hooks/camera", status: "paused" },
];

const externalIntegrations = [
  { name: "Slack", icon: Slack, status: "connected", desc: "Match & alert notifications" },
  { name: "Email Alerts", icon: Mail, status: "configured", desc: "Blacklist match alerts" },
  { name: "Microsoft Teams", icon: MessageSquare, status: "not_connected", desc: "Team notifications" },
];

const Integrations = () => {
  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Integrations</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">API keys, webhooks & external services</p>
      </div>

      {/* API Keys */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-2xl font-display text-foreground">API Keys</h2>
          <button className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
            <Plus className="w-4 h-4" strokeWidth={1.5} />Create Key
          </button>
        </div>
        <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in">
          {mockKeys.map((k) => (
            <div key={k.id} className="flex items-center justify-between px-6 py-4 border-b border-border/30 last:border-0">
              <div className="flex items-center gap-4">
                <Key className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                <div>
                  <p className="text-sm text-foreground">{k.name}</p>
                  <p className="text-xs text-muted-foreground font-mono">{k.key}</p>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <span className="text-xs text-muted-foreground">Used {k.lastUsed}</span>
                <button className="text-muted-foreground hover:text-foreground transition-colors"><Copy className="w-4 h-4" strokeWidth={1.5} /></button>
                <button className="text-muted-foreground hover:text-destructive transition-colors"><Trash2 className="w-4 h-4" strokeWidth={1.5} /></button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Webhooks */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-2xl font-display text-foreground">Webhooks</h2>
          <button className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
            <Plus className="w-4 h-4" strokeWidth={1.5} />Add Webhook
          </button>
        </div>
        <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "100ms" }}>
          {mockWebhooks.map((wh) => (
            <div key={wh.id} className="flex items-center justify-between px-6 py-4 border-b border-border/30 last:border-0">
              <div className="flex items-center gap-4">
                <Webhook className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                <div>
                  <p className="text-sm text-foreground">{wh.event}</p>
                  <p className="text-xs text-muted-foreground font-mono">{wh.url}</p>
                </div>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded ${wh.status === "active" ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                {wh.status}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* External Integrations */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-4">External Services</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {externalIntegrations.map((int, i) => (
            <div key={int.name} className="glass-card rounded p-5 space-y-3 opacity-0 animate-fade-in" style={{ animationDelay: `${200 + i * 80}ms` }}>
              <div className="flex items-center justify-between">
                <int.icon className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />
                <span className={`text-[10px] px-2 py-0.5 rounded ${
                  int.status === "connected" ? "bg-success/20 text-success" : int.status === "configured" ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"
                }`}>
                  {int.status.replace("_", " ")}
                </span>
              </div>
              <p className="text-sm text-foreground">{int.name}</p>
              <p className="text-xs text-muted-foreground">{int.desc}</p>
              <button className="text-xs text-primary hover:opacity-80 transition-opacity">
                {int.status === "not_connected" ? "Connect" : "Configure"}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Integrations;
