import { ModuleGate } from "@/components/ModuleGate";

export default function SitesPage() {
  return (
    <ModuleGate module="multi_site" permission="view_cameras">
      <div />
    </ModuleGate>
  );
}
