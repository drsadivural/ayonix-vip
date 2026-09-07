import { useEffect, useState, type ReactNode } from "react";
import { Bell, Mail, MessageSquare, Send, Loader2, AlertTriangle } from "lucide-react";
import { isOfflineMode, API_BASE } from "@/lib/offlineMode";
import { toast } from "sonner";

interface ChannelCfg {
  enabled?: boolean;
  // email
  smtp_host?: string; smtp_port?: number; smtp_user?: string; smtp_password?: string;
  smtp_tls?: boolean; from_email?: string; to_emails?: string[];
  // discord
  webhook_url?: string;
  // whatsapp
  provider?: string; meta_token?: string; meta_phone_number_id?: string; to_numbers?: string[];
}
interface Rules {
  enabled: boolean;
  camera_ids: string[];
  categories: string[];
  min_confidence: number;
  cooldown_seconds: number;
  quiet_hours_start: string;
  quiet_hours_end: string;
  channels: { email?: ChannelCfg; discord?: ChannelCfg; whatsapp?: ChannelCfg };
}

const ALL_CATEGORIES = ["employee", "customer", "vip", "shoplifter", "unknown", "watchlist"];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const text = await res.text();
  let data: any = {}; try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) throw new Error(data?.detail || data?.error || `HTTP ${res.status}`);
  return data as T;
}

export default function AlertsSettings() {
  const [rules, setRules] = useState<Rules | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string>("");
  const [logs, setLogs] = useState<{ jobs: any[]; deliveries: any[] }>({ jobs: [], deliveries: [] });

  useEffect(() => {
    if (!isOfflineMode) return;
    api<Rules>("/alert-rules").then(setRules).catch((e) => toast.error(e.message));
    api<any>("/alerts/logs").then(setLogs).catch(() => {});
  }, []);

  if (!isOfflineMode) {
    return (
      <div className="p-8 max-w-3xl">
        <div className="rounded-lg border border-warning/30 bg-warning/5 p-6 flex gap-3">
          <AlertTriangle className="w-5 h-5 text-warning flex-shrink-0 mt-0.5" />
          <div>
            <h2 className="text-foreground font-display tracking-wide">Alerts unavailable in cloud mode</h2>
            <p className="text-sm text-muted-foreground mt-1">
              Always-on backend recognition and alert delivery is provisioned through the on-premise inference server.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!rules) return <div className="p-8 text-muted-foreground">Loading…</div>;

  const updateChannel = (k: keyof Rules["channels"], patch: Partial<ChannelCfg>) =>
    setRules({ ...rules, channels: { ...rules.channels, [k]: { ...(rules.channels[k] || {}), ...patch } } });

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api<Rules>("/alert-rules", { method: "PUT", body: JSON.stringify(rules) });
      setRules(saved);
      toast.success("Alert rules saved");
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  const test = async (channel: string) => {
    setTesting(channel);
    try {
      const r = await api<any>("/alerts/test", { method: "POST", body: JSON.stringify({ channel }) });
      toast.success(`Test ${channel}: ${r.response || "sent"}`);
      api<any>("/alerts/logs").then(setLogs).catch(() => {});
    } catch (e: any) { toast.error(e.message); } finally { setTesting(""); }
  };

  return (
    <div className="p-8 max-w-4xl space-y-8">
      <div>
        <h1 className="text-3xl font-display tracking-wide text-foreground flex items-center gap-3">
          <Bell className="w-6 h-6 text-primary" /> Alerts
        </h1>
        <p className="text-sm text-muted-foreground mt-2">
          Backend recognition runs continuously. Configure here who gets notified when an enrolled face is matched.
        </p>
      </div>

      {/* Global */}
      <section className="rounded-lg border border-border/40 bg-card/40 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg">Global</h2>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={rules.enabled} onChange={(e) => setRules({ ...rules, enabled: e.target.checked })} />
            Enable alerts
          </label>
        </div>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <label className="space-y-1">
            <span className="text-muted-foreground">Min confidence</span>
            <input type="number" step="0.01" min={0} max={1} value={rules.min_confidence}
              onChange={(e) => setRules({ ...rules, min_confidence: parseFloat(e.target.value) || 0 })}
              className="w-full bg-background border border-border/40 rounded px-3 py-2" />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Cooldown (seconds)</span>
            <input type="number" min={0} value={rules.cooldown_seconds}
              onChange={(e) => setRules({ ...rules, cooldown_seconds: parseInt(e.target.value) || 0 })}
              className="w-full bg-background border border-border/40 rounded px-3 py-2" />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Quiet hours start (HH:MM)</span>
            <input value={rules.quiet_hours_start} onChange={(e) => setRules({ ...rules, quiet_hours_start: e.target.value })}
              placeholder="22:00" className="w-full bg-background border border-border/40 rounded px-3 py-2" />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Quiet hours end (HH:MM)</span>
            <input value={rules.quiet_hours_end} onChange={(e) => setRules({ ...rules, quiet_hours_end: e.target.value })}
              placeholder="06:00" className="w-full bg-background border border-border/40 rounded px-3 py-2" />
          </label>
        </div>
        <div>
          <p className="text-sm text-muted-foreground mb-2">Person categories</p>
          <div className="flex flex-wrap gap-2">
            {ALL_CATEGORIES.map((c) => {
              const on = rules.categories.includes(c);
              return (
                <button key={c} type="button"
                  onClick={() => setRules({ ...rules, categories: on ? rules.categories.filter((x) => x !== c) : [...rules.categories, c] })}
                  className={`px-3 py-1 rounded-full text-xs border ${on ? "bg-primary text-primary-foreground border-primary" : "border-border/40 text-muted-foreground"}`}>
                  {c}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Email */}
      <ChannelCard title="Email (SMTP)" icon={<Mail className="w-4 h-4" />} cfg={rules.channels.email}
        onToggle={(v) => updateChannel("email", { enabled: v })} onTest={() => test("email")} testing={testing === "email"}>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <Field label="SMTP host" value={rules.channels.email?.smtp_host || ""} onChange={(v) => updateChannel("email", { smtp_host: v })} />
          <Field label="SMTP port" type="number" value={String(rules.channels.email?.smtp_port ?? 587)} onChange={(v) => updateChannel("email", { smtp_port: parseInt(v) || 587 })} />
          <Field label="SMTP user" value={rules.channels.email?.smtp_user || ""} onChange={(v) => updateChannel("email", { smtp_user: v })} />
          <Field label="SMTP password" type="password" value={rules.channels.email?.smtp_password || ""} onChange={(v) => updateChannel("email", { smtp_password: v })} />
          <Field label="From email" value={rules.channels.email?.from_email || ""} onChange={(v) => updateChannel("email", { from_email: v })} />
          <Field label="Recipients (comma-separated)" value={(rules.channels.email?.to_emails || []).join(", ")}
            onChange={(v) => updateChannel("email", { to_emails: v.split(",").map((s) => s.trim()).filter(Boolean) })} />
          <label className="flex items-center gap-2 col-span-2">
            <input type="checkbox" checked={rules.channels.email?.smtp_tls ?? true}
              onChange={(e) => updateChannel("email", { smtp_tls: e.target.checked })} /> Use STARTTLS
          </label>
        </div>
      </ChannelCard>

      {/* Discord */}
      <ChannelCard title="Discord" icon={<MessageSquare className="w-4 h-4" />} cfg={rules.channels.discord}
        onToggle={(v) => updateChannel("discord", { enabled: v })} onTest={() => test("discord")} testing={testing === "discord"}>
        <Field label="Webhook URL" value={rules.channels.discord?.webhook_url || ""}
          onChange={(v) => updateChannel("discord", { webhook_url: v })} />
      </ChannelCard>

      {/* WhatsApp */}
      <ChannelCard title="WhatsApp (Meta Cloud API)" icon={<MessageSquare className="w-4 h-4" />} cfg={rules.channels.whatsapp}
        onToggle={(v) => updateChannel("whatsapp", { enabled: v, provider: "meta" })} onTest={() => test("whatsapp")} testing={testing === "whatsapp"}>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <Field label="Meta access token" type="password" value={rules.channels.whatsapp?.meta_token || ""}
            onChange={(v) => updateChannel("whatsapp", { meta_token: v, provider: "meta" })} />
          <Field label="Phone number ID" value={rules.channels.whatsapp?.meta_phone_number_id || ""}
            onChange={(v) => updateChannel("whatsapp", { meta_phone_number_id: v })} />
          <Field label="Recipients E.164 (comma-separated)" value={(rules.channels.whatsapp?.to_numbers || []).join(", ")}
            onChange={(v) => updateChannel("whatsapp", { to_numbers: v.split(",").map((s) => s.trim()).filter(Boolean) })} />
        </div>
      </ChannelCard>

      <div className="flex justify-end">
        <button onClick={save} disabled={saving}
          className="flex items-center gap-2 px-5 py-2.5 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Save rules
        </button>
      </div>

      {/* Logs */}
      <section className="rounded-lg border border-border/40 bg-card/40 p-6">
        <h2 className="font-display text-lg mb-3">Recent delivery</h2>
        {logs.deliveries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No alert deliveries yet.</p>
        ) : (
          <div className="space-y-1 text-xs font-mono max-h-64 overflow-auto">
            {logs.deliveries.slice(0, 50).map((l) => (
              <div key={l.id} className="flex gap-3 border-b border-border/20 py-1">
                <span className="text-muted-foreground">{l.created_at?.slice(11, 19)}</span>
                <span className={l.status === "sent" ? "text-success" : "text-destructive"}>{l.status}</span>
                <span>{l.channel}</span>
                <span className="text-muted-foreground truncate flex-1">{l.response}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

interface ChannelCardProps {
  title: string;
  icon: ReactNode;
  /** The channel's stored config; absent until the operator enables it. */
  cfg?: { enabled?: boolean } | null;
  onToggle: (enabled: boolean) => void;
  onTest: () => void;
  testing: boolean;
  children?: ReactNode;
}

function ChannelCard({ title, icon, cfg, onToggle, onTest, testing, children }: ChannelCardProps) {
  return (
    <section className="rounded-lg border border-border/40 bg-card/40 p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-lg flex items-center gap-2">{icon} {title}</h2>
        <div className="flex items-center gap-3">
          <button type="button" onClick={onTest} disabled={!cfg?.enabled || testing}
            className="text-xs px-3 py-1 border border-border/40 rounded hover:bg-secondary/40 disabled:opacity-40 flex items-center gap-1">
            {testing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />} Test
          </button>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!cfg?.enabled} onChange={(e) => onToggle(e.target.checked)} /> Enabled
          </label>
        </div>
      </div>
      {children}
    </section>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
}

function Field({ label, value, onChange, type = "text" }: FieldProps) {
  return (
    <label className="space-y-1 block">
      <span className="text-muted-foreground text-xs">{label}</span>
      <input type={type} value={value} onChange={(e) => onChange(e.target.value)}
        className="w-full bg-background border border-border/40 rounded px-3 py-2 text-sm" />
    </label>
  );
}