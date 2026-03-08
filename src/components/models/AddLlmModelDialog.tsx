import { useState, useCallback, memo } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { StableInputField } from "@/components/StableInputField";
import { Wifi, Loader2 } from "lucide-react";

const PROVIDERS = [
  { value: "ollama", label: "Ollama", needsKey: false, defaultUrl: "http://localhost:11434" },
  { value: "deepseek", label: "DeepSeek", needsKey: true, defaultUrl: "https://api.deepseek.com" },
  { value: "openai", label: "OpenAI", needsKey: true, defaultUrl: "https://api.openai.com" },
  { value: "gemini", label: "Gemini", needsKey: true, defaultUrl: "" },
  { value: "kimi", label: "Kimi", needsKey: true, defaultUrl: "https://api.moonshot.cn" },
  { value: "anthropic", label: "Anthropic", needsKey: true, defaultUrl: "https://api.anthropic.com" },
  { value: "qwen", label: "Qwen", needsKey: true, defaultUrl: "https://dashscope.aliyuncs.com/compatible-mode" },
];

const POPULAR_MODELS: Record<string, string[]> = {
  ollama: ["llama3.1", "llama3.2", "mistral", "codellama", "gemma2", "qwen2.5"],
  deepseek: ["deepseek-chat", "deepseek-coder", "deepseek-reasoner"],
  openai: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo", "o1", "o1-mini"],
  gemini: ["gemini-2.0-flash", "gemini-1.5-pro", "gemini-1.5-flash"],
  kimi: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k"],
  anthropic: ["claude-3-5-sonnet-20241022", "claude-3-5-haiku-20241022", "claude-3-opus-20240229"],
  qwen: ["qwen-turbo", "qwen-plus", "qwen-max", "qwen-long"],
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

const AddLlmModelDialog = memo(({ open, onOpenChange, onSuccess }: Props) => {
  const [provider, setProvider] = useState("");
  const [modelName, setModelName] = useState("");
  const [modelCode, setModelCode] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [orgId, setOrgId] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; latency_ms?: number } | null>(null);

  const providerConfig = PROVIDERS.find(p => p.value === provider);

  const resetForm = useCallback(() => {
    setProvider("");
    setModelName("");
    setModelCode("");
    setBaseUrl("");
    setApiKey("");
    setOrgId("");
    setDescription("");
    setTestResult(null);
  }, []);

  const handleProviderChange = useCallback((v: string) => {
    setProvider(v);
    const p = PROVIDERS.find(pp => pp.value === v);
    if (p?.defaultUrl) setBaseUrl(p.defaultUrl);
    else setBaseUrl("");
    setModelCode("");
    setModelName("");
    setTestResult(null);
  }, []);

  const handleTest = useCallback(async () => {
    if (!provider) return;
    setTesting(true);
    setTestResult(null);

    try {
      // First save temporarily to test
      const { data: saveData, error: saveError } = await supabase.functions.invoke("model-management", {
        body: {
          action: "add_llm_model",
          model_name: modelName.trim() || `${provider}-test`,
          provider_type: provider,
          model_code: modelCode.trim(),
          base_url: baseUrl.trim(),
          api_key: apiKey.trim() || undefined,
          description: "Test connection",
        },
      });

      if (saveError || saveData?.error) {
        setTestResult({ ok: false, message: saveError?.message || saveData?.error });
        setTesting(false);
        return;
      }

      const modelId = saveData?.model?.id;
      if (!modelId) {
        setTestResult({ ok: false, message: "Failed to create test model" });
        setTesting(false);
        return;
      }

      // Test connection
      const { data: testData } = await supabase.functions.invoke("model-management", {
        body: { action: "test_llm", model_id: modelId },
      });

      setTestResult(testData || { ok: false, message: "No response" });

      // Remove test model
      await supabase.functions.invoke("model-management", {
        body: { action: "remove_model", model_id: modelId },
      });
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message });
    }
    setTesting(false);
  }, [provider, modelName, modelCode, baseUrl, apiKey]);

  const handleSubmit = useCallback(async () => {
    if (!provider) {
      toast({ title: "Error", description: "Select a provider", variant: "destructive" });
      return;
    }
    if (!modelName.trim()) {
      toast({ title: "Error", description: "Display name is required", variant: "destructive" });
      return;
    }
    if (providerConfig?.needsKey && !apiKey.trim()) {
      toast({ title: "Error", description: "API key is required for this provider", variant: "destructive" });
      return;
    }

    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: {
          action: "add_llm_model",
          model_name: modelName.trim(),
          provider_type: provider,
          model_code: modelCode.trim() || undefined,
          base_url: baseUrl.trim() || undefined,
          api_key: apiKey.trim() || undefined,
          organization_id: orgId.trim() || undefined,
          description: description.trim() || undefined,
        },
      });

      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "LLM model added", description: `${modelName} registered successfully.` });
        resetForm();
        onOpenChange(false);
        onSuccess();
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  }, [provider, modelName, modelCode, baseUrl, apiKey, orgId, description, providerConfig, resetForm, onOpenChange, onSuccess]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) resetForm(); onOpenChange(o); }}>
      <DialogContent className="bg-card border-border max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Add LLM Provider</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Provider */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Provider *</Label>
            <Select value={provider} onValueChange={handleProviderChange}>
              <SelectTrigger className="bg-background border-border">
                <SelectValue placeholder="Select provider" />
              </SelectTrigger>
              <SelectContent>
                {PROVIDERS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {provider && (
            <>
              {/* Display Name */}
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Display Name *</Label>
                <StableInputField
                  value={modelName}
                  onChange={setModelName}
                  placeholder={`e.g. My ${providerConfig?.label} Config`}
                />
              </div>

              {/* Model Code */}
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Model Name / ID</Label>
                {POPULAR_MODELS[provider]?.length ? (
                  <Select value={modelCode} onValueChange={setModelCode}>
                    <SelectTrigger className="bg-background border-border">
                      <SelectValue placeholder="Select or type model" />
                    </SelectTrigger>
                    <SelectContent>
                      {POPULAR_MODELS[provider].map((m) => (
                        <SelectItem key={m} value={m}>{m}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <StableInputField value={modelCode} onChange={setModelCode} placeholder="Model identifier" />
                )}
                <StableInputField
                  value={modelCode}
                  onChange={setModelCode}
                  placeholder="Or enter custom model name"
                  className="mt-1"
                />
              </div>

              {/* Base URL */}
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Base URL / Endpoint</Label>
                <StableInputField
                  value={baseUrl}
                  onChange={setBaseUrl}
                  placeholder={providerConfig?.defaultUrl || "https://api.example.com"}
                />
              </div>

              {/* API Key */}
              {providerConfig?.needsKey && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">API Key *</Label>
                  <StableInputField
                    value={apiKey}
                    onChange={setApiKey}
                    placeholder="sk-..."
                    type="password"
                  />
                  <p className="text-xs text-muted-foreground">
                    Stored securely. Will be masked after save.
                  </p>
                </div>
              )}

              {/* Organization ID (OpenAI) */}
              {(provider === "openai") && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Organization / Project ID</Label>
                  <StableInputField value={orgId} onChange={setOrgId} placeholder="org-..." />
                </div>
              )}

              {/* Description */}
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Description</Label>
                <StableInputField value={description} onChange={setDescription} placeholder="Optional" />
              </div>

              {/* Test Connection */}
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleTest}
                  disabled={testing}
                >
                  {testing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Wifi className="w-4 h-4 mr-1" />}
                  Test Connection
                </Button>
                {testResult && (
                  <span className={`text-xs ${testResult.ok ? "text-success" : "text-destructive"}`}>
                    {testResult.message}
                    {testResult.latency_ms ? ` (${testResult.latency_ms}ms)` : ""}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => { resetForm(); onOpenChange(false); }}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={busy || !provider}>
            {busy ? "Adding…" : "Add LLM Provider"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

AddLlmModelDialog.displayName = "AddLlmModelDialog";
export default AddLlmModelDialog;
