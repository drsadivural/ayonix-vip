import { memo } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";

interface TenantProfileFormProps {
  profile: {
    use_case: string;
    environment_type: string;
    camera_profile_json: Record<string, any>;
    assignment_mode: string;
    notes: string;
  };
  onChange: (updates: Partial<TenantProfileFormProps["profile"]>) => void;
  disabled?: boolean;
}

const TenantProfileForm = memo(({ profile, onChange, disabled }: TenantProfileFormProps) => {
  const cameraProfile = profile.camera_profile_json || {};

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label htmlFor="use-case">Use Case</Label>
          <Select
            value={profile.use_case}
            onValueChange={(value) => onChange({ use_case: value })}
            disabled={disabled}
          >
            <SelectTrigger id="use-case">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="access_control">Access Control</SelectItem>
              <SelectItem value="city_surveillance">City Surveillance</SelectItem>
              <SelectItem value="indoor_monitoring">Indoor Monitoring</SelectItem>
              <SelectItem value="outdoor_monitoring">Outdoor Monitoring</SelectItem>
              <SelectItem value="other">Other/Custom</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <Label htmlFor="environment">Environment</Label>
          <Select
            value={profile.environment_type}
            onValueChange={(value) => onChange({ environment_type: value })}
            disabled={disabled}
          >
            <SelectTrigger id="environment">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="indoor">Indoor</SelectItem>
              <SelectItem value="outdoor">Outdoor</SelectItem>
              <SelectItem value="mixed">Mixed</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <Label htmlFor="camera-type">Primary Camera Type</Label>
          <Select
            value={cameraProfile.primary_type || ""}
            onValueChange={(value) => onChange({
              camera_profile_json: { ...cameraProfile, primary_type: value }
            })}
            disabled={disabled}
          >
            <SelectTrigger id="camera-type">
              <SelectValue placeholder="Select type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="webcam">Webcam</SelectItem>
              <SelectItem value="cctv">CCTV</SelectItem>
              <SelectItem value="ip_camera">IP Camera</SelectItem>
              <SelectItem value="vms">VMS-integrated</SelectItem>
              <SelectItem value="edge">Edge Camera</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <Label htmlFor="lighting">Lighting Variability</Label>
          <Select
            value={cameraProfile.lighting || ""}
            onValueChange={(value) => onChange({
              camera_profile_json: { ...cameraProfile, lighting: value }
            })}
            disabled={disabled}
          >
            <SelectTrigger id="lighting">
              <SelectValue placeholder="Select level" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="controlled">Controlled</SelectItem>
              <SelectItem value="variable">Variable</SelectItem>
              <SelectItem value="low_light">Low Light</SelectItem>
              <SelectItem value="extreme">Extreme Variation</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <Label htmlFor="motion">Motion Conditions</Label>
          <Select
            value={cameraProfile.motion || ""}
            onValueChange={(value) => onChange({
              camera_profile_json: { ...cameraProfile, motion: value }
            })}
            disabled={disabled}
          >
            <SelectTrigger id="motion">
              <SelectValue placeholder="Select level" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="static">Static/Controlled</SelectItem>
              <SelectItem value="moderate">Moderate Motion</SelectItem>
              <SelectItem value="high">High Motion</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div>
        <Label htmlFor="resolution">Typical Resolution Range</Label>
        <Input
          id="resolution"
          placeholder="e.g., 720p-1080p"
          value={cameraProfile.resolution_range || ""}
          onChange={(e) => onChange({
            camera_profile_json: { ...cameraProfile, resolution_range: e.target.value }
          })}
          disabled={disabled}
        />
      </div>

      <div>
        <Label htmlFor="distance">Expected Subject Distance</Label>
        <Input
          id="distance"
          placeholder="e.g., 0.5-2m for access control, 5-20m for surveillance"
          value={cameraProfile.subject_distance || ""}
          onChange={(e) => onChange({
            camera_profile_json: { ...cameraProfile, subject_distance: e.target.value }
          })}
          disabled={disabled}
        />
      </div>

      <div>
        <Label htmlFor="assignment-mode">Assignment Mode</Label>
        <Select
          value={profile.assignment_mode}
          onValueChange={(value) => onChange({ assignment_mode: value })}
          disabled={disabled}
        >
          <SelectTrigger id="assignment-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual_only">Manual Only</SelectItem>
            <SelectItem value="llm_recommendation_only">LLM Recommendation Only</SelectItem>
            <SelectItem value="llm_recommendation_with_manual_approval">
              LLM Recommendation + Manual Approval (Default)
            </SelectItem>
            <SelectItem value="llm_auto_assign_with_manual_override">
              LLM Auto-Assign + Manual Override
            </SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground mt-1">
          {profile.assignment_mode === "llm_auto_assign_with_manual_override" &&
            "⚠️ Auto-assignment will activate models automatically. Manual override always available."}
        </p>
      </div>

      <div>
        <Label htmlFor="notes">Notes</Label>
        <Textarea
          id="notes"
          placeholder="Additional operational context, constraints, or requirements..."
          value={profile.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
          disabled={disabled}
          rows={3}
        />
      </div>
    </div>
  );
});

TenantProfileForm.displayName = "TenantProfileForm";

export default TenantProfileForm;
