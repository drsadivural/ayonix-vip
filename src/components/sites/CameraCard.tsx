/**
 * One camera, as shown when it is picked on a plan, on the overview or in a
 * list: its name, status, what is open for it with links to those pages, and,
 * on a plan for who may place cameras, what it sees: direction, width, reach.
 */
import { Link } from "react-router-dom";
import { BellRing, Loader2, MapPinned, RotateCcw, RotateCw, ShieldAlert, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useI18n } from "@/contexts/I18nContext";
import type { Indicators, MapCamera } from "./data";
import { StatusLabel } from "./parts";
import { FOV_MAX, FOV_MIN, RANGE_MAX, RANGE_MIN, normaliseHeading, type View } from "./present";
import { useSitesText } from "./strings";

export interface ViewEditor {
  view: View;
  dirty: boolean;
  saving: boolean;
  onChange: (view: View) => void;
  onSave: () => void;
  onRemove: () => void;
}

const LINK = "inline-flex min-h-[2.5rem] items-center gap-2 rounded-md border border-border px-3 text-sm text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function CameraCard({ camera, place, indicators, canSeeIncidents, editor, onChangeLocation, onClose }: {
  camera: MapCamera;
  /** Where it is, in words. */
  place: string;
  indicators: Indicators | undefined;
  canSeeIncidents: boolean;
  /** The field-of-view controls, on a plan, for who may place cameras. */
  editor?: ViewEditor;
  onChangeLocation?: () => void;
  onClose: () => void;
}) {
  const text = useSitesText();
  const { dir } = useI18n();
  const alerts = indicators?.alerts[camera.id] ?? 0;
  const incidents = indicators?.incidents[camera.id] ?? 0;

  return (
    <div data-testid="camera-card" className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium text-foreground">{camera.name}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusLabel status={camera.status} />
            <span className="min-w-0 truncate text-xs text-muted-foreground">{place || text("unassigned")}</span>
          </div>
        </div>
        <Button variant="ghost" size="icon" className="-me-2 -mt-2 shrink-0 text-muted-foreground" onClick={onClose} aria-label={text("close")}>
          <X aria-hidden />
        </Button>
      </div>

      {alerts === 0 && incidents === 0 ? <p className="text-xs text-muted-foreground">{text("nothingOpen")}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Link to={`/alerts?camera=${camera.id}&range=all`} className={LINK}>
          <BellRing className={alerts ? "h-4 w-4 text-destructive" : "h-4 w-4 text-muted-foreground"} strokeWidth={1.75} aria-hidden />
          <span>{alerts ? text("openAlerts", { n: alerts }) : text("viewAlerts")}</span>
        </Link>
        {canSeeIncidents && (
          <Link to={`/incidents?camera=${camera.id}`} className={LINK}>
            <ShieldAlert className={incidents ? "h-4 w-4 text-warning" : "h-4 w-4 text-muted-foreground"} strokeWidth={1.75} aria-hidden />
            <span>{incidents ? text("openIncidents", { n: incidents }) : text("viewIncidents")}</span>
          </Link>
        )}
      </div>

      {editor && (
        <div className="space-y-3 border-t border-border/60 pt-3" data-testid="view-editor">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{text("fieldOfView")}</h4>
            {editor.dirty ? <span className="text-xs text-warning">{text("unsaved")}</span> : null}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-foreground">{text("direction")}</span>
              <span className="tabular-nums text-muted-foreground" data-testid="view-heading">{text("degrees", { n: Math.round(editor.view.heading) })}</span>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label={text("rotateLeft")} title={text("rotateLeft")}
                onClick={() => editor.onChange({ ...editor.view, heading: normaliseHeading(editor.view.heading - 15) })}>
                <RotateCcw aria-hidden />
              </Button>
              <Slider dir={dir} thumbLabel={text("direction")} min={0} max={359} step={1} value={[Math.round(editor.view.heading)]}
                onValueChange={([v]) => editor.onChange({ ...editor.view, heading: normaliseHeading(v) })} className="h-10" />
              <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label={text("rotateRight")} title={text("rotateRight")}
                onClick={() => editor.onChange({ ...editor.view, heading: normaliseHeading(editor.view.heading + 15) })}>
                <RotateCw aria-hidden />
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-foreground">{text("width")}</span>
              <span className="tabular-nums text-muted-foreground" data-testid="view-fov">{text("degrees", { n: Math.round(editor.view.fov) })}</span>
            </div>
            <Slider dir={dir} thumbLabel={text("width")} min={FOV_MIN} max={FOV_MAX} step={5} value={[Math.round(editor.view.fov)]}
              onValueChange={([v]) => editor.onChange({ ...editor.view, fov: v })} className="h-10" />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-foreground">{text("reach")}</span>
              <span className="tabular-nums text-muted-foreground" data-testid="view-range">{text("reachValue", { n: Math.round(editor.view.range * 100) })}</span>
            </div>
            <Slider dir={dir} thumbLabel={text("reach")} min={Math.round(RANGE_MIN * 100)} max={Math.round(RANGE_MAX * 100)} step={1} value={[Math.round(editor.view.range * 100)]}
              onValueChange={([v]) => editor.onChange({ ...editor.view, range: v / 100 })} className="h-10" />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={editor.onSave} disabled={!editor.dirty || editor.saving} className="flex-1">
              {editor.saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {text("saveView")}
            </Button>
            <Button type="button" variant="outline" onClick={editor.onRemove} disabled={editor.saving}>
              <Trash2 aria-hidden />
              {text("removeFromPlan")}
            </Button>
          </div>
        </div>
      )}

      {onChangeLocation && (
        <Button type="button" variant="outline" onClick={onChangeLocation} className="w-full">
          <MapPinned aria-hidden />
          {text("changeLocation")}
        </Button>
      )}
    </div>
  );
}
