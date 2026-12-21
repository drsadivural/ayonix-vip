/**
 * Enrol a face a camera saw (gateway-api /events/enrol): into someone
 * enrolled already, or as a new person. The server copies the event's photo
 * in with the person's enrolment photos and links the face's template to it,
 * so the person is recognised from that face from now on.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/hooks/useGateways";
import type { PersonRow } from "@/hooks/useEnrollment";
import { sameNameKey } from "@/lib/enrolDuplicates";

export const PERSON_CATEGORIES = ["Employee", "VIP", "Visitor", "Blacklist"] as const;
export type PersonCategory = (typeof PERSON_CATEGORIES)[number];

export type EnrolTarget =
  | { kind: "existing"; personId: string }
  | { kind: "new"; displayName: string; surname?: string; category?: PersonCategory };

export interface EnrolResult {
  personId: string;
  displayName: string;
  /** A new person was added. */
  created: boolean;
  /** The template: the event's own (the camera's view), or made from its photo. */
  template: "event" | "photo";
}

/** What the server is asked to do. */
export function enrolBody(tenantId: string, eventId: string, target: EnrolTarget): Record<string, unknown> {
  if (target.kind === "existing") return { tenant_id: tenantId, event_id: eventId, person_id: target.personId };
  return {
    tenant_id: tenantId,
    event_id: eventId,
    person: {
      display_name: target.displayName.trim(),
      surname: (target.surname ?? "").trim(),
      category: target.category ?? "Employee",
    },
  };
}

export async function enrolFace(tenantId: string, eventId: string, target: EnrolTarget): Promise<EnrolResult> {
  const out = await api("/events/enrol", { method: "POST", body: JSON.stringify(enrolBody(tenantId, eventId, target)) });
  return {
    personId: String(out?.person?.id ?? ""),
    displayName: String(out?.person?.display_name ?? ""),
    created: out?.created === true,
    template: out?.template === "event" ? "event" : "photo",
  };
}

/** The most people listed for a search: a few more letters narrow it. */
export const PEOPLE_SHOWN = 50;

const fullKey = (p: Pick<PersonRow, "display_name" | "surname">) => sameNameKey(`${p.display_name ?? ""} ${p.surname ?? ""}`);

/** The people a search finds: by name or surname, any case; the first of all of them for none. */
export function matchingPeople(people: PersonRow[], query: string, limit = PEOPLE_SHOWN): PersonRow[] {
  const q = sameNameKey(query);
  return (q ? people.filter((p) => fullKey(p).includes(q)) : people).slice(0, limit);
}

/** Someone enrolled already with this full name: the new person may be them. */
export function sameNamed(people: PersonRow[], name: string, surname: string): PersonRow | null {
  if (!sameNameKey(name)) return null;
  const key = sameNameKey(`${name} ${surname}`);
  return people.find((p) => fullKey(p) === key || sameNameKey(p.display_name ?? "") === key) ?? null;
}

/** What enrolling did, in words. */
export function enrolledMessage(r: EnrolResult): string {
  return r.created ? `${r.displayName} enrolled from this face` : `This face was added to ${r.displayName}`;
}

export function useEnrolFace(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, target }: { eventId: string; target: EnrolTarget }) => enrolFace(tenantId, eventId, target),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      qc.invalidateQueries({ queryKey: ["enrollment-images", tenantId, r.personId] });
    },
  });
}
