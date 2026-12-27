import { ModuleGate } from "@/components/ModuleGate";

export default function InvestigationPage() {
  return (
    <ModuleGate module="investigation" permission="biometric_search">
      <div />
    </ModuleGate>
  );
}
