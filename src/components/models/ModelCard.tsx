import { memo } from "react";
import {
  Box, Check, ArrowRight, RefreshCw, Trash2, Pencil, Wifi, WifiOff,
  Brain, Eye, Users, Smile, Baby, Globe2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export interface ModelRow {
  id: string;
  model_name: string;
  version: string;
  category: string;
  provider_type: string | null;
  model_work_type: string | null;
  task_type: string;
  source_mode: string;
  architecture: string;
  embedding_dim: number;
  training_dataset: string;
  description: string;
  artifact_url: string | null;
  artifact_path: string;
  artifact_filename: string | null;
  config_json: any;
  status: string;
  validation_status: string;
  metrics: any;
  metadata: any;
  tenant_id: string | null;
  created_at: string;
  assignments?: any[];
  has_secrets?: boolean;
}

const statusStyles: Record<string, string> = {
  active: "bg-success/20 text-success",
  available: "bg-primary/20 text-primary",
  deprecated: "bg-muted text-muted-foreground",
};

const validationStyles: Record<string, string> = {
  validated: "bg-success/20 text-success",
  pending: "bg-warning/20 text-warning",
  failed: "bg-destructive/20 text-destructive",
  unreachable: "bg-destructive/20 text-destructive",
};

const workTypeLabels: Record<string, { label: string; icon: any }> = {
  fd: { label: "Face Detection", icon: Eye },
  fr: { label: "Face Recognition", icon: Users },
  tracker: { label: "Face Tracking", icon: RefreshCw },
  expression: { label: "Expression", icon: Smile },
  gender_age: { label: "Gender/Age", icon: Baby },
  race: { label: "Race Analysis", icon: Globe2 },
  illumination: { label: "Illumination", icon: Eye },
  mask: { label: "Mask Detection", icon: Eye },
};

export { workTypeLabels };

const providerLabels: Record<string, string> = {
  ollama: "Ollama",
  deepseek: "DeepSeek",
  openai: "OpenAI",
  gemini: "Gemini",
  kimi: "Kimi",
  anthropic: "Anthropic",
  qwen: "Qwen",
};

interface Props {
  model: ModelRow;
  isActive: boolean;
  isAdmin: boolean;
  index: number;
  onActivate: (m: ModelRow) => void;
  onEdit: (m: ModelRow) => void;
  onRemove: (m: ModelRow) => void;
  onTest?: (m: ModelRow) => void;
}

const ModelCard = memo(({ model, isActive, isAdmin, index, onActivate, onEdit, onRemove, onTest }: Props) => {
  const isFace = model.category === "face";
  const isLlm = model.category === "llm";
  const workType = model.model_work_type ? workTypeLabels[model.model_work_type] : null;
  const WorkIcon = workType?.icon || (isLlm ? Brain : Box);

  return (
    <div
      className="glass-card rounded p-6 opacity-0 animate-fade-in"
      style={{ animationDelay: `${index * 60}ms` }}
    >
      <div className="flex items-start justify-between">
        <div className="flex items-start gap-4">
          <div className="w-10 h-10 rounded bg-surface-elevated flex items-center justify-center">
            <WorkIcon className="w-5 h-5 text-muted-foreground" strokeWidth={1} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-lg font-display text-foreground">{model.model_name}</p>
              <span className="text-xs font-mono text-muted-foreground">v{model.version}</span>
              <Badge variant="outline" className="text-[10px] uppercase">
                {isFace ? "Face" : "LLM"}
              </Badge>
              {isFace && workType && (
                <Badge variant="secondary" className="text-[10px]">{workType.label}</Badge>
              )}
              {isLlm && model.provider_type && (
                <Badge variant="secondary" className="text-[10px]">
                  {providerLabels[model.provider_type] || model.provider_type}
                </Badge>
              )}
              <span className={`text-[10px] px-2 py-0.5 rounded uppercase tracking-widest ${statusStyles[model.status] || statusStyles.available}`}>
                {model.status}
              </span>
              <span className={`text-[10px] px-2 py-0.5 rounded uppercase tracking-widest ${validationStyles[model.validation_status] || validationStyles.pending}`}>
                {model.validation_status}
              </span>
              {isActive && (
                <span className="text-[10px] px-2 py-0.5 rounded uppercase tracking-widest bg-success/20 text-success flex items-center gap-1">
                  <Check className="w-3 h-3" /> In Use
                </span>
              )}
            </div>
            <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground flex-wrap">
              {isFace && <span>{model.architecture || "N/A"}</span>}
              {isFace && model.embedding_dim > 0 && <span>{model.embedding_dim}d</span>}
              {isFace && model.training_dataset && <span>{model.training_dataset}</span>}
              {isLlm && model.config_json?.model_code && (
                <span className="font-mono">{model.config_json.model_code}</span>
              )}
              <span className="flex items-center gap-1">
                {model.source_mode === "online" || model.source_mode === "api" ? (
                  <><Wifi className="w-3 h-3" /> {model.source_mode}</>
                ) : (
                  <><WifiOff className="w-3 h-3" /> {model.source_mode}</>
                )}
              </span>
              {model.tenant_id ? (
                <span className="text-warning">tenant-scoped</span>
              ) : (
                <span>global</span>
              )}
            </div>
            {model.description && (
              <p className="text-xs text-muted-foreground mt-2 max-w-lg">{model.description}</p>
            )}
          </div>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          <p>{new Date(model.created_at).toLocaleDateString()}</p>
          {model.has_secrets && <p className="text-success mt-1">🔑 API key set</p>}
        </div>
      </div>

      {/* Benchmark metrics for face models */}
      {isFace && model.metrics && (model.metrics.lfw || model.metrics.cfpFp || model.metrics.ageDb) && (
        <div className="grid grid-cols-3 gap-4 mt-5">
          {[
            { label: "LFW Accuracy", value: model.metrics?.lfw },
            { label: "CFP-FP Accuracy", value: model.metrics?.cfpFp },
            { label: "AgeDB-30 Accuracy", value: model.metrics?.ageDb },
          ].map(metric => (
            <div key={metric.label} className="p-3 bg-surface rounded">
              <p className="text-xs text-muted-foreground">{metric.label}</p>
              <p className="text-xl font-display text-foreground mt-1">
                {metric.value ? `${metric.value}%` : "—"}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Actions */}
      {isAdmin && (
        <div className="flex items-center gap-2 mt-5 flex-wrap">
          {!isActive && model.status !== "deprecated" && model.validation_status !== "failed" && (
            <Button size="sm" onClick={() => onActivate(model)}>
              <ArrowRight className="w-4 h-4 mr-1" />Activate
            </Button>
          )}
          {isLlm && onTest && (
            <Button size="sm" variant="outline" onClick={() => onTest(model)}>
              <Wifi className="w-4 h-4 mr-1" />Test Connection
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onEdit(model)}>
            <Pencil className="w-4 h-4 mr-1" />Edit
          </Button>
          {!isActive && (
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => onRemove(model)}>
              <Trash2 className="w-4 h-4 mr-1" />Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

ModelCard.displayName = "ModelCard";
export default ModelCard;
