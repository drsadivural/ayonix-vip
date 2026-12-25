/**
 * Cameras: a face a camera saw is enrolled into someone enrolled already, or
 * as a new person (EnrolFaceDialog, gateway-api /events/enrol). The people
 * here are fictional.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

const h = vi.hoisted(() => ({
  calls: [] as { path: string; body: Record<string, unknown> }[],
  answer: (async () => ({})) as (c: { path: string; body: Record<string, unknown> }) => Promise<unknown>,
  people: [] as unknown[],
  faces: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: null }, error: null }) },
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
  },
}));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/useEnrollment", () => ({ usePersons: () => ({ data: h.people, isLoading: false }) }));
vi.mock("@/hooks/usePersonThumbnails", () => ({ usePersonThumbnails: () => ({ photos: {}, refresh: () => {} }) }));
vi.mock("@/hooks/useCameraFaces", () => ({ useCameraFaces: () => ({ faces: h.faces, loading: false, live: true }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/hooks/useGateways", () => ({
  api: (path: string, opts: { body?: string } = {}) => {
    const call = { path, body: JSON.parse(opts.body ?? "{}") };
    h.calls.push(call);
    return h.answer(call);
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { enrolBody, enrolledMessage, matchingPeople, sameNamed } from "@/hooks/useEnrolFace";
import { EnrolFaceDialog } from "@/components/cameras/EnrolFaceDialog";
import { CameraFaces } from "@/components/cameras/CameraFaces";
import { enrolledPhotoPath, enrolledQuality, parseEnrolRequest } from "../../supabase/functions/_shared/events";
import type { CameraFace } from "@/hooks/useCameraFaces";
import type { PersonRow } from "@/hooks/useEnrollment";

const EVENT = "0b7e1f4a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const ADA = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

function person(id: string, display_name: string, surname = "", tags: string[] = ["Employee"]): PersonRow {
  return {
    id, tenant_id: "t1", display_name, surname, email: null, phone: null, notes: null, external_id: null,
    tags, status: "enrolled", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  };
}
const face = (over: Partial<CameraFace> = {}): CameraFace => ({
  id: EVENT, at: new Date(Date.now() - 60_000).toISOString(), personId: null, name: null, matched: false, confidence: 0,
  photo: "https://frs.example/face.jpg", ...over,
});

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  h.calls = [];
  h.answer = async () => ({ ok: true, created: true, template: "event", person: { id: "new-1", display_name: "Lena Ford" } });
  h.people = [person(ADA, "Ada", "Lane"), person("2b", "Bram", "Holt", ["Visitor"]), person("3c", "Cleo", "Marsh")];
  h.faces = [];
  vi.mocked(toast.success).mockClear();
});

describe("what the server is asked (gateway-api /events/enrol)", () => {
  it("takes someone enrolled, or a new person with a name and category", () => {
    expect(parseEnrolRequest({ tenant_id: "t1", event_id: EVENT, person_id: ADA })).toEqual({
      tenantId: "t1", eventId: EVENT, personId: ADA, person: null,
    });
    expect(parseEnrolRequest({ tenant_id: "t1", event_id: EVENT, person: { display_name: "  Lena   Ford ", surname: " ", category: "VIP" } })).toEqual({
      tenantId: "t1", eventId: EVENT, personId: null, person: { display_name: "Lena Ford", surname: "", tags: ["VIP"] },
    });
    // Category left out: an employee, as the enrolment form's default.
    expect(parseEnrolRequest({ tenant_id: "t1", event_id: EVENT, person: { display_name: "Lena" } })).toMatchObject({ person: { tags: ["Employee"] } });
  });

  it("refuses what it cannot do", () => {
    const refused = (b: unknown) => "error" in (parseEnrolRequest(b) as object);
    expect(refused(null)).toBe(true);
    expect(refused({ event_id: EVENT, person_id: ADA })).toBe(true); // no company
    expect(refused({ tenant_id: "t1", event_id: "x", person_id: ADA })).toBe(true); // not an event id
    expect(refused({ tenant_id: "t1", event_id: EVENT })).toBe(true); // nobody to enrol into
    expect(refused({ tenant_id: "t1", event_id: EVENT, person_id: ADA, person: { display_name: "Lena" } })).toBe(true); // both
    expect(refused({ tenant_id: "t1", event_id: EVENT, person_id: "ada" })).toBe(true);
    expect(refused({ tenant_id: "t1", event_id: EVENT, person: { display_name: "   " } })).toBe(true);
    expect(refused({ tenant_id: "t1", event_id: EVENT, person: { display_name: "Lena", category: "Boss" } })).toBe(true);
    expect(refused({ tenant_id: "t1", event_id: EVENT, person: { display_name: "x".repeat(201) } })).toBe(true);
  });

  it("keeps the photo with the person's others, at the face's own quality where the device measured it", () => {
    expect(enrolledPhotoPath("t1", ADA, "p1")).toBe(`t1/${ADA}/p1.jpg`);
    expect(enrolledQuality({ quality: 0.83 }, 10_000)).toBe(83);
    expect(enrolledQuality({ quality: 7 }, 250_000)).toBe(60); // not a 0..1 quality: from the size, as an upload
    expect(enrolledQuality(null, 2_000_000)).toBe(100);
  });

  it("is sent the choice the dialog made", () => {
    expect(enrolBody("t1", EVENT, { kind: "existing", personId: ADA })).toEqual({ tenant_id: "t1", event_id: EVENT, person_id: ADA });
    expect(enrolBody("t1", EVENT, { kind: "new", displayName: " Lena ", category: "Visitor" })).toEqual({
      tenant_id: "t1", event_id: EVENT, person: { display_name: "Lena", surname: "", category: "Visitor" },
    });
    expect(enrolledMessage({ personId: "x", displayName: "Lena Ford", created: true, template: "event" })).toBe("Lena Ford enrolled from this face");
    expect(enrolledMessage({ personId: "x", displayName: "Ada", created: false, template: "photo" })).toBe("This face was added to Ada");
  });
});

describe("finding the person", () => {
  it("searches names and surnames in any case and spacing", () => {
    const people = h.people as PersonRow[];
    expect(matchingPeople(people, "lane").map((p) => p.display_name)).toEqual(["Ada"]);
    expect(matchingPeople(people, "  ADA  lane ").map((p) => p.display_name)).toEqual(["Ada"]);
    expect(matchingPeople(people, "").length).toBe(3);
    expect(matchingPeople(people, "", 2).length).toBe(2);
    expect(sameNamed(people, "ada", "LANE")?.id).toBe(ADA);
    expect(sameNamed(people, "Ada Lane", "")?.id).toBe(ADA);
    expect(sameNamed(people, "Ada", "Smith")).toBeNull();
    expect(sameNamed(people, " ", "Lane")).toBeNull();
  });
});

describe("the Enroll dialog", () => {
  it("adds a recognised face to that person by default", async () => {
    const onClose = vi.fn();
    wrap(<EnrolFaceDialog face={face({ matched: true, personId: ADA, name: "Ada", confidence: 0.87 })} tenantId="t1" onClose={onClose} />);
    expect(screen.getByText("Recognised as Ada")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Existing person" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Ada Lane");
    h.answer = async () => ({ ok: true, created: false, template: "event", person: { id: ADA, display_name: "Ada" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enroll" })));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(h.calls).toEqual([{ path: "/events/enrol", body: { tenant_id: "t1", event_id: EVENT, person_id: ADA } }]);
    expect(toast.success).toHaveBeenCalledWith("This face was added to Ada");
  });

  it("enrols an unknown face as a new person", async () => {
    const onClose = vi.fn();
    wrap(<EnrolFaceDialog face={face()} tenantId="t1" onClose={onClose} />);
    expect(screen.getByText("Unknown: nobody matched")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "New person" }).getAttribute("aria-checked")).toBe("true");
    const enrolButton = screen.getByRole("button", { name: "Enroll" });
    expect((enrolButton as HTMLButtonElement).disabled).toBe(true); // no name yet
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Lena" } });
    fireEvent.change(screen.getByLabelText("Surname"), { target: { value: "Ford" } });
    fireEvent.click(screen.getByRole("radio", { name: "VIP" }));
    await act(async () => fireEvent.click(enrolButton));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(h.calls[0].body).toEqual({ tenant_id: "t1", event_id: EVENT, person: { display_name: "Lena", surname: "Ford", category: "VIP" } });
    expect(toast.success).toHaveBeenCalledWith("Lena Ford enrolled from this face");
  });

  it("says when the new person's name is enrolled already, and adds the face to them instead", async () => {
    wrap(<EnrolFaceDialog face={face()} tenantId="t1" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Surname"), { target: { value: "lane" } });
    expect(screen.getByRole("status").textContent).toContain("Ada Lane is enrolled already.");
    fireEvent.click(screen.getByRole("button", { name: "Add this face to them instead" }));
    expect(screen.getByRole("radio", { name: "Existing person" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Ada Lane");
  });

  it("searches the people enrolled", () => {
    wrap(<EnrolFaceDialog face={face()} tenantId="t1" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Existing person" }));
    expect(screen.getAllByRole("option").length).toBe(3);
    fireEvent.change(screen.getByLabelText("Search by name"), { target: { value: "holt" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["BBram HoltVisitor"]);
    fireEvent.change(screen.getByLabelText("Search by name"), { target: { value: "zed" } });
    expect(screen.getByText("Nobody enrolled has that name.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Enroll" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the server's refusal and stays open", async () => {
    const onClose = vi.fn();
    h.answer = async () => {
      throw new Error("No face could be found in this photo, so it cannot be enrolled");
    };
    wrap(<EnrolFaceDialog face={face()} tenantId="t1" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Lena" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enroll" })));
    expect((await screen.findByRole("alert")).textContent).toBe("No face could be found in this photo, so it cannot be enrolled");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("the camera's faces", () => {
  it("open the Enroll dialog from a face's +, for whoever may enrol", () => {
    h.faces = [face({ matched: true, personId: ADA, name: "Ada", confidence: 0.9 }), face({ id: "e2" })];
    wrap(<CameraFaces cameraId="c1" cameraName="Front door" enrolFor="t1" />);
    expect(screen.getByText(/Click a face for its details, or \+ to enroll it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enroll this unknown face" }));
    expect(screen.getByTestId("enrol-face-dialog")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "New person" }).getAttribute("aria-checked")).toBe("true");
  });

  it("open a face's details when clicked: who, how sure, which camera", () => {
    h.faces = [face({ matched: true, personId: ADA, name: "Ada", confidence: 0.9 }), face({ id: "e2" })];
    wrap(<CameraFaces cameraId="c1" cameraName="Front door" enrolFor="t1" />);
    fireEvent.click(screen.getByRole("button", { name: /^Details: Ada/ }));
    const details = screen.getByTestId("event-face-dialog");
    expect(details.textContent).toContain("Ada");
    expect(details.textContent).toContain("90.0% match");
    // An event that did not record its camera says the camera it came from.
    expect(details.textContent).toContain("Front door");
    expect(details.textContent).toContain("1 of 2 seen by Front door");
    // The next face, the unknown one, is a step away.
    fireEvent.click(screen.getByRole("button", { name: /Older/ }));
    expect(screen.getByTestId("event-face-dialog").textContent).toContain("2 of 2");
  });

  it("enrol a face from its details, which close for the Enroll dialog", () => {
    h.faces = [face({ id: "e2" })];
    wrap(<CameraFaces cameraId="c1" cameraName="Front door" enrolFor="t1" />);
    fireEvent.click(screen.getByRole("button", { name: /^Details: Unknown/ }));
    fireEvent.click(screen.getByRole("button", { name: "Enroll this face" }));
    expect(screen.queryByTestId("event-face-dialog")).toBeNull();
    expect(screen.getByTestId("enrol-face-dialog")).toBeTruthy();
  });

  it("show their details, and cannot be enrolled, to whoever may not enrol", () => {
    h.faces = [face()];
    wrap(<CameraFaces cameraId="c1" cameraName="Front door" />);
    expect(screen.queryByRole("button", { name: /Enroll/ })).toBeNull();
    expect(screen.getByText(/Click a face for its details\./)).toBeTruthy();
    expect(screen.queryByText(/to enroll it/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Details: Unknown/ }));
    expect(screen.getByTestId("event-face-dialog")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enroll this face" })).toBeNull();
  });
});
