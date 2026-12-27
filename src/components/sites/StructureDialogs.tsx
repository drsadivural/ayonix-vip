/** The forms of the structure: a site's details, a building's or floor's name, a camera's location, and "are you sure". */
import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  useSaveBuilding,
  useSaveCamera,
  useSaveFloor,
  useSaveSite,
  type BuildingRow,
  type FloorRow,
  type MapCamera,
  type SiteRow,
  type Structure,
} from "./data";
import { DIALOG_CLASS, Field, Problem } from "./parts";
import { coordinatesProblem, parseCoordinate } from "./present";
import { useSitesText } from "./strings";

function FormDialog({ title, description, onClose, onSubmit, busy, error, children }: {
  title: string;
  description?: string;
  onClose: () => void;
  onSubmit: () => void;
  busy: boolean;
  error: string | null;
  children: ReactNode;
}) {
  const text = useSitesText();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className={DIALOG_CLASS}>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle className="text-start">{title}</DialogTitle>
            {description ? <DialogDescription className="text-start">{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
          </DialogHeader>
          {children}
          <Problem>{error}</Problem>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{text("cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {busy ? text("saving") : text("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function knownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const show = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** A latitude and a longitude, side by side. */
function Coordinates({ lat, lng, onLat, onLng, idPrefix }: { lat: string; lng: string; onLat: (v: string) => void; onLng: (v: string) => void; idPrefix: string }) {
  const text = useSitesText();
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={text("latitude")} htmlFor={`${idPrefix}-lat`}>
        <Input id={`${idPrefix}-lat`} dir="ltr" inputMode="decimal" value={lat} onChange={(e) => onLat(e.target.value)} placeholder="35.6812" />
      </Field>
      <Field label={text("longitude")} htmlFor={`${idPrefix}-lng`}>
        <Input id={`${idPrefix}-lng`} dir="ltr" inputMode="decimal" value={lng} onChange={(e) => onLng(e.target.value)} placeholder="139.7671" />
      </Field>
    </div>
  );
}

export function SiteDialog({ site, onClose, onSaved }: { site: SiteRow | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const text = useSitesText();
  const save = useSaveSite();
  const [name, setName] = useState(site?.name ?? "");
  const [code, setCode] = useState(site?.code ?? "");
  const [address, setAddress] = useState(site?.address ?? "");
  const [timezone, setTimezone] = useState(site ? site.timezone ?? "" : Intl.DateTimeFormat().resolvedOptions().timeZone ?? "");
  const [lat, setLat] = useState(show(site?.geo_lat));
  const [lng, setLng] = useState(show(site?.geo_lng));
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const geoLat = parseCoordinate(lat, "lat");
    const geoLng = parseCoordinate(lng, "lng");
    const geo = coordinatesProblem(geoLat, geoLng);
    if (!name.trim()) return setError(text("nameRequired"));
    if (timezone.trim() && !knownTimeZone(timezone.trim())) return setError(text("timezoneInvalid"));
    if (geo) return setError(text(geo === "pair" ? "coordsPair" : "coordsInvalid"));
    setError(null);
    save.mutate(
      {
        id: site?.id,
        input: { name: name.trim(), code: code.trim() || null, address: address.trim() || null, timezone: timezone.trim() || null, geo_lat: geoLat, geo_lng: geoLng },
      },
      {
        onSuccess: (row) => {
          toast.success(text("saved"));
          onSaved?.(row.id);
          onClose();
        },
        onError: (e) => setError(text.problem(e)),
      },
    );
  };

  return (
    <FormDialog title={text(site ? "editSite" : "newSite")} onClose={onClose} onSubmit={submit} busy={save.isPending} error={error}>
      <Field label={text("name")} htmlFor="site-name">
        <Input id="site-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={text("code")} hint={text("codeHint")} htmlFor="site-code">
          <Input id="site-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={40} />
        </Field>
        <Field label={text("timezone")} hint={text("timezoneHint")} htmlFor="site-timezone">
          <Input id="site-timezone" dir="ltr" value={timezone} onChange={(e) => setTimezone(e.target.value)} maxLength={64} />
        </Field>
      </div>
      <Field label={text("address")} htmlFor="site-address">
        <Input id="site-address" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={240} />
      </Field>
      <Coordinates lat={lat} lng={lng} onLat={setLat} onLng={setLng} idPrefix="site" />
      <p className="text-xs text-muted-foreground">{text("coordsHint")}</p>
    </FormDialog>
  );
}

export function BuildingDialog({ siteId, building, onClose, onSaved }: { siteId: string; building: BuildingRow | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const text = useSitesText();
  const save = useSaveBuilding();
  const [name, setName] = useState(building?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!name.trim()) return setError(text("nameRequired"));
    setError(null);
    save.mutate(
      { id: building?.id, siteId, name: name.trim() },
      {
        onSuccess: (row) => {
          toast.success(text("saved"));
          onSaved?.(row.id);
          onClose();
        },
        onError: (e) => setError(text.problem(e)),
      },
    );
  };
  return (
    <FormDialog title={text(building ? "renameBuilding" : "newBuilding")} onClose={onClose} onSubmit={submit} busy={save.isPending} error={error}>
      <Field label={text("name")} htmlFor="building-name">
        <Input id="building-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
      </Field>
    </FormDialog>
  );
}

export function FloorDialog({ buildingId, floor, onClose, onSaved }: { buildingId: string; floor: FloorRow | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const text = useSitesText();
  const save = useSaveFloor();
  const [name, setName] = useState(floor?.name ?? "");
  const [level, setLevel] = useState(String(floor?.level ?? 0));
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!name.trim()) return setError(text("nameRequired"));
    const n = Number(level);
    setError(null);
    save.mutate(
      { id: floor?.id, buildingId, name: name.trim(), level: Number.isInteger(n) ? n : 0 },
      {
        onSuccess: (row) => {
          toast.success(text("saved"));
          onSaved?.(row.id);
          onClose();
        },
        onError: (e) => setError(text.problem(e)),
      },
    );
  };
  return (
    <FormDialog title={text(floor ? "editFloor" : "newFloor")} onClose={onClose} onSubmit={submit} busy={save.isPending} error={error}>
      <Field label={text("name")} htmlFor="floor-name">
        <Input id="floor-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
      </Field>
      <Field label={text("level")} hint={text("levelHint")} htmlFor="floor-level">
        <Input id="floor-level" dir="ltr" type="number" step={1} min={-50} max={300} value={level} onChange={(e) => setLevel(e.target.value)} className="w-32" />
      </Field>
    </FormDialog>
  );
}

const NONE = "none";

/** Where a camera is: its site, building and floor, and (optionally) its position outdoors. */
export function CameraLocationDialog({ camera, structure, onClose }: { camera: MapCamera; structure: Structure; onClose: () => void }) {
  const text = useSitesText();
  const save = useSaveCamera();
  const [siteId, setSiteId] = useState(camera.site_id ?? NONE);
  const [buildingId, setBuildingId] = useState(camera.building_id ?? NONE);
  const [floorId, setFloorId] = useState(camera.floor_id ?? NONE);
  const [lat, setLat] = useState(show(camera.geo_lat));
  const [lng, setLng] = useState(show(camera.geo_lng));
  const [error, setError] = useState<string | null>(null);

  const buildings = structure.buildings.filter((b) => b.site_id === siteId);
  const floors = structure.floors.filter((f) => f.building_id === buildingId).sort((a, b) => b.level - a.level);

  const submit = () => {
    const geoLat = parseCoordinate(lat, "lat");
    const geoLng = parseCoordinate(lng, "lng");
    const geo = coordinatesProblem(geoLat, geoLng);
    if (geo) return setError(text(geo === "pair" ? "coordsPair" : "coordsInvalid"));
    setError(null);
    const id = (v: string) => (v === NONE ? null : v);
    save.mutate(
      { id: camera.id, patch: { site_id: id(siteId), building_id: id(buildingId), floor_id: id(floorId), geo_lat: geoLat, geo_lng: geoLng } },
      {
        onSuccess: () => {
          toast.success(text("saved"));
          onClose();
        },
        onError: (e) => setError(text.problem(e)),
      },
    );
  };

  const pick = (label: string, value: string, onChange: (v: string) => void, options: { id: string; name: string }[], disabled: boolean, id: string) => (
    <Field label={label} htmlFor={id}>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="h-10 w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{text("none")}</SelectItem>
          {options.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  );

  return (
    <FormDialog title={text("locationOf", { name: camera.name })} description={text("locationHint")} onClose={onClose} onSubmit={submit} busy={save.isPending} error={error}>
      {pick(text("site"), siteId, (v) => { setSiteId(v); setBuildingId(NONE); setFloorId(NONE); }, structure.sites, false, "camera-site")}
      {pick(text("building"), buildingId, (v) => { setBuildingId(v); setFloorId(NONE); }, buildings, siteId === NONE || !buildings.length, "camera-building")}
      {pick(text("floor"), floorId, setFloorId, floors, buildingId === NONE || !floors.length, "camera-floor")}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">{text("cameraPosition")}</legend>
        <Coordinates lat={lat} lng={lng} onLat={setLat} onLng={setLng} idPrefix="camera" />
      </fieldset>
    </FormDialog>
  );
}

/** Asks before deleting, and stays open with the server's words if it refuses. */
export function ConfirmDelete({ title, body, confirmLabel, onConfirm, onClose }: {
  title: string;
  body: string;
  confirmLabel?: string;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const text = useSitesText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      toast.success(text("deleted"));
      onClose();
    } catch (e) {
      setError(text.problem(e));
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent className="w-[calc(100%-2rem)] max-w-md grid-cols-[minmax(0,1fr)] rounded-xl">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-start">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-start">{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <Problem>{error}</Problem>
        <AlertDialogFooter className="gap-2 sm:space-x-0">
          <AlertDialogCancel disabled={busy} className="mt-0">{text("cancel")}</AlertDialogCancel>
          <Button variant="destructive" onClick={go} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {confirmLabel ?? text("delete")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
