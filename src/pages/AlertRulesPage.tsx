import { ModuleGate } from "@/components/ModuleGate";

export default function AlertRulesPage() {
  return (
    <ModuleGate module="alert_rules" permission="manage_alert_rules">
      <div />
    </ModuleGate>
  );
}
