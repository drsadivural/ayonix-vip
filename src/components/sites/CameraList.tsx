/** The cameras of a site, a building or nowhere: pick one to see it, and (for who may) change where it is. */
import { MapPinned } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CameraCard } from "./CameraCard";
import type { Indicators, MapCamera, Structure } from "./data";
import { OpenBadges, StatusDot } from "./parts";
import { placeLabel } from "./present";
import { useSitesText } from "./strings";

export function CameraList({ cameras, structure, indicators, canPlace, canSeeIncidents, selectedId, onSelect, onChangeLocation, emptyText }: {
  cameras: MapCamera[];
  structure: Structure;
  indicators: Indicators | undefined;
  canPlace: boolean;
  canSeeIncidents: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChangeLocation: (camera: MapCamera) => void;
  emptyText: string;
}) {
  const text = useSitesText();
  const selected = cameras.find((c) => c.id === selectedId) ?? null;
  const where = (c: MapCamera) => placeLabel(c, structure.sites, structure.buildings, structure.floors);
  if (!cameras.length) return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  return (
    <div className="space-y-3" data-testid="camera-list">
      <ul className="divide-y divide-border/60 rounded-xl border border-border">
        {cameras.map((c) => {
          const onPlan = c.floor_id && c.map_x !== null;
          return (
            <li key={c.id} className={cn("flex items-center gap-1 pe-2", selectedId === c.id && "bg-primary/5")}>
              <button
                type="button"
                onClick={() => onSelect(selectedId === c.id ? null : c.id)}
                aria-pressed={selectedId === c.id}
                data-testid={`camera-row-${c.name}`}
                className="flex min-h-[3rem] min-w-0 flex-1 items-center gap-2.5 px-3 py-1.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <StatusDot status={c.status} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm text-foreground">{c.name}</span>
                    <OpenBadges alerts={indicators?.alerts[c.id] ?? 0} incidents={indicators?.incidents[c.id] ?? 0} />
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[where(c) || text("unassigned"), onPlan ? null : text("notOnPlan")].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
              {canPlace && (
                <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground" onClick={() => onChangeLocation(c)} aria-label={`${text("changeLocation")}: ${c.name}`} title={text("changeLocation")}>
                  <MapPinned aria-hidden />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {selected && (
        <CameraCard
          camera={selected}
          place={where(selected)}
          indicators={indicators}
          canSeeIncidents={canSeeIncidents}
          onClose={() => onSelect(null)}
          onChangeLocation={canPlace ? () => onChangeLocation(selected) : undefined}
        />
      )}
    </div>
  );
}
