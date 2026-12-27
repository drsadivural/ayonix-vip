import { ModuleGate } from "@/components/ModuleGate";

export default function IncidentsPage() {
  return (
    <ModuleGate module="incidents" permission="view_incidents">
      <div />
    </ModuleGate>
  );
}
