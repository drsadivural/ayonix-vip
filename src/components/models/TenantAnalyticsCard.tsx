import { memo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Activity, Camera, Users, TrendingUp, AlertCircle } from "lucide-react";

interface TenantAnalyticsCardProps {
  snapshot: {
    id: string;
    metrics_json: {
      enrollment?: {
        person_count: number;
        image_count: number;
        avg_quality_score: number;
        sources: Record<string, number>;
      };
      verification?: {
        total_events: number;
        matched: number;
        unmatched: number;
        match_rate: number;
        avg_confidence: number;
        confidence_distribution: {
          high: number;
          medium: number;
          low: number;
        };
      };
      cameras?: {
        total: number;
        types: Record<string, number>;
      };
      signals?: {
        use_case_indicators: Record<string, boolean>;
      };
    };
    snapshot_period_start: string;
    snapshot_period_end: string;
    created_at: string;
  } | null;
}

const TenantAnalyticsCard = memo(({ snapshot }: TenantAnalyticsCardProps) => {
  if (!snapshot) {
    return (
      <Card className="p-6 border-dashed">
        <div className="text-center text-muted-foreground">
          <AlertCircle className="w-12 h-12 mx-auto mb-2 opacity-50" />
          <p className="text-sm">No analytics snapshot available</p>
          <p className="text-xs mt-1">Click "Analyze Tenant" to generate performance metrics</p>
        </div>
      </Card>
    );
  }

  const metrics = snapshot.metrics_json;
  const enrollment = metrics.enrollment || {
    person_count: 0,
    image_count: 0,
    avg_quality_score: 0,
    sources: {},
  };
  const verification = metrics.verification || {
    total_events: 0,
    matched: 0,
    unmatched: 0,
    match_rate: 0,
    avg_confidence: 0,
    confidence_distribution: { high: 0, medium: 0, low: 0 },
  };
  const cameras = metrics.cameras || {
    total: 0,
    types: {},
  };
  const signals = metrics.signals?.use_case_indicators || {};

  const periodStart = new Date(snapshot.snapshot_period_start).toLocaleDateString();
  const periodEnd = new Date(snapshot.snapshot_period_end).toLocaleDateString();

  return (
    <Card className="p-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-medium">Analytics Snapshot</h3>
        <Badge variant="outline" className="text-xs">
          {periodStart} - {periodEnd}
        </Badge>
      </div>

      <div className="grid grid-cols-4 gap-4 mb-6">
        <div className="flex items-start gap-3">
          <Users className="w-5 h-5 text-primary mt-0.5" />
          <div>
            <p className="text-2xl font-bold">{enrollment.person_count || 0}</p>
            <p className="text-xs text-muted-foreground">Enrolled Persons</p>
            <p className="text-xs mt-1">
              {enrollment.image_count || 0} images, {((enrollment.avg_quality_score || 0) * 100).toFixed(0)}% avg quality
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <Activity className="w-5 h-5 text-success mt-0.5" />
          <div>
            <p className="text-2xl font-bold">{verification.total_events || 0}</p>
            <p className="text-xs text-muted-foreground">Verification Events</p>
            <p className="text-xs mt-1">
              {((verification.match_rate || 0) * 100).toFixed(1)}% match rate
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <TrendingUp className="w-5 h-5 text-warning mt-0.5" />
          <div>
            <p className="text-2xl font-bold">{((verification.avg_confidence || 0) * 100).toFixed(0)}%</p>
            <p className="text-xs text-muted-foreground">Avg Confidence</p>
            <div className="flex gap-1 mt-1">
              <Badge variant="outline" className="text-xs px-1 py-0">
                H:{verification.confidence_distribution?.high || 0}
              </Badge>
              <Badge variant="outline" className="text-xs px-1 py-0">
                M:{verification.confidence_distribution?.medium || 0}
              </Badge>
              <Badge variant="outline" className="text-xs px-1 py-0">
                L:{verification.confidence_distribution?.low || 0}
              </Badge>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <Camera className="w-5 h-5 text-info mt-0.5" />
          <div>
            <p className="text-2xl font-bold">{cameras.total || 0}</p>
            <p className="text-xs text-muted-foreground">Active Cameras</p>
            <p className="text-xs mt-1">
              {Object.entries(cameras.types || {}).map(([k, v]) => `${k}:${v}`).join(", ")}
            </p>
          </div>
        </div>
      </div>

      <div>
        <h4 className="text-sm font-medium mb-2">Detected Signals</h4>
        <div className="flex flex-wrap gap-2">
          {signals.high_quality_controlled && (
            <Badge variant="secondary" className="text-xs">
              High Quality Controlled Environment
            </Badge>
          )}
          {signals.surveillance_outdoor && (
            <Badge variant="secondary" className="text-xs">
              Surveillance / Outdoor Pattern
            </Badge>
          )}
          {signals.low_light_conditions && (
            <Badge variant="secondary" className="text-xs">
              Low Light Conditions Detected
            </Badge>
          )}
          {signals.high_volume && (
            <Badge variant="secondary" className="text-xs">
              High Event Volume
            </Badge>
          )}
          {Object.values(signals).every(v => !v) && (
            <p className="text-xs text-muted-foreground">No specific operational patterns detected yet</p>
          )}
        </div>
      </div>
    </Card>
  );
});

TenantAnalyticsCard.displayName = "TenantAnalyticsCard";

export default TenantAnalyticsCard;
