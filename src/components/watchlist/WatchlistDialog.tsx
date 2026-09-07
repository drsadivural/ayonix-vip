import { useEffect, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { toast } from "sonner";
import { Loader2, Mail, Globe, MessageSquare } from "lucide-react";
import {
  useCreateWatchlistItem, useUpdateWatchlistItem, testChannel,
  type AlertChannel, type WatchlistItem,
} from "@/hooks/useWatchlist";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  personId?: string;
  personName?: string;
  enrollmentId?: string | null;
  existing?: WatchlistItem | null;
}

const DEFAULT_CHANNELS: Record<string, AlertChannel> = {
  email: { type: "email", enabled: false, config: { recipients: "", subject: "Watchlist alert: {{person_name}}", message: "{{person_name}} was seen on {{camera}} at {{timestamp}} (confidence {{confidence}})." } },
  http: { type: "http", enabled: false, config: { url: "", method: "GET", timeout_ms: 5000 } },
  whatsapp: { type: "whatsapp", enabled: false, config: { phone: "", provider: "twilio", message: "Watchlist alert: {{person_name}} on {{camera}} at {{timestamp}}" } },
};

function emailValid(s: string) {
  return s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
}
function urlValid(s: string) { try { const u = new URL(s); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; } }
function phoneValid(s: string) { return /^\+?[1-9]\d{6,14}$/.test(String(s).replace(/[\s-]/g, "")); }

export default function WatchlistDialog({ open, onOpenChange, personId, personName, enrollmentId, existing }: Props) {
  const create = useCreateWatchlistItem();
  const update = useUpdateWatchlistItem();
  const isEdit = !!existing;

  const [cooldown, setCooldown] = useState(300);
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState<"active" | "paused">("active");
  const [channels, setChannels] = useState<Record<string, AlertChannel>>(() => ({ ...DEFAULT_CHANNELS }));
  const [testing, setTesting] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (existing) {
      setCooldown(existing.cooldown_seconds || 300);
      setNotes(existing.notes || "");
      setStatus((existing.status as any) || "active");
      const next = { ...DEFAULT_CHANNELS };
      for (const ch of existing.channels || []) {
        next[ch.type] = { ...next[ch.type], ...ch, enabled: !!ch.enabled, config: { ...next[ch.type].config, ...ch.config } };
      }
      setChannels(next);
    } else {
      setCooldown(300); setNotes(""); setStatus("active");
      setChannels({ ...DEFAULT_CHANNELS });
    }
  }, [open, existing]);

  function updateChannel(type: string, patch: Partial<AlertChannel>) {
    setChannels((p) => ({ ...p, [type]: { ...p[type], ...patch, config: { ...p[type].config, ...(patch.config || {}) } } }));
  }

  function validate(): string | null {
    const enabled = Object.values(channels).filter((c) => c.enabled);
    if (!enabled.length) return "Enable at least one alert channel";
    for (const c of enabled) {
      if (c.type === "email" && !emailValid(c.config.recipients || "")) return "Email recipients are invalid";
      if (c.type === "http" && !urlValid(c.config.url || "")) return "HTTP trigger URL is invalid";
      if (c.type === "whatsapp" && !phoneValid(c.config.phone || "")) return "WhatsApp phone number is invalid (use E.164, e.g. +14155551234)";
    }
    return null;
  }

  async function onSave() {
    const v = validate();
    if (v) { toast.error(v); return; }
    const payload = {
      cooldown_seconds: cooldown, notes, status,
      channels: Object.values(channels),
    };
    try {
      if (isEdit && existing) {
        await update.mutateAsync({ id: existing.id, ...payload });
        toast.success("Watchlist updated");
      } else {
        await create.mutateAsync({ person_id: personId, enrollment_id: enrollmentId || null, ...payload });
        toast.success("Added to watchlist");
      }
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message || "Failed to save");
    }
  }

  async function onTest(type: string) {
    setTesting(type);
    try {
      const r: any = await testChannel(type as any, channels[type].config);
      if (r.ok) toast.success(`${type.toUpperCase()} test sent`);
      else toast.error(`${type.toUpperCase()} test failed: ${r.error || "unknown"}`);
    } catch (e: any) { toast.error(e?.message || "Test failed"); }
    finally { setTesting(null); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit watchlist alerts" : `Add ${personName || "person"} to watchlist`}</DialogTitle>
        </DialogHeader>

        <div className="space-y-6 py-2">
          {/* General */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as any)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="paused">Paused</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Cooldown ({cooldown}s)</Label>
              <Slider min={0} max={3600} step={30} value={[cooldown]} onValueChange={(v) => setCooldown(v[0])} className="mt-3" />
            </div>
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Internal notes (optional)" />
          </div>

          {/* Email */}
          <ChannelSection icon={<Mail className="w-4 h-4" />} title="Email"
            enabled={channels.email.enabled} onToggle={(v) => updateChannel("email", { enabled: v })}
            onTest={() => onTest("email")} testing={testing === "email"}>
            <div className="space-y-3">
              <div>
                <Label>Recipients (comma-separated)</Label>
                <Input value={channels.email.config.recipients} onChange={(e) => updateChannel("email", { config: { recipients: e.target.value } })} placeholder="alice@example.com, bob@example.com" />
              </div>
              <div>
                <Label>Subject</Label>
                <Input value={channels.email.config.subject} onChange={(e) => updateChannel("email", { config: { subject: e.target.value } })} />
              </div>
              <div>
                <Label>Message</Label>
                <Textarea rows={3} value={channels.email.config.message} onChange={(e) => updateChannel("email", { config: { message: e.target.value } })} />
                <p className="text-xs text-muted-foreground mt-1">Variables: <code>{`{{person_name}} {{camera}} {{timestamp}} {{confidence}}`}</code></p>
              </div>
            </div>
          </ChannelSection>

          {/* HTTP */}
          <ChannelSection icon={<Globe className="w-4 h-4" />} title="HTTP trigger"
            enabled={channels.http.enabled} onToggle={(v) => updateChannel("http", { enabled: v })}
            onTest={() => onTest("http")} testing={testing === "http"}>
            <div className="space-y-3">
              <div>
                <Label>URL</Label>
                <Input value={channels.http.config.url} onChange={(e) => updateChannel("http", { config: { url: e.target.value } })} placeholder="http://192.168.3.49:8080/relay?relay_one&timeout=1000" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Method</Label>
                  <Select value={channels.http.config.method} onValueChange={(v) => updateChannel("http", { config: { method: v } })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="GET">GET</SelectItem>
                      <SelectItem value="POST">POST</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Timeout (ms)</Label>
                  <Input type="number" min={500} max={30000} value={channels.http.config.timeout_ms} onChange={(e) => updateChannel("http", { config: { timeout_ms: parseInt(e.target.value) || 5000 } })} />
                </div>
              </div>
            </div>
          </ChannelSection>

          {/* WhatsApp */}
          <ChannelSection icon={<MessageSquare className="w-4 h-4" />} title="WhatsApp"
            enabled={channels.whatsapp.enabled} onToggle={(v) => updateChannel("whatsapp", { enabled: v })}
            onTest={() => onTest("whatsapp")} testing={testing === "whatsapp"}>
            <div className="space-y-3">
              <div>
                <Label>Phone (E.164)</Label>
                <Input value={channels.whatsapp.config.phone} onChange={(e) => updateChannel("whatsapp", { config: { phone: e.target.value } })} placeholder="+14155551234" />
              </div>
              <div>
                <Label>Provider</Label>
                <Select value={channels.whatsapp.config.provider} onValueChange={(v) => updateChannel("whatsapp", { config: { provider: v } })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="twilio">Twilio</SelectItem>
                    <SelectItem value="meta_cloud">Meta WhatsApp Cloud API</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">Provider credentials are configured server-side as secrets.</p>
              </div>
              <div>
                <Label>Message</Label>
                <Textarea rows={2} value={channels.whatsapp.config.message} onChange={(e) => updateChannel("whatsapp", { config: { message: e.target.value } })} />
              </div>
            </div>
          </ChannelSection>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={onSave} disabled={create.isPending || update.isPending}>
            {(create.isPending || update.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            {isEdit ? "Save changes" : "Add to watchlist"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ChannelSectionProps {
  icon: ReactNode;
  title: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  onTest: () => void;
  testing: boolean;
  children?: ReactNode;
}

function ChannelSection({ icon, title, enabled, onToggle, onTest, testing, children }: ChannelSectionProps) {
  return (
    <div className="border border-border rounded-lg p-4 bg-card/30">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 font-medium">{icon}{title}</div>
        <div className="flex items-center gap-3">
          {enabled && (
            <Button type="button" variant="outline" size="sm" onClick={onTest} disabled={testing}>
              {testing ? <Loader2 className="w-3 h-3 animate-spin" /> : "Test"}
            </Button>
          )}
          <Switch checked={enabled} onCheckedChange={onToggle} />
        </div>
      </div>
      {enabled && children}
    </div>
  );
}
