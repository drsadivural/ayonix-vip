/**
 * What to search for: an enrolled person (by name) or a photo, over a period,
 * optionally narrowed to a site, a camera group, cameras, and a minimum
 * similarity score. While a search runs it says so and can be cancelled.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ImageUp, Loader2, Search, UserRound, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { photoForSearch } from "@/hooks/useEventRescan";
import { cn } from "@/lib/utils";
import { usePeople, usePlaces, type PersonOption } from "./data";
import { PERIODS, parseMinScore, type Period } from "./present";
import { useInvestigationText } from "./strings";

export interface SearchRequest {
  mode: "person" | "photo";
  person: PersonOption | null;
  /** A JPEG data URL, as the face engine reads it. */
  photo: string | null;
  period: Period;
  siteId: string | null;
  groupId: string | null;
  /** The chosen group's cameras, for narrowing a photo search in the browser. */
  groupCameraIds: string[] | null;
  cameraIds: string[];
  minSimilarity: number | null;
}

const ANY = "any";
const label = "block text-xs font-medium uppercase tracking-wide text-muted-foreground";
const field = "h-10 w-full rounded border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function SearchPanel({ searching, onSearch, onCancel }: {
  searching: boolean;
  onSearch: (request: SearchRequest) => void;
  onCancel: () => void;
}) {
  const text = useInvestigationText();
  const [mode, setMode] = useState<"person" | "photo">("person");
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [person, setPerson] = useState<PersonOption | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [period, setPeriod] = useState<Period>("7d");
  const [siteId, setSiteId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [cameraIds, setCameraIds] = useState<string[]>([]);
  const [minScore, setMinScore] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  // The name is searched for a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setQuery(typed), 250);
    return () => clearTimeout(t);
  }, [typed]);
  const people = usePeople(query);
  const places = usePlaces();
  const cameras = useMemo(
    () => (places.data?.cameras ?? []).filter((c) => !siteId || c.site_id === siteId),
    [places.data, siteId],
  );
  const minBad = minScore.trim() !== "" && parseMinScore(minScore) === null;

  const takePhoto = async (f: File | null | undefined) => {
    if (!f) return;
    setProblem(null);
    try {
      setPhoto(await photoForSearch(f));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };

  const submit = () => {
    if (searching) return;
    if (mode === "person" && !person) return setProblem(text("personRequired"));
    if (mode === "photo" && !photo) return setProblem(text("photoRequired"));
    if (minBad) return setProblem(text("minScoreBad"));
    setProblem(null);
    onSearch({
      mode, person, photo, period, siteId, groupId,
      groupCameraIds: groupId ? places.data?.groupCameras[groupId] ?? [] : null,
      cameraIds, minSimilarity: parseMinScore(minScore),
    });
  };

  return (
    <form className="space-y-4 rounded-lg border border-border bg-card p-4 shadow-sm sm:p-5" data-testid="search-panel"
      onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="space-y-1.5">
        <span className={label}>{text("searchBy")}</span>
        <div role="tablist" className="grid max-w-sm grid-cols-2 gap-1 rounded bg-muted p-1">
          {(["person", "photo"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} disabled={searching} onClick={() => { setMode(m); setProblem(null); }}
              className={cn("inline-flex h-10 items-center justify-center gap-2 rounded text-sm transition-colors",
                mode === m ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {m === "person" ? <UserRound className="h-4 w-4" strokeWidth={1.5} aria-hidden /> : <ImageUp className="h-4 w-4" strokeWidth={1.5} aria-hidden />}
              {text(`mode.${m}`)}
            </button>
          ))}
        </div>
      </div>

      {mode === "person" ? (
        <div className="space-y-1.5">
          <span className={label}>{text("person")}</span>
          {person ? (
            <div className="flex min-h-[2.5rem] flex-wrap items-center gap-2 rounded border border-primary/40 bg-primary/5 px-3 py-1.5" data-testid="person-chosen">
              <UserRound className="h-4 w-4 text-primary" strokeWidth={1.5} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{person.name}</span>
              <button type="button" disabled={searching} onClick={() => setPerson(null)}
                className="inline-flex h-8 items-center gap-1 rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
                <X className="h-3.5 w-3.5" aria-hidden />{text("personChange")}
              </button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={text("personSearch")} aria-label={text("personSearch")}
                  className={cn(field, "ps-9")} data-testid="person-search" autoComplete="off" />
              </div>
              <div className="max-h-56 overflow-y-auto rounded border border-border" role="listbox" aria-label={text("person")}>
                {people.isLoading && <p className="p-3 text-sm text-muted-foreground">{text("personLoading")}</p>}
                {people.error && <p className="p-3 text-sm text-destructive" role="alert">{(people.error as Error).message}</p>}
                {people.data?.length === 0 && <p className="p-3 text-sm text-muted-foreground">{text("personNone")}</p>}
                {(people.data ?? []).map((p) => (
                  <button key={p.id} type="button" role="option" aria-selected={false} onClick={() => { setPerson(p); setProblem(null); }}
                    className="flex min-h-[2.5rem] w-full items-center gap-2 border-b border-border/60 px-3 py-2 text-start text-sm text-foreground last:border-b-0 hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none">
                    <UserRound className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          <span className={label}>{text("photo")}</span>
          <div className="flex flex-wrap items-center gap-3">
            {photo && <img src={photo} alt={text("photoAlt")} className="h-20 w-20 rounded border border-border object-cover" data-testid="photo-preview" />}
            <button type="button" disabled={searching} onClick={() => file.current?.click()}
              className="inline-flex h-10 items-center gap-2 rounded border border-border bg-background px-3 text-sm text-foreground hover:bg-accent disabled:opacity-50">
              <ImageUp className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              {text(photo ? "changePhoto" : "choosePhoto")}
            </button>
            <input ref={file} type="file" accept="image/*" className="hidden" aria-label={text("choosePhoto")} data-testid="photo-input"
              onChange={(e) => { void takePhoto(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
          <p className="text-xs text-muted-foreground">{text("photoHint")}</p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Choice label={text("period")} value={period} onChange={(v) => setPeriod(v as Period)} disabled={searching}
          options={PERIODS.map((p) => ({ value: p, label: text(`period.${p}`) }))} />
        <Choice label={text("site")} value={siteId ?? ANY} disabled={searching}
          onChange={(v) => { setSiteId(v === ANY ? null : v); setCameraIds([]); }}
          options={[{ value: ANY, label: text("allSites") }, ...(places.data?.sites ?? []).map((s) => ({ value: s.id, label: s.name }))]} />
        <Choice label={text("group")} value={groupId ?? ANY} disabled={searching} onChange={(v) => setGroupId(v === ANY ? null : v)}
          options={[{ value: ANY, label: text("allGroups") }, ...(places.data?.groups ?? []).map((g) => ({ value: g.id, label: g.name }))]} />
        <div className="space-y-1.5">
          <span className={label}>{text("cameras")}</span>
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" disabled={searching} data-testid="camera-filter"
                className={cn(field, "inline-flex items-center justify-between gap-2 text-start disabled:opacity-50")}>
                <span className="truncate">{cameraIds.length ? text("camerasChosen", { n: cameraIds.length }) : text("allCameras")}</span>
                <ChevronDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="max-h-72 w-64 overflow-y-auto p-1">
              {cameras.map((c) => (
                <label key={c.id} className="flex min-h-[2.5rem] cursor-pointer items-center gap-2.5 rounded px-2 text-sm text-foreground hover:bg-accent/60">
                  <Checkbox checked={cameraIds.includes(c.id)}
                    onCheckedChange={(on) => setCameraIds((ids) => (on === true ? [...ids, c.id] : ids.filter((i) => i !== c.id)))} />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                </label>
              ))}
              {cameras.length === 0 && <p className="p-2 text-sm text-muted-foreground">—</p>}
            </PopoverContent>
          </Popover>
        </div>
        <label className="block space-y-1.5">
          <span className={label}>{text("minScore")}</span>
          <input value={minScore} onChange={(e) => setMinScore(e.target.value)} inputMode="decimal" placeholder="0.90" disabled={searching}
            aria-invalid={minBad} aria-describedby="min-score-hint" data-testid="min-score"
            className={cn(field, "font-mono", minBad && "border-destructive")} />
          <span id="min-score-hint" className="block text-xs normal-case text-muted-foreground">{text(minBad ? "minScoreBad" : "minScoreHint")}</span>
        </label>
      </div>

      {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}

      <div className="flex flex-wrap items-center gap-3">
        {searching ? (
          <>
            <span className="inline-flex h-10 items-center gap-2 rounded bg-primary/10 px-4 text-sm text-primary" role="status" data-testid="searching">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{text("searching")}
            </span>
            <button type="button" onClick={onCancel} data-testid="search-cancel"
              className="inline-flex h-10 items-center rounded border border-border px-4 text-sm text-foreground hover:bg-accent">
              {text("cancel")}
            </button>
          </>
        ) : (
          <button type="submit" data-testid="search-run"
            className="inline-flex h-10 items-center gap-2 rounded bg-primary px-5 text-sm text-primary-foreground transition-opacity hover:opacity-90">
            <Search className="h-4 w-4" strokeWidth={1.5} aria-hidden />{text("run")}
          </button>
        )}
      </div>
    </form>
  );
}

function Choice({ label: name, value, onChange, options, disabled }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <span className={label}>{name}</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={name} className="h-10 rounded border-border bg-background text-sm"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
