/** How enrolment records are shown: colours, dates, changes and column names. */
import type { PersonState } from "@/lib/personState";
import type { HistoryEntry } from "./data";
import type { PeopleKey, PeopleText } from "./strings";

export const STATE_STYLE: Record<PersonState, string> = {
  active: "bg-success/20 text-success",
  expiring: "bg-warning/20 text-warning",
  awaiting_approval: "bg-warning/20 text-warning",
  refused: "bg-destructive/20 text-destructive",
  expired: "bg-muted text-muted-foreground",
  no_template: "bg-warning/20 text-warning",
};

/** The last day of an end moment (stored as the start of the day after). */
export const day = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() - 1).toLocaleDateString() : "");

/** One change of a field, as text: values are shown as stored, dates as days. */
export function changeLines(entry: HistoryEntry, text: PeopleText): string[] {
  const changed = entry.details.changed;
  if (!changed || typeof changed !== "object") return [];
  const show = (field: string, v: unknown): string => {
    if (v === null || v === undefined || v === "") return text("history.nothing");
    if (field === "valid_until") return day(String(v));
    if (Array.isArray(v)) return v.join(", ") || text("history.nothing");
    if (typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${x}`).join(", ") || text("history.nothing");
    return String(v);
  };
  return Object.entries(changed as Record<string, { from?: unknown; to?: unknown }>).map(([field, c]) => {
    const key = `field.${field}` as PeopleKey;
    const label = text(key);
    return text("history.change", { field: label === key ? field : label, from: show(field, c?.from), to: show(field, c?.to) });
  });
}

/** A column name made from a label: lower-case letters, digits and _. */
export function keyFromLabel(label: string): string {
  const k = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1");
  return k.slice(0, 40);
}

