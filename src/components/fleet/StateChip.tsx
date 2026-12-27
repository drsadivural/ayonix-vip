import { CheckCircle2, CircleHelp, CircleOff, TriangleAlert, WifiOff, XCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CheckState, DeviceState } from "./data";
import { STATE_CHIP } from "./present";
import { useFleetText } from "./strings";

const ICON: Record<DeviceState | CheckState, LucideIcon> = {
  healthy: CheckCircle2, ok: CheckCircle2, warning: TriangleAlert, critical: XCircle,
  offline: WifiOff, never: CircleHelp, disabled: CircleOff, unknown: CircleHelp,
};

/** A state in colour, icon and word: never colour alone. */
export function StateChip({ state }: { state: DeviceState | CheckState }) {
  const { text } = useFleetText();
  const Icon = ICON[state];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium", STATE_CHIP[state])} data-state-chip={state}>
      <Icon className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />{text(`state.${state}`)}
    </span>
  );
}
