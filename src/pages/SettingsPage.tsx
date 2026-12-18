/**
 * Settings, as the design draws it: the title with a search and the light and
 * dark switch, the licence at a glance, and four cards of rows — System &
 * preferences, Devices & cameras, Recognition & privacy, Access & security.
 * Each row opens its own page (/settings/<section>), or the console page that
 * holds it (Camera Gateways, the licence).
 */
import "@fontsource/inter/700.css";
import { useEffect, useMemo } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { useLicense } from "@/contexts/LicenseContext";
import { LicenseCard } from "@/components/settings/LicenseCard";
import { ThemeSwitch } from "@/components/settings/ThemeSwitch";
import { SectionBody } from "@/components/settings/sections";
import {
  isSectionId,
  useSectionBadge,
  useSectionHead,
  useSettingsGroups,
  type SectionId,
  type SettingsGroup,
  type SettingsRow,
} from "@/components/settings/registry";
import { filterGroups } from "@/components/settings/search";
import { useSettingsText } from "@/components/settings/strings";
import { cn } from "@/lib/utils";

const SettingsPage = () => {
  const { section } = useParams();
  const { pathname } = useLocation();
  const base = pathname.startsWith("/admin/settings") ? "/admin/settings" : "/settings";

  // A section opens at its top, wherever the list was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [section]);

  if (section === undefined) return <Overview base={base} />;
  if (!isSectionId(section)) return <Navigate to={base} replace />;
  return <SectionPage id={section} base={base} />;
};

function Overview({ base }: { base: string }) {
  const { t } = useI18n();
  const text = useSettingsText();
  const { license } = useLicense();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const groups = useSettingsGroups(base);
  const found = useMemo(() => filterGroups(groups, query), [groups, query]);
  // In the address, so going back from a section returns to the same search.
  const setQuery = (q: string) => setParams(q ? { q } : {}, { replace: true });

  return (
    <div className="mx-auto max-w-6xl space-y-7 pb-4" data-testid="settings-overview">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
        <div className="min-w-0">
          <h1 className="font-body text-4xl font-bold tracking-tight text-foreground">{t("settings.title")}</h1>
          <p className="mt-2 text-base text-muted-foreground">{text("subtitle")}</p>
        </div>
        <div className="flex w-full items-center gap-3 sm:w-auto">
          <SearchBox
            value={query}
            onChange={setQuery}
            onSubmit={() => {
              const first = found[0]?.rows[0];
              if (query.trim() && first) navigate(first.to);
            }}
          />
          <ThemeSwitch />
        </div>
      </header>

      <LicenseCard license={license} />

      {found.length > 0 ? (
        <div className="grid items-start gap-7 lg:grid-cols-2">
          {found.map((g) => (
            <GroupCard key={g.id} group={g} />
          ))}
        </div>
      ) : (
        <div data-testid="settings-no-match" className="rounded-2xl border border-dashed border-border bg-card/60 px-6 py-12 text-center">
          <p className="text-base text-foreground">{text("noMatch", { query: query.trim() })}</p>
          <button
            type="button"
            onClick={() => setQuery("")}
            className="mt-3 rounded-md px-2 py-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {text("clearSearch")}
          </button>
        </div>
      )}
    </div>
  );
}

function SearchBox({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit: () => void }) {
  const text = useSettingsText();
  return (
    <div className="relative w-full sm:w-96">
      <Search className="pointer-events-none absolute start-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden />
      <input
        type="search"
        aria-label={text("search")}
        placeholder={text("search")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          } else if (e.key === "Escape" && value) {
            e.preventDefault();
            onChange("");
          }
        }}
        className="h-12 w-full rounded-xl border border-border bg-card pe-11 ps-12 text-base text-foreground shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value && (
        <button
          type="button"
          aria-label={text("clearSearch")}
          onClick={() => onChange("")}
          className="absolute end-3 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" strokeWidth={2} aria-hidden />
        </button>
      )}
    </div>
  );
}

function GroupCard({ group }: { group: SettingsGroup }) {
  const Icon = group.icon;
  const titleId = `settings-group-${group.id}-title`;
  return (
    <section aria-labelledby={titleId} data-testid={`settings-group-${group.id}`} className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex items-center gap-4 border-b border-border/60 bg-muted/40 px-6 py-4">
        <Icon className="h-7 w-7 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden />
        <h2 id={titleId} className="font-body text-xl font-semibold tracking-normal text-foreground">{group.title}</h2>
      </div>
      <ul className="divide-y divide-border/70 px-4">
        {group.rows.map((row) => (
          <li key={row.id}>
            <RowLink row={row} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function RowLink({ row }: { row: SettingsRow }) {
  const Icon = row.icon;
  return (
    <Link
      to={row.to}
      data-testid={`settings-row-${row.id}`}
      className="group my-1.5 flex items-center gap-5 rounded-xl px-3 py-3.5 transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon className="h-7 w-7 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-semibold leading-snug text-foreground">{row.title}</span>
        <span className="mt-0.5 block text-base text-muted-foreground">{row.subtitle}</span>
        {/* On a narrow screen the badge goes under the text, where it has room. */}
        {row.badge && <Badge className="mt-2 inline-block sm:hidden">{row.badge}</Badge>}
      </span>
      {row.badge && <Badge className="hidden shrink-0 sm:inline-block">{row.badge}</Badge>}
      <ChevronRight
        className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5"
        strokeWidth={1.75}
        aria-hidden
      />
    </Link>
  );
}

function Badge({ children, className }: { children: string; className?: string }) {
  return <span className={cn("rounded-md bg-primary/10 px-3 py-1 text-sm font-semibold text-primary", className)}>{children}</span>;
}

function SectionPage({ id, base }: { id: SectionId; base: string }) {
  const text = useSettingsText();
  const { icon: Icon, title, subtitle } = useSectionHead(id);
  const badge = useSectionBadge(id);
  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-4" data-testid={`settings-section-${id}`}>
      <Link
        to={base}
        aria-label={text("backLabel")}
        className="-ms-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronLeft className="h-4 w-4 rtl:rotate-180" strokeWidth={2} aria-hidden />
        {text("back")}
      </Link>
      <header className="flex items-center gap-4">
        <div className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Icon className="h-7 w-7" strokeWidth={1.75} aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="font-body text-3xl font-bold tracking-tight text-foreground">{title}</h1>
          <p className="mt-1 text-base text-muted-foreground">{subtitle}</p>
        </div>
        {badge && <Badge className="shrink-0">{badge}</Badge>}
      </header>
      <SectionBody id={id} />
    </div>
  );
}

export default SettingsPage;
