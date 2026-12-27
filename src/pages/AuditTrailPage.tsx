import { ModuleGate } from "@/components/ModuleGate";

export default function AuditTrailPage() {
  return (
    <ModuleGate module="audit" permission="view_audit">
      <div />
    </ModuleGate>
  );
}
