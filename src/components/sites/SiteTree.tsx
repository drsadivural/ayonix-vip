/** The tree on the left: sites, their buildings, their floors, and the cameras that are nowhere. */
import { Building2, Layers, MapPin, MoreHorizontal, Plus, VideoOff, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Empty, Panel } from "./parts";
import type { BuildingNode, FloorNode, SiteNode } from "./present";
import { useSitesText } from "./strings";

export type Selection =
  | { kind: "site"; id: string }
  | { kind: "building"; id: string }
  | { kind: "floor"; id: string }
  | { kind: "unassigned" };

export type TreeAction =
  | { do: "addSite" }
  | { do: "editSite"; site: SiteNode }
  | { do: "addBuilding"; site: SiteNode }
  | { do: "editBuilding"; building: BuildingNode }
  | { do: "addFloor"; building: BuildingNode }
  | { do: "editFloor"; floor: FloorNode }
  | { do: "delete"; level: "site" | "building" | "floor"; id: string; name: string };

interface MenuItem {
  label: string;
  action: TreeAction;
  danger?: boolean;
}

function Row({ icon: Icon, name, count, depth, selected, onSelect, menu, onAction, testId }: {
  icon: LucideIcon;
  name: string;
  count: number;
  depth: 0 | 1 | 2;
  selected: boolean;
  onSelect: () => void;
  menu: MenuItem[];
  onAction: (a: TreeAction) => void;
  testId: string;
}) {
  const text = useSitesText();
  return (
    <div className={cn("flex items-center gap-1 rounded-lg", depth === 1 && "ms-5", depth === 2 && "ms-10", selected ? "bg-primary/10" : "hover:bg-accent/40")}>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        data-testid={testId}
        className="flex min-h-[2.75rem] min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Icon className={cn("h-4 w-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")} strokeWidth={1.5} aria-hidden />
        <span className={cn("min-w-0 flex-1 truncate text-sm", selected ? "font-medium text-primary" : "text-foreground")}>{name}</span>
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground" title={text("camerasCount", { n: count })}>
          {count}
          <span className="sr-only"> {text("cameras")}</span>
        </span>
      </button>
      {menu.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0 text-muted-foreground" aria-label={text("actionsFor", { name })}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menu.map((m, i) => (
              <div key={m.label}>
                {m.danger && i > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={() => onAction(m.action)} className={cn("min-h-[2.5rem]", m.danger && "text-destructive focus:text-destructive")}>
                  {m.label}
                </DropdownMenuItem>
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export function SiteTree({ tree, unassignedCount, selection, onSelect, canManage, onAction }: {
  tree: SiteNode[];
  unassignedCount: number;
  selection: Selection | null;
  onSelect: (s: Selection) => void;
  canManage: boolean;
  onAction: (a: TreeAction) => void;
}) {
  const text = useSitesText();
  const is = (kind: Selection["kind"], id?: string) => selection?.kind === kind && (kind === "unassigned" || (selection as { id: string }).id === id);
  return (
    <Panel
      title={text("sites")}
      icon={MapPin}
      testId="site-tree"
      actions={
        canManage ? (
          <Button size="sm" className="h-10" onClick={() => onAction({ do: "addSite" })}>
            <Plus aria-hidden />
            {text("addSite")}
          </Button>
        ) : null
      }
    >
      {tree.length === 0 ? (
        <Empty title={text("noSitesTitle")}>{text("noSitesText")}</Empty>
      ) : (
        <nav aria-label={text("sites")} className="space-y-0.5">
          {tree.map((site) => (
            <div key={site.id} className="space-y-0.5">
              <Row
                icon={MapPin}
                name={site.name}
                count={site.cameras}
                depth={0}
                selected={is("site", site.id)}
                onSelect={() => onSelect({ kind: "site", id: site.id })}
                onAction={onAction}
                testId={`tree-site-${site.name}`}
                menu={canManage ? [
                  { label: text("addBuilding"), action: { do: "addBuilding", site } },
                  { label: text("editDetails"), action: { do: "editSite", site } },
                  { label: text("delete"), action: { do: "delete", level: "site", id: site.id, name: site.name }, danger: true },
                ] : []}
              />
              {site.buildings.length === 0 && <p className="ms-5 px-2.5 py-1 text-xs text-muted-foreground">{text("noBuildings")}</p>}
              {site.buildings.map((b) => (
                <div key={b.id} className="space-y-0.5">
                  <Row
                    icon={Building2}
                    name={b.name}
                    count={b.cameras}
                    depth={1}
                    selected={is("building", b.id)}
                    onSelect={() => onSelect({ kind: "building", id: b.id })}
                    onAction={onAction}
                    testId={`tree-building-${b.name}`}
                    menu={canManage ? [
                      { label: text("addFloor"), action: { do: "addFloor", building: b } },
                      { label: text("rename"), action: { do: "editBuilding", building: b } },
                      { label: text("delete"), action: { do: "delete", level: "building", id: b.id, name: b.name }, danger: true },
                    ] : []}
                  />
                  {b.floors.length === 0 && <p className="ms-10 px-2.5 py-1 text-xs text-muted-foreground">{text("noFloors")}</p>}
                  {b.floors.map((f) => (
                    <Row
                      key={f.id}
                      icon={Layers}
                      name={f.name}
                      count={f.cameras}
                      depth={2}
                      selected={is("floor", f.id)}
                      onSelect={() => onSelect({ kind: "floor", id: f.id })}
                      onAction={onAction}
                      testId={`tree-floor-${f.name}`}
                      menu={canManage ? [
                        { label: text("rename"), action: { do: "editFloor", floor: f } },
                        { label: text("delete"), action: { do: "delete", level: "floor", id: f.id, name: f.name }, danger: true },
                      ] : []}
                    />
                  ))}
                </div>
              ))}
            </div>
          ))}
        </nav>
      )}
      <div className="mt-3 border-t border-border/60 pt-3">
        <Row
          icon={VideoOff}
          name={text("unassigned")}
          count={unassignedCount}
          depth={0}
          selected={is("unassigned")}
          onSelect={() => onSelect({ kind: "unassigned" })}
          onAction={onAction}
          testId="tree-unassigned"
          menu={[]}
        />
      </div>
    </Panel>
  );
}
