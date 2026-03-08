import { useState, useEffect, useCallback } from "react";
import {
  Key, Plus, Copy, Trash2, Webhook, Slack, Mail, MessageSquare,
  Phone, Settings2, Loader2, Check, X, PlayCircle, Pencil,
  ToggleLeft, ToggleRight, AlertTriangle, Volume2, Search,
  Calendar, FileText, Database, Zap, Globe, BookOpen, Bell
} from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import {
  listServiceTypes, listServiceConfigs, upsertServiceConfig, deleteServiceConfig, testService,
  listWebhooks, upsertWebhook, deleteWebhook, testWebhook,
  listTools, toggleTool,
  getVoiceConfig, upsertVoiceConfig, deleteVoiceConfig, testVoice,
} from "@/hooks/useIntegrationsApi";

// Icon resolver
const iconMap: Record<string, React.ElementType> = {
  Slack, Mail, MessageSquare, Phone, Key, Webhook, Globe, Search,
  Calendar, FileText, Database, Zap, BookOpen, Bell, Volume2, Settings2,
};
function resolveIcon(name: string): React.ElementType {
  return iconMap[name] || Settings2;
}

const SYSTEM_EVENTS = [
  "user.created", "user.locked", "enrollment.created", "enrollment.moved",
  "match.found", "match.high_confidence", "system.error", "webhook.failure",
  "voice.error", "camera.offline", "camera.online",
];

// ===================== EXTERNAL SERVICES =====================

function ExternalServicesSection() {
  const [serviceTypes, setServiceTypes] = useState<any[]>([]);
  const [configs, setConfigs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingConfig, setEditingConfig] = useState<any>(null);
  const [selectedTypeId, setSelectedTypeId] = useState("");
  const [formTitle, setFormTitle] = useState("");
  const [formFields, setFormFields] = useState<Record<string, string>>({});
  const [formStatus, setFormStatus] = useState("active");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [types, cfgs] = await Promise.all([listServiceTypes(), listServiceConfigs()]);
      setServiceTypes(types.data || []);
      setConfigs(cfgs.data || []);
    } catch (e: any) { toast.error(e.message); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const openNew = () => {
    setEditingConfig(null);
    setSelectedTypeId(serviceTypes[0]?.id || "");
    setFormTitle("");
    setFormFields({});
    setFormStatus("active");
    setDialogOpen(true);
  };

  const openEdit = (cfg: any) => {
    setEditingConfig(cfg);
    setSelectedTypeId(cfg.service_type_id);
    setFormTitle(cfg.title);
    setFormFields(cfg.config_json || {});
    setFormStatus(cfg.status);
    setDialogOpen(true);
  };

  const selectedType = serviceTypes.find((t) => t.id === selectedTypeId);

  const handleSave = async () => {
    setSaving(true);
    try {
      await upsertServiceConfig({
        id: editingConfig?.id,
        service_type_id: selectedTypeId,
        title: formTitle || selectedType?.name || "Service",
        config_json: formFields,
        status: formStatus,
      });
      toast.success(editingConfig ? "Service updated" : "Service added");
      setDialogOpen(false);
      load();
    } catch (e: any) { toast.error(e.message); }
    setSaving(false);
  };

  const handleTest = async (id: string) => {
    setTesting(id);
    try {
      const res = await testService(id);
      toast.success(res.message || "Test successful");
    } catch (e: any) { toast.error(e.message); }
    setTesting(null);
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteServiceConfig(id);
      toast.success("Service removed");
      setDeleteConfirmId(null);
      load();
    } catch (e: any) { toast.error(e.message); }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-2xl font-display text-foreground">External Services</h2>
        <button onClick={openNew} className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
          <Plus className="w-4 h-4" strokeWidth={1.5} />Add Service
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
      ) : configs.length === 0 ? (
        <div className="glass-card rounded p-8 text-center text-muted-foreground text-sm">
          No external services configured. Click "Add Service" to get started.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {configs.map((cfg) => {
            const svcType = cfg.external_service_types;
            const Icon = resolveIcon(svcType?.icon_name || "");
            return (
              <div key={cfg.id} className="glass-card rounded p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Icon className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />
                    <div>
                      <p className="text-sm text-foreground font-medium">{cfg.title}</p>
                      <p className="text-[10px] text-muted-foreground">{svcType?.name} · {svcType?.category}</p>
                    </div>
                  </div>
                  <span className={`text-[10px] px-2 py-0.5 rounded ${cfg.status === "active" ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                    {cfg.status}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => openEdit(cfg)} className="text-xs text-primary hover:opacity-80"><Pencil className="w-3 h-3 inline mr-1" />Edit</button>
                  <button onClick={() => handleTest(cfg.id)} disabled={testing === cfg.id} className="text-xs text-primary hover:opacity-80">
                    {testing === cfg.id ? <Loader2 className="w-3 h-3 inline mr-1 animate-spin" /> : <PlayCircle className="w-3 h-3 inline mr-1" />}Test
                  </button>
                  <button onClick={() => setDeleteConfirmId(cfg.id)} className="text-xs text-destructive hover:opacity-80"><Trash2 className="w-3 h-3 inline mr-1" />Remove</button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingConfig ? "Edit Service" : "Add External Service"}</DialogTitle>
            <DialogDescription>Configure the service connection details.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 max-h-[60vh] overflow-y-auto">
            {!editingConfig && (
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Service Type</label>
                <Select value={selectedTypeId} onValueChange={setSelectedTypeId}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {serviceTypes.map((t) => (
                      <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Title</label>
              <Input value={formTitle} onChange={(e) => setFormTitle(e.target.value)} placeholder={selectedType?.name || "Service name"} />
            </div>
            {(selectedType?.config_schema || []).map((field: any) => (
              <div key={field.key}>
                <label className="text-xs text-muted-foreground mb-1 block">{field.label}{field.required && " *"}</label>
                {field.type === "select" ? (
                  <Select value={formFields[field.key] || ""} onValueChange={(v) => setFormFields((p) => ({ ...p, [field.key]: v }))}>
                    <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                    <SelectContent>
                      {(field.options || []).map((o: string) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    type={field.type === "secret" ? "password" : field.type === "number" ? "number" : "text"}
                    value={formFields[field.key] || ""}
                    onChange={(e) => setFormFields((p) => ({ ...p, [field.key]: e.target.value }))}
                    placeholder={field.label}
                  />
                )}
              </div>
            ))}
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Status</label>
              <Select value={formStatus} onValueChange={setFormStatus}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <button onClick={() => setDialogOpen(false)} className="px-4 py-2 text-sm border border-border rounded">Cancel</button>
            <button onClick={handleSave} disabled={saving} className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded disabled:opacity-50">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : editingConfig ? "Update" : "Add"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={!!deleteConfirmId} onOpenChange={() => setDeleteConfirmId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove Service</DialogTitle>
            <DialogDescription>Are you sure you want to remove this service configuration? This cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button onClick={() => setDeleteConfirmId(null)} className="px-4 py-2 text-sm border border-border rounded">Cancel</button>
            <button onClick={() => deleteConfirmId && handleDelete(deleteConfirmId)} className="px-4 py-2 text-sm bg-destructive text-destructive-foreground rounded">Remove</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ===================== WEBHOOKS =====================

function WebhooksSection() {
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState("POST");
  const [secretToken, setSecretToken] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [status, setStatus] = useState("active");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listWebhooks();
      setWebhooks(res.data || []);
    } catch (e: any) { toast.error(e.message); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const openNew = () => {
    setEditing(null); setTitle(""); setUrl(""); setMethod("POST"); setSecretToken(""); setEvents([]); setStatus("active");
    setDialogOpen(true);
  };

  const openEdit = (wh: any) => {
    setEditing(wh); setTitle(wh.title); setUrl(wh.url); setMethod(wh.method); setSecretToken(wh.secret_token || "");
    setEvents(wh.event_subscriptions || []); setStatus(wh.status);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!title.trim() || !url.trim()) { toast.error("Title and URL are required"); return; }
    setSaving(true);
    try {
      await upsertWebhook({ id: editing?.id, title, url, method, secret_token: secretToken, event_subscriptions: events, status });
      toast.success(editing ? "Webhook updated" : "Webhook added");
      setDialogOpen(false);
      load();
    } catch (e: any) { toast.error(e.message); }
    setSaving(false);
  };

  const handleTest = async (id: string) => {
    setTesting(id);
    try {
      const res = await testWebhook(id);
      toast.success(`Webhook test: HTTP ${res.status}`);
    } catch (e: any) { toast.error(e.message); }
    setTesting(null);
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteWebhook(id);
      toast.success("Webhook removed");
      setDeleteConfirmId(null);
      load();
    } catch (e: any) { toast.error(e.message); }
  };

  const toggleEvent = (ev: string) => {
    setEvents((prev) => prev.includes(ev) ? prev.filter((e) => e !== ev) : [...prev, ev]);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-2xl font-display text-foreground">Webhooks</h2>
        <button onClick={openNew} className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
          <Plus className="w-4 h-4" strokeWidth={1.5} />Add Webhook
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
      ) : webhooks.length === 0 ? (
        <div className="glass-card rounded p-8 text-center text-muted-foreground text-sm">No webhooks configured.</div>
      ) : (
        <div className="glass-card rounded overflow-hidden">
          {webhooks.map((wh) => (
            <div key={wh.id} className="flex items-center justify-between px-6 py-4 border-b border-border/30 last:border-0">
              <div className="flex items-center gap-4 min-w-0">
                <Webhook className="w-4 h-4 text-muted-foreground flex-shrink-0" strokeWidth={1.5} />
                <div className="min-w-0">
                  <p className="text-sm text-foreground truncate">{wh.title}</p>
                  <p className="text-xs text-muted-foreground font-mono truncate">{wh.url}</p>
                  {wh.event_subscriptions?.length > 0 && (
                    <p className="text-[10px] text-muted-foreground mt-0.5">{wh.event_subscriptions.length} event(s)</p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-3 flex-shrink-0">
                <span className={`text-xs px-2 py-0.5 rounded ${wh.status === "active" ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                  {wh.status}
                </span>
                <button onClick={() => openEdit(wh)} className="text-muted-foreground hover:text-foreground"><Pencil className="w-4 h-4" strokeWidth={1.5} /></button>
                <button onClick={() => handleTest(wh.id)} disabled={testing === wh.id} className="text-muted-foreground hover:text-foreground">
                  {testing === wh.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlayCircle className="w-4 h-4" strokeWidth={1.5} />}
                </button>
                <button onClick={() => setDeleteConfirmId(wh.id)} className="text-muted-foreground hover:text-destructive"><Trash2 className="w-4 h-4" strokeWidth={1.5} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Webhook Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Webhook" : "Add Webhook"}</DialogTitle>
            <DialogDescription>Configure the webhook endpoint and event subscriptions.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 max-h-[60vh] overflow-y-auto">
            <div><label className="text-xs text-muted-foreground mb-1 block">Title *</label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Match Notifications" /></div>
            <div><label className="text-xs text-muted-foreground mb-1 block">URL * (HTTPS)</label>
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/webhook" /></div>
            <div className="grid grid-cols-2 gap-4">
              <div><label className="text-xs text-muted-foreground mb-1 block">Method</label>
                <Select value={method} onValueChange={setMethod}><SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="POST">POST</SelectItem><SelectItem value="PUT">PUT</SelectItem></SelectContent></Select></div>
              <div><label className="text-xs text-muted-foreground mb-1 block">Status</label>
                <Select value={status} onValueChange={setStatus}><SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="active">Active</SelectItem><SelectItem value="paused">Paused</SelectItem></SelectContent></Select></div>
            </div>
            <div><label className="text-xs text-muted-foreground mb-1 block">Secret / Signing Token</label>
              <Input type="password" value={secretToken} onChange={(e) => setSecretToken(e.target.value)} placeholder="Optional signing secret" /></div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Event Subscriptions</label>
              <div className="flex flex-wrap gap-2 mt-1">
                {SYSTEM_EVENTS.map((ev) => (
                  <button key={ev} onClick={() => toggleEvent(ev)}
                    className={`text-[10px] px-2 py-1 rounded border transition-colors ${events.includes(ev) ? "bg-primary/20 text-primary border-primary/30" : "border-border text-muted-foreground hover:text-foreground"}`}>
                    {ev}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <button onClick={() => setDialogOpen(false)} className="px-4 py-2 text-sm border border-border rounded">Cancel</button>
            <button onClick={handleSave} disabled={saving} className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded disabled:opacity-50">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : editing ? "Update" : "Add"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm */}
      <Dialog open={!!deleteConfirmId} onOpenChange={() => setDeleteConfirmId(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Remove Webhook</DialogTitle><DialogDescription>This action cannot be undone.</DialogDescription></DialogHeader>
          <DialogFooter>
            <button onClick={() => setDeleteConfirmId(null)} className="px-4 py-2 text-sm border border-border rounded">Cancel</button>
            <button onClick={() => deleteConfirmId && handleDelete(deleteConfirmId)} className="px-4 py-2 text-sm bg-destructive text-destructive-foreground rounded">Remove</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ===================== API KEYS =====================

function ApiKeysSection() {
  // Keeping the existing mock data for now as API key management is a separate concern
  const [keys] = useState([
    { id: "key_1", name: "Production API", key: "sk_live_••••••••••••4x7n", created: "2025-01-15", lastUsed: "2 hours ago" },
    { id: "key_2", name: "Staging API", key: "sk_test_••••••••••••8m2p", created: "2025-01-20", lastUsed: "5 days ago" },
  ]);

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-2xl font-display text-foreground">API Keys</h2>
        <button className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
          <Plus className="w-4 h-4" strokeWidth={1.5} />Add API Key
        </button>
      </div>
      <div className="glass-card rounded overflow-hidden">
        {keys.map((k) => (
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
  );
}

// ===================== TOOLS =====================

const toolIconMap: Record<string, React.ElementType> = {
  web_search: Globe, email_send: Mail, calendar: Calendar, contacts: Phone,
  document_search: FileText, data_analysis: Database, webhook_trigger: Zap,
  http_request: Globe, knowledge_base: BookOpen, task_automation: Bell,
  slack_interact: Slack, teams_interact: MessageSquare, whatsapp_send: Phone,
  voice_engine: Volume2, face_recognition: Search,
};

function ToolsSection() {
  const [tools, setTools] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listTools();
      setTools(res.data || []);
    } catch (e: any) { toast.error(e.message); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleToggle = async (tool: any) => {
    setToggling(tool.id);
    try {
      await toggleTool(tool.id, !tool.enabled);
      setTools((prev) => prev.map((t) => t.id === tool.id ? { ...t, enabled: !t.enabled } : t));
      toast.success(`${tool.name} ${!tool.enabled ? "enabled" : "disabled"}`);
    } catch (e: any) { toast.error(e.message); }
    setToggling(null);
  };

  const categories = [...new Set(tools.map((t) => t.category))];

  return (
    <div>
      <h2 className="text-2xl font-display text-foreground mb-4">Tool Management</h2>
      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="space-y-6">
          {categories.map((cat) => (
            <div key={cat}>
              <p className="text-xs text-muted-foreground uppercase tracking-widest mb-2">{cat}</p>
              <div className="glass-card rounded overflow-hidden">
                {tools.filter((t) => t.category === cat).map((tool) => {
                  const Icon = toolIconMap[tool.code] || Settings2;
                  return (
                    <div key={tool.id} className="flex items-center justify-between px-6 py-4 border-b border-border/30 last:border-0">
                      <div className="flex items-center gap-4">
                        <Icon className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                        <div>
                          <p className="text-sm text-foreground">{tool.name}</p>
                          <p className="text-xs text-muted-foreground">{tool.description}</p>
                          {tool.requires_service && (
                            <p className="text-[10px] text-amber-500 mt-0.5">Requires: {tool.requires_service}</p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        {toggling === tool.id ? (
                          <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                        ) : (
                          <Switch checked={tool.enabled} onCheckedChange={() => handleToggle(tool)} />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===================== VOICE ENGINE =====================

function VoiceEngineSection() {
  const [config, setConfig] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [defaultVoice, setDefaultVoice] = useState("JBFqnCBsd6RMkjVDRZzb");
  const [model, setModel] = useState("eleven_multilingual_v2");
  const [stability, setStability] = useState("0.5");
  const [similarity, setSimilarity] = useState("0.75");
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingVoice, setTestingVoice] = useState(false);

  const VOICE_OPTIONS = [
    { id: "JBFqnCBsd6RMkjVDRZzb", name: "George" },
    { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah" },
    { id: "CwhRBWXzGAHq8TQ4Fs17", name: "Roger" },
    { id: "FGY2WhTYpPnrIDTdsKH5", name: "Laura" },
    { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel" },
    { id: "pFZP5JQG7iQjIQuC4Bku", name: "Lily" },
  ];

  const MODEL_OPTIONS = [
    { id: "eleven_multilingual_v2", name: "Multilingual v2 (Best Quality)" },
    { id: "eleven_turbo_v2_5", name: "Turbo v2.5 (Low Latency)" },
    { id: "eleven_turbo_v2", name: "Turbo v2 (Fast)" },
  ];

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getVoiceConfig();
      setConfig(res.data);
      if (res.data) {
        const c = res.data.config_json || {};
        setApiKey(c.api_key || "");
        setDefaultVoice(c.default_voice || "JBFqnCBsd6RMkjVDRZzb");
        setModel(c.model || "eleven_multilingual_v2");
        setStability(String(c.stability ?? "0.5"));
        setSimilarity(String(c.similarity ?? "0.75"));
        setEnabled(res.data.enabled);
      }
    } catch (e: any) { toast.error(e.message); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const openEdit = () => {
    if (config) {
      const c = config.config_json || {};
      setApiKey(c.api_key || "");
      setDefaultVoice(c.default_voice || "JBFqnCBsd6RMkjVDRZzb");
      setModel(c.model || "eleven_multilingual_v2");
      setStability(String(c.stability ?? "0.5"));
      setSimilarity(String(c.similarity ?? "0.75"));
      setEnabled(config.enabled);
    }
    setDialogOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await upsertVoiceConfig({
        id: config?.id,
        provider_code: "elevenlabs",
        enabled,
        active: enabled,
        config_json: {
          api_key: apiKey,
          default_voice: defaultVoice,
          model,
          stability: parseFloat(stability) || 0.5,
          similarity: parseFloat(similarity) || 0.75,
        },
      });
      toast.success("Voice configuration saved");
      setDialogOpen(false);
      load();
    } catch (e: any) { toast.error(e.message); }
    setSaving(false);
  };

  const handleTest = async () => {
    if (!config?.id) return;
    setTestingVoice(true);
    try {
      const res = await testVoice(config.id);
      toast.success(res.message || "Voice test successful");
    } catch (e: any) { toast.error(e.message); }
    setTestingVoice(false);
  };

  const handleRemove = async () => {
    if (!config?.id) return;
    try {
      await deleteVoiceConfig(config.id);
      toast.success("Voice configuration removed");
      setConfig(null);
      load();
    } catch (e: any) { toast.error(e.message); }
  };

  return (
    <div>
      <h2 className="text-2xl font-display text-foreground mb-4">Voice Engine</h2>
      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
      ) : !config ? (
        <div className="glass-card rounded p-8 text-center space-y-3">
          <Volume2 className="w-8 h-8 text-muted-foreground mx-auto" strokeWidth={1.5} />
          <p className="text-sm text-muted-foreground">No voice engine configured.</p>
          <button onClick={() => setDialogOpen(true)} className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90">
            Configure ElevenLabs
          </button>
        </div>
      ) : (
        <div className="glass-card rounded p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Volume2 className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />
              <div>
                <p className="text-sm text-foreground font-medium">ElevenLabs</p>
                <p className="text-xs text-muted-foreground">
                  Voice: {VOICE_OPTIONS.find((v) => v.id === (config.config_json as any)?.default_voice)?.name || "Custom"} ·
                  Model: {MODEL_OPTIONS.find((m) => m.id === (config.config_json as any)?.model)?.name || (config.config_json as any)?.model}
                </p>
              </div>
            </div>
            <span className={`text-[10px] px-2 py-0.5 rounded ${config.enabled ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
              {config.enabled ? "enabled" : "disabled"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={openEdit} className="text-xs text-primary hover:opacity-80"><Pencil className="w-3 h-3 inline mr-1" />Edit</button>
            <button onClick={handleTest} disabled={testingVoice} className="text-xs text-primary hover:opacity-80">
              {testingVoice ? <Loader2 className="w-3 h-3 inline mr-1 animate-spin" /> : <PlayCircle className="w-3 h-3 inline mr-1" />}Test
            </button>
            <button onClick={handleRemove} className="text-xs text-destructive hover:opacity-80"><Trash2 className="w-3 h-3 inline mr-1" />Remove</button>
          </div>
        </div>
      )}

      {/* Voice Config Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{config ? "Edit Voice Configuration" : "Configure ElevenLabs"}</DialogTitle>
            <DialogDescription>Set up your ElevenLabs voice engine credentials and preferences.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 max-h-[60vh] overflow-y-auto">
            <div><label className="text-xs text-muted-foreground mb-1 block">API Key *</label>
              <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="xi-xxxxxxxx" /></div>
            <div><label className="text-xs text-muted-foreground mb-1 block">Default Voice</label>
              <Select value={defaultVoice} onValueChange={setDefaultVoice}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{VOICE_OPTIONS.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent></Select></div>
            <div><label className="text-xs text-muted-foreground mb-1 block">Model</label>
              <Select value={model} onValueChange={setModel}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{MODEL_OPTIONS.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="grid grid-cols-2 gap-4">
              <div><label className="text-xs text-muted-foreground mb-1 block">Stability (0-1)</label>
                <Input type="number" step="0.05" min="0" max="1" value={stability} onChange={(e) => setStability(e.target.value)} /></div>
              <div><label className="text-xs text-muted-foreground mb-1 block">Similarity (0-1)</label>
                <Input type="number" step="0.05" min="0" max="1" value={similarity} onChange={(e) => setSimilarity(e.target.value)} /></div>
            </div>
            <div className="flex items-center gap-3">
              <Switch checked={enabled} onCheckedChange={setEnabled} />
              <span className="text-sm text-foreground">Enable voice engine</span>
            </div>
          </div>
          <DialogFooter>
            <button onClick={() => setDialogOpen(false)} className="px-4 py-2 text-sm border border-border rounded">Cancel</button>
            <button onClick={handleSave} disabled={saving} className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded disabled:opacity-50">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ===================== MAIN PAGE =====================

const Integrations = () => {
  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Integrations</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">API keys, webhooks, external services, tools & voice engine</p>
      </div>
      <ApiKeysSection />
      <ExternalServicesSection />
      <WebhooksSection />
      <ToolsSection />
      <VoiceEngineSection />
    </div>
  );
};

export default Integrations;
