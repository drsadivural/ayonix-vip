/**
 * The building blocks of a settings section: a card with a titled band, and
 * rows that switch or slide one setting.
 *
 * These live at module level on purpose. Defined inside the page, as they
 * were, each render made them new component types, so React remounted every
 * slider whenever a setting changed — and changing a setting is what dragging
 * one does: it moved a step and let go.
 */
import { useId, useState, type ReactNode } from "react";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { toast } from "@/components/ui/sonner";
import { useI18n } from "@/contexts/I18nContext";
import { useSettings, type AppSettings } from "@/stores/settingsStore";
import { cn } from "@/lib/utils";
import { useSettingsText } from "./strings";

export type ToggleKey = { [K in keyof AppSettings]: AppSettings[K] extends boolean ? K : never }[keyof AppSettings];
export type NumberKey = { [K in keyof AppSettings]: AppSettings[K] extends number ? K : never }[keyof AppSettings];

/** One setting the page shows. `label` is a translation key, or the label itself where it has none. */
export type Control =
  | { kind: "toggle"; key: ToggleKey; label: string; disabled?: (s: AppSettings) => boolean }
  | {
      kind: "slider"; key: NumberKey; label: string; min: number; max: number; step: number;
      /** After the number as it is (" fps", "%"), or a translation key for a word after a space. */
      unit?: string; unitKey?: string;
    };

/** A card of settings under a titled band, as the design draws its groups. */
export function SettingsPanel({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("overflow-hidden rounded-2xl border border-border bg-card shadow-sm", className)}>
      {title && (
        <h2 className="border-b border-border/70 bg-muted/40 px-6 py-3.5 font-body text-base font-semibold tracking-normal text-foreground">
          {title}
        </h2>
      )}
      <div className="divide-y divide-border/70">{children}</div>
    </section>
  );
}

function useSave() {
  const { updateSettings } = useSettings();
  const text = useSettingsText();
  return (patch: Partial<AppSettings>) => {
    updateSettings(patch);
    // One notice, replaced rather than stacked, however many changes are made.
    toast(text("saved"), { id: "settings-saved", duration: 1200 });
  };
}

function ToggleRow({ control, settings, onSave }: {
  control: Extract<Control, { kind: "toggle" }>;
  settings: AppSettings;
  onSave: (patch: Partial<AppSettings>) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const disabled = control.disabled?.(settings) ?? false;
  return (
    <div className={cn("flex items-center justify-between gap-6 px-6 py-4", disabled && "opacity-50")}>
      <label htmlFor={id} className={cn("text-base text-foreground", !disabled && "cursor-pointer")}>
        {t(control.label)}
      </label>
      <Switch
        id={id}
        checked={!!settings[control.key]}
        disabled={disabled}
        onCheckedChange={(checked) => onSave({ [control.key]: checked } as Partial<AppSettings>)}
      />
    </div>
  );
}

const shown = (v: number) => String(Math.round(v * 100) / 100);

function SliderRow({ control, settings, onSave }: {
  control: Extract<Control, { kind: "slider" }>;
  settings: AppSettings;
  onSave: (patch: Partial<AppSettings>) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  // While the handle moves, the number follows it; the setting is kept when it is let go.
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? (settings[control.key] as number);
  const label = t(control.label);
  return (
    <div className="space-y-3 px-6 py-4">
      <div className="flex items-center justify-between gap-6">
        <span id={id} className="text-base text-foreground">{label}</span>
        <span className="text-sm tabular-nums text-muted-foreground">
          {shown(value)}{control.unit ?? (control.unitKey ? ` ${t(control.unitKey)}` : "")}
        </span>
      </div>
      <Slider
        aria-labelledby={id}
        thumbLabel={label}
        value={[value]}
        min={control.min}
        max={control.max}
        step={control.step}
        onValueChange={(v) => setDraft(v[0])}
        onValueCommit={(v) => {
          setDraft(null);
          onSave({ [control.key]: v[0] } as Partial<AppSettings>);
        }}
        className="cursor-pointer"
      />
    </div>
  );
}

/** The rows for a list of settings, read from and kept in the settings store. */
export function ControlRows({ controls }: { controls: Control[] }) {
  const { settings } = useSettings();
  const save = useSave();
  return (
    <>
      {controls.map((c) =>
        c.kind === "toggle"
          ? <ToggleRow key={c.key} control={c} settings={settings} onSave={save} />
          : <SliderRow key={c.key} control={c} settings={settings} onSave={save} />,
      )}
    </>
  );
}
