/**
 * A tile's compact status icons: face detection, feature extraction, face
 * recognition and recording. Green when working, gray when off, amber when
 * set up but unable to work now. Each says what it is to a pointer and to a
 * screen reader; none carries a label on the tile.
 */
import { memo } from "react";
import { ScanFace, Fingerprint, UserCheck, Disc } from "lucide-react";
import type { FunctionState, TileFunctions } from "@/lib/liveLayout";
import { useLiveText, type LiveTextKey } from "./strings";

const ICONS = [
  { key: "detection", icon: ScanFace },
  { key: "extraction", icon: Fingerprint },
  { key: "recognition", icon: UserCheck },
  { key: "recording", icon: Disc },
] as const;

const TONE: Record<"light" | "dark", Record<FunctionState, string>> = {
  light: { on: "text-[hsl(var(--success))]", off: "text-muted-foreground/40", unavailable: "text-amber-600 dark:text-amber-400" },
  dark: { on: "text-emerald-400", off: "text-white/30", unavailable: "text-amber-400" },
};

interface Props {
  functions: TileFunctions;
  /** Nobody is enrolled: says why recognition is unavailable. */
  noEnrolled?: boolean;
  /** dark: drawn over the picture. light: drawn on the console's surface. */
  tone?: "light" | "dark";
  size?: "sm" | "xs";
}

export const FunctionIcons = memo(function FunctionIcons({ functions, noEnrolled = false, tone = "light", size = "sm" }: Props) {
  const text = useLiveText();
  const box = size === "sm" ? "w-4 h-4" : "w-3 h-3";
  return (
    <span className="inline-flex items-center gap-1 flex-shrink-0" data-testid="tile-functions">
      {ICONS.map(({ key, icon: Icon }) => {
        const state = functions[key];
        const fn = text(`fn.${key}` as LiveTextKey);
        const title =
          key === "recognition" && state === "unavailable" && noEnrolled ? text("fn.noEnrolled", { fn })
          : key === "recording" && state === "off" ? text("fn.notRecorded", { fn })
          : text("fn.title", { fn, state: text(`state.${state}` as LiveTextKey) });
        return (
          <span key={key} role="img" aria-label={title} title={title} data-function={key} data-state={state} className={TONE[tone][state]}>
            <Icon className={box} strokeWidth={1.75} aria-hidden="true" />
          </span>
        );
      })}
    </span>
  );
});
