import { memo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sparkles, CheckCircle2, AlertTriangle, Info } from "lucide-react";

interface RecommendationResultCardProps {
  recommendation: {
    id: string;
    recommendation_json: Record<string, {
      model_id: string;
      confidence: number;
      reasoning: string;
      signals: string[];
      warnings: string[];
    }>;
    summary: string;
    confidence_score: number;
    auto_assign_eligible: boolean;
    status: string;
    created_at: string;
  } | null;
  onApply: () => void;
  applying: boolean;
}

const workTypeLabels: Record<string, string> = {
  fd: "Face Detection",
  fr: "Face Recognition",
  tracker: "Face Tracker",
  expression: "Expression Analysis",
  gender_age: "Gender/Age Estimation",
  race: "Race Analysis",
};

const RecommendationResultCard = memo(({ recommendation, onApply, applying }: RecommendationResultCardProps) => {
  if (!recommendation) {
    return (
      <Card className="p-6 border-dashed">
        <div className="text-center text-muted-foreground">
          <Sparkles className="w-12 h-12 mx-auto mb-2 opacity-50" />
          <p className="text-sm">No LLM recommendation available</p>
          <p className="text-xs mt-1">Click "Recommend Models" after generating analytics</p>
        </div>
      </Card>
    );
  }

  const recs = recommendation.recommendation_json || {};
  const confidencePercent = (recommendation.confidence_score * 100).toFixed(0);

  return (
    <Card className="p-6">
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-start gap-3">
          <Sparkles className="w-5 h-5 text-primary mt-0.5" />
          <div>
            <h3 className="font-medium">LLM Model Recommendations</h3>
            <p className="text-xs text-muted-foreground mt-1">{recommendation.summary}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={recommendation.confidence_score >= 0.8 ? "default" : "secondary"}>
            {confidencePercent}% Confidence
          </Badge>
          {recommendation.auto_assign_eligible && (
            <Badge variant="outline" className="text-xs">
              Auto-assign Eligible
            </Badge>
          )}
        </div>
      </div>

      <div className="space-y-4 mb-4">
        {Object.entries(recs).map(([workType, rec]) => (
          <div key={workType} className="border rounded p-3">
            <div className="flex items-start justify-between mb-2">
              <div>
                <h4 className="text-sm font-medium">{workTypeLabels[workType] || workType.toUpperCase()}</h4>
                <p className="text-xs text-muted-foreground">Model ID: {rec.model_id}</p>
              </div>
              <Badge variant={rec.confidence >= 0.8 ? "default" : "secondary"} className="text-xs">
                {(rec.confidence * 100).toFixed(0)}%
              </Badge>
            </div>

            <p className="text-sm mb-2">{rec.reasoning}</p>

            {rec.signals && rec.signals.length > 0 && (
              <div className="flex items-start gap-2 mb-2">
                <Info className="w-4 h-4 text-info mt-0.5 flex-shrink-0" />
                <div className="flex flex-wrap gap-1">
                  {rec.signals.map((signal, i) => (
                    <Badge key={i} variant="outline" className="text-xs">
                      {signal}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {rec.warnings && rec.warnings.length > 0 && (
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-warning mt-0.5 flex-shrink-0" />
                <div className="text-xs text-muted-foreground">
                  {rec.warnings.join("; ")}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {recommendation.status === "pending" && (
        <div className="flex gap-2">
          <Button onClick={onApply} disabled={applying} className="flex-1">
            <CheckCircle2 className="w-4 h-4 mr-2" />
            {applying ? "Applying..." : "Apply Recommendations"}
          </Button>
        </div>
      )}

      {recommendation.status === "applied" && (
        <div className="bg-success/10 border border-success/20 rounded p-3 text-sm text-success">
          <CheckCircle2 className="w-4 h-4 inline mr-2" />
          Recommendations applied successfully
        </div>
      )}
    </Card>
  );
});

RecommendationResultCard.displayName = "RecommendationResultCard";

export default RecommendationResultCard;
