/**
 * Sites & maps: where a company's cameras are. A tree of sites, buildings and
 * floors; each floor's plan with its cameras on it, coloured by status, with
 * what they see and what is open for them; a site's cameras by position where
 * there is no plan; camera groups; and who is limited to which sites.
 *
 * All of it is the database's (supabase/migrations/20261229100000_enterprise_foundation.sql):
 * plain tables under row-level security, and the floor-plans bucket. Nothing is
 * fetched from outside: plans are the company's own images and the overview is
 * drawn here, so the page works with no internet. What is chosen is in the
 * address, so a link (and the browser's Back) brings it back.
 */
import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Building2, Layers, Loader2, Lock, Map as MapIcon, MapPin, Pencil, Plus, Video, VideoOff } from "lucide-react";
import { ModuleGate } from "@/components/ModuleGate";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useModules } from "@/hooks/useModules";
import { cn } from "@/lib/utils";
import { CameraGroups } from "@/components/sites/CameraGroups";
import { CameraList } from "@/components/sites/CameraList";
import { FloorPlan } from "@/components/sites/FloorPlan";
import { SiteAccess } from "@/components/sites/SiteAccess";
import { SiteOverview } from "@/components/sites/SiteOverview";
import { SiteTree, type Selection, type TreeAction } from "@/components/sites/SiteTree";
import { BuildingDialog, CameraLocationDialog, ConfirmDelete, FloorDialog, SiteDialog } from "@/components/sites/StructureDialogs";
import { useDeleteNode, useIndicators, useMapCameras, useStructure, type MapCamera, type Structure } from "@/components/sites/data";
import { Empty, Panel, Problem } from "@/components/sites/parts";
import { buildTree, unassigned } from "@/components/sites/present";
import { useSitesText } from "@/components/sites/strings";

type Tab = "structure" | "groups" | "access";
const EMPTY: Structure = { sites: [], buildings: [], floors: [] };
const NO_CAMERAS: MapCamera[] = [];

export default function SitesPage() {
  return (
    <ModuleGate module="multi_site" permission="view_cameras">
      <SitesView />
    </ModuleGate>
  );
}

function SitesView() {
  const text = useSitesText();
  const { hasPermission } = useAuth();
  const { hasModule } = useModules();
  const canSites = hasPermission("manage_sites");
  const canCameras = hasPermission("manage_cameras");
  const canUsers = hasPermission("manage_users");
  const canSeeIncidents = hasPermission("view_incidents");
  const maps = hasModule("maps");

  const structureQuery = useStructure();
  const camerasQuery = useMapCameras();
  const indicators = useIndicators(canSeeIncidents).data;
  const deleteNode = useDeleteNode();
  const structure = structureQuery.data ?? EMPTY;
  const cameras = camerasQuery.data ?? NO_CAMERAS;
  const tree = useMemo(() => buildTree(structure.sites, structure.buildings, structure.floors, cameras), [structure, cameras]);
  const nowhere = useMemo(() => unassigned(cameras), [cameras]);

  const [params, setParams] = useSearchParams();
  const update = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );

  const tabs: Tab[] = canUsers ? ["structure", "groups", "access"] : ["structure", "groups"];
  const tab = tabs.find((t) => t === params.get("tab")) ?? "structure";

  // What is chosen in the tree: from the address if it still exists, otherwise the first site.
  const selection: Selection | null = useMemo(() => {
    const kind = params.get("show");
    const id = params.get("id") ?? "";
    if (kind === "unassigned") return { kind };
    if (kind === "site" && structure.sites.some((s) => s.id === id)) return { kind, id };
    if (kind === "building" && structure.buildings.some((b) => b.id === id)) return { kind, id };
    if (kind === "floor" && structure.floors.some((f) => f.id === id)) return { kind, id };
    return tree[0] ? { kind: "site", id: tree[0].id } : null;
  }, [params, structure, tree]);

  const detailRef = useRef<HTMLDivElement>(null);
  const select = (s: Selection, scroll = true) => {
    update({ show: s.kind, id: s.kind === "unassigned" ? null : s.id });
    setPicked(null);
    if (scroll && window.matchMedia?.("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
    }
  };

  const [action, setAction] = useState<TreeAction | null>(null);
  const [locating, setLocating] = useState<MapCamera | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const site = selection?.kind === "site" ? tree.find((s) => s.id === selection.id) ?? null : null;
  const building = selection?.kind === "building" ? tree.flatMap((s) => s.buildings).find((b) => b.id === selection.id) ?? null : null;
  const floor = selection?.kind === "floor" ? structure.floors.find((f) => f.id === selection.id) ?? null : null;
  const floorBuilding = floor ? structure.buildings.find((b) => b.id === floor.building_id) ?? null : null;

  const planPathsUnder = (a: Extract<TreeAction, { do: "delete" }>): string[] => {
    const buildingIds = a.level === "site" ? structure.buildings.filter((b) => b.site_id === a.id).map((b) => b.id) : a.level === "building" ? [a.id] : [];
    return structure.floors
      .filter((f) => (a.level === "floor" ? f.id === a.id : buildingIds.includes(f.building_id)))
      .map((f) => f.plan_path)
      .filter((p): p is string => !!p);
  };

  /** Cameras on a floor of what is being deleted: taken off it first (see useDeleteNode). */
  const camerasUnder = (a: Extract<TreeAction, { do: "delete" }>): string[] =>
    cameras.filter((c) => !!c.floor_id && (a.level === "site" ? c.site_id === a.id : a.level === "building" ? c.building_id === a.id : false)).map((c) => c.id);

  const listProps = {
    structure,
    indicators,
    canPlace: canCameras,
    canSeeIncidents,
    selectedId: picked,
    onSelect: setPicked,
    onChangeLocation: setLocating,
  };

  const loading = structureQuery.isLoading || camerasQuery.isLoading;
  const error = structureQuery.error ?? camerasQuery.error;

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="sites-page">
      <header className="min-w-0">
        <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
        <p className="mt-2 text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
      </header>

      <div role="tablist" aria-label={text("title")} className="flex w-full flex-wrap gap-1 rounded-xl border border-border bg-card p-1 sm:w-fit">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => update({ tab: t === "structure" ? null : t })}
            className={cn(
              "min-h-[2.5rem] flex-1 whitespace-nowrap rounded-lg px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none",
              tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {text(`tab.${t}`)}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          {text("loading")}
        </p>
      ) : error ? (
        <Problem>{text("loadError", { error: error.message })}</Problem>
      ) : tab === "groups" ? (
        <CameraGroups cameras={cameras} structure={structure} canManage={canCameras} />
      ) : tab === "access" ? (
        <SiteAccess sites={structure.sites} />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <SiteTree tree={tree} unassignedCount={nowhere.length} selection={selection} onSelect={select} canManage={canSites} onAction={setAction} />

          <div ref={detailRef} className="min-w-0 scroll-mt-20 space-y-6">
            {site && (
              <>
                <Panel
                  title={site.name}
                  icon={MapPin}
                  testId="site-details"
                  actions={canSites ? (
                    <Button variant="outline" size="sm" className="h-10" onClick={() => setAction({ do: "editSite", site })}>
                      <Pencil aria-hidden />
                      {text("editDetails")}
                    </Button>
                  ) : null}
                >
                  <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                    {([
                      ["code", site.code],
                      ["timezone", site.timezone],
                      ["address", site.address],
                      ["position", site.geo_lat !== null && site.geo_lng !== null ? `${site.geo_lat}, ${site.geo_lng}` : null],
                    ] as const).map(([key, value]) => (
                      <div key={key} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{text(key)}</dt>
                        <dd className={cn("truncate", value ? "text-foreground" : "text-muted-foreground")} dir={key === "position" || key === "timezone" ? "ltr" : undefined}>
                          {value || text("notSet")}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {site.buildings.map((b) => (
                      <Button key={b.id} variant="outline" size="sm" className="h-10" onClick={() => select({ kind: "building", id: b.id }, false)}>
                        <Building2 aria-hidden />
                        {b.name}
                      </Button>
                    ))}
                    {canSites && (
                      <Button variant="ghost" size="sm" className="h-10" onClick={() => setAction({ do: "addBuilding", site })}>
                        <Plus aria-hidden />
                        {text("addBuilding")}
                      </Button>
                    )}
                  </div>
                </Panel>
                <Panel title={text("overview")} icon={MapIcon}>
                  <SiteOverview site={site} cameras={cameras.filter((c) => c.site_id === site.id)} indicators={indicators} selectedId={picked} onSelect={(id) => setPicked((p) => (p === id ? null : id))} />
                </Panel>
                <Panel title={text("camerasHere")} icon={Video}>
                  <CameraList {...listProps} cameras={cameras.filter((c) => c.site_id === site.id)} emptyText={text("noCamerasHere")} />
                </Panel>
              </>
            )}

            {building && (
              <>
                <Panel
                  title={building.name}
                  icon={Building2}
                  testId="building-details"
                  actions={canSites ? (
                    <Button size="sm" className="h-10" onClick={() => setAction({ do: "addFloor", building })}>
                      <Plus aria-hidden />
                      {text("addFloor")}
                    </Button>
                  ) : null}
                >
                  {building.floors.length ? (
                    <div className="flex flex-wrap gap-2">
                      {building.floors.map((f) => (
                        <Button key={f.id} variant="outline" size="sm" className="h-10" onClick={() => select({ kind: "floor", id: f.id }, false)}>
                          <Layers aria-hidden />
                          {f.name}
                        </Button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">{text("noFloors")}</p>
                  )}
                </Panel>
                <Panel title={text("camerasHere")} icon={Video}>
                  <CameraList {...listProps} cameras={cameras.filter((c) => c.building_id === building.id)} emptyText={text("noCamerasHere")} />
                </Panel>
              </>
            )}

            {floor && (
              <Panel title={`${text("plan")} · ${[floorBuilding?.name, floor.name].filter(Boolean).join(" › ")}`} icon={Layers} testId="floor-details">
                {maps ? (
                  <FloorPlan
                    floor={floor}
                    structure={structure}
                    cameras={cameras}
                    indicators={indicators}
                    canPlace={canCameras}
                    canPlan={canSites}
                    canSeeIncidents={canSeeIncidents}
                    onChangeLocation={setLocating}
                  />
                ) : (
                  <div className="space-y-4">
                    <div role="status" data-testid="maps-not-licensed" className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-4">
                      <Lock className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                      <div>
                        <p className="text-sm font-medium text-foreground">{text("mapsOffTitle")}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{text("mapsOffText")}</p>
                      </div>
                    </div>
                    <CameraList {...listProps} cameras={cameras.filter((c) => c.floor_id === floor.id)} emptyText={text("noCamerasHere")} />
                  </div>
                )}
              </Panel>
            )}

            {selection?.kind === "unassigned" && (
              <Panel title={text("unassigned")} icon={VideoOff} testId="unassigned-details">
                <p className="mb-3 text-xs text-muted-foreground">{text("unassignedHint")}</p>
                <CameraList {...listProps} cameras={nowhere} emptyText={text("noUnassigned")} />
              </Panel>
            )}

            {!selection && <Empty title={text("noSitesTitle")}>{text("noSitesText")}</Empty>}
          </div>
        </div>
      )}

      {action?.do === "addSite" && <SiteDialog site={null} onClose={() => setAction(null)} onSaved={(id) => select({ kind: "site", id }, false)} />}
      {action?.do === "editSite" && <SiteDialog site={action.site} onClose={() => setAction(null)} />}
      {action?.do === "addBuilding" && <BuildingDialog siteId={action.site.id} building={null} onClose={() => setAction(null)} onSaved={(id) => select({ kind: "building", id }, false)} />}
      {action?.do === "editBuilding" && <BuildingDialog siteId={action.building.site_id} building={action.building} onClose={() => setAction(null)} />}
      {action?.do === "addFloor" && <FloorDialog buildingId={action.building.id} floor={null} onClose={() => setAction(null)} onSaved={(id) => select({ kind: "floor", id }, false)} />}
      {action?.do === "editFloor" && <FloorDialog buildingId={action.floor.building_id} floor={action.floor} onClose={() => setAction(null)} />}
      {action?.do === "delete" && (
        <ConfirmDelete
          title={text("deleteTitle", { name: action.name })}
          body={text(action.level === "site" ? "deleteSiteText" : action.level === "building" ? "deleteBuildingText" : "deleteFloorText")}
          onConfirm={() => deleteNode.mutateAsync({ level: action.level, id: action.id, planPaths: planPathsUnder(action), cameraIds: camerasUnder(action) })}
          onClose={() => setAction(null)}
        />
      )}
      {locating && <CameraLocationDialog camera={locating} structure={structure} onClose={() => setLocating(null)} />}
    </div>
  );
}
