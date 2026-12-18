/**
 * Event History's rows: each person's matches together in one row, where
 * their newest match is; every other event (an unknown face, a detection) in
 * a row of its own. And a person's category, as Enrollment names it.
 */
import type { RealEvent } from "@/hooks/useEventHistory";

/** One person's matches, newest first (at least one). */
export interface PersonRow {
  kind: "person";
  key: string;
  personId: string;
  events: RealEvent[];
}

export interface SingleRow {
  kind: "event";
  key: string;
  event: RealEvent;
}

export type EventRow = PersonRow | SingleRow;

/** The events (newest first) as rows: one per person matched, and one per other event. */
export function groupByPerson(events: RealEvent[]): EventRow[] {
  const rows: EventRow[] = [];
  const people = new Map<string, PersonRow>();
  for (const e of events) {
    if (e.eventType === "RECOGNIZED" && e.personId) {
      const row = people.get(e.personId);
      if (row) {
        row.events.push(e);
      } else {
        const created: PersonRow = { kind: "person", key: `person:${e.personId}`, personId: e.personId, events: [e] };
        people.set(e.personId, created);
        rows.push(created);
      }
    } else {
      rows.push({ kind: "event", key: `event:${e.id}`, event: e });
    }
  }
  return rows;
}

/** A matched person's category (Employee, VIP, Visitor, Blacklist): the first of their tags. */
export function categoryOf(e: RealEvent): string | null {
  return e.eventType === "RECOGNIZED" && e.personId ? e.personTags?.[0] ?? null : null;
}

/** The category's badge, as in Enrollment. */
export const CATEGORY_STYLE: Record<string, string> = {
  VIP: "bg-primary/20 text-primary",
  Employee: "bg-success/20 text-success",
  Blacklist: "bg-destructive/20 text-destructive",
  Visitor: "bg-muted text-muted-foreground",
};

/** A row's cameras, newest first, each once. */
export function camerasOf(events: RealEvent[]): string[] {
  return [...new Set(events.map((e) => e.cameraName))];
}

/** The row's highest confidence (0 when none says). */
export function bestConfidence(events: RealEvent[]): number {
  return events.reduce((best, e) => Math.max(best, Number(e.confidence) || 0), 0);
}
