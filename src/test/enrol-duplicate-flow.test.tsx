/**
 * The enrolment dialog with someone already enrolled: before a new person is
 * created it asks, and does what the user chose. Merge adds the photos and
 * their templates to the existing record (no new person); "Enroll as new
 * person" creates one; Cancel goes back to the form with nothing saved.
 * Editing a person asks nothing. The faces and people are fictional.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DuplicateCandidate } from "@/lib/enrolDuplicates";

const h = vi.hoisted(() => ({
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  upload: vi.fn(),
  findDuplicates: vi.fn(),
  fillPersonDetails: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

const UNIT = Array.from({ length: 8 }, (_, i) => (i === 0 ? 1 : 0));

vi.mock("@/components/enrollment/ImageMethodPanel", () => ({
  default: ({ onAddFaces }: { onAddFaces: (f: unknown[]) => void }) => (
    <button
      type="button"
      onClick={() => onAddFaces([{ id: "f1", thumbnail: "blob:face", blob: new Blob(["face"]), embedding: UNIT, confidence: 0.99, source: "image" }])}
    >
      add face
    </button>
  ),
}));
vi.mock("@/components/enrollment/CameraMethodPanel", () => ({ default: () => null }));
vi.mock("@/components/enrollment/VideoMethodPanel", () => ({ default: () => null }));
vi.mock("@/components/enrollment/LearnedFaces", () => ({ default: () => null }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/hooks/useEnrollment", () => ({
  useCreatePerson: () => ({ mutateAsync: h.createPerson }),
  useUpdatePerson: () => ({ mutateAsync: h.updatePerson }),
  usePersonImages: () => ({ data: [] }),
  useDeleteEnrollmentImage: () => ({ mutateAsync: vi.fn() }),
  uploadEnrollmentPhoto: h.upload,
}));
vi.mock("@/lib/enrolDuplicates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/enrolDuplicates")>()),
  findDuplicates: h.findDuplicates,
  fillPersonDetails: h.fillPersonDetails,
}));
vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  Object.assign(chain, {
    select: () => chain,
    update: () => chain,
    delete: () => chain,
    eq: () => chain,
    limit: () => chain,
    single: async () => ({ data: { embedding: UNIT }, error: null }),
    then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res),
  });
  return { supabase: { from: () => chain } };
});
vi.mock("@/lib/apiAuth", () => ({
  getAuthHeaders: async () => ({ "Content-Type": "application/json" }),
  AuthSessionError: class extends Error {},
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));
vi.mock("sonner", () => ({ toast: { success: h.toastSuccess, error: h.toastError, warning: vi.fn(), info: vi.fn() } }));

import CreatePersonDialog from "@/components/enrollment/CreatePersonDialog";

const ADA: DuplicateCandidate = {
  personId: "p-ada",
  displayName: "Ada Lane",
  faceConfidence: 0.98,
  sameName: true,
  tags: ["Employee"],
  createdAt: "2026-12-01T10:00:00Z",
  email: null,
  phone: "555 0100",
  notes: null,
  externalId: null,
};

let fetchMock: ReturnType<typeof vi.fn>;
const registered = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith("/register"))
    .map(([, init]) => JSON.parse((init as RequestInit).body as string).person_id);

function renderDialog(props: Partial<Parameters<typeof CreatePersonDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onEnrolled = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CreatePersonDialog open onOpenChange={onOpenChange} onEnrolled={onEnrolled} {...props} />
    </QueryClientProvider>,
  );
  return { onOpenChange, onEnrolled };
}

async function fillAndEnroll(first = "Ada", last = "Lane", email = "") {
  fireEvent.change(screen.getByPlaceholderText("First name"), { target: { value: first } });
  fireEvent.change(screen.getByPlaceholderText("Last name"), { target: { value: last } });
  if (email) fireEvent.change(screen.getByPlaceholderText("email@example.com"), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: "add face" }));
  const enroll = screen.getByRole("button", { name: /Enroll Person|Update & Re-enroll/ });
  await waitFor(() => expect(enroll).toBeEnabled());
  fireEvent.click(enroll);
}

beforeEach(() => {
  h.createPerson.mockImplementation(async (p: { display_name: string }) => ({ id: "p-new", ...p }));
  h.updatePerson.mockResolvedValue({});
  h.upload.mockImplementation(async (_t: string, personId: string) => ({ id: `img-${personId}` }));
  h.findDuplicates.mockResolvedValue({ candidates: [ADA], faceChecked: true });
  h.fillPersonDetails.mockResolvedValue(undefined);
  fetchMock = vi.fn(async (url: string) => {
    if (String(url).endsWith("/provider-status")) {
      return new Response(JSON.stringify({ provider: "ayonix", has_detect: true, has_embed: true }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  // jsdom has no object URLs; the dialog releases its faces' pictures on closing.
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the ways to enroll", () => {
  it("are Image, Camera and Video: YouTube is gone", () => {
    renderDialog();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Image", "Camera", "Video"]);
    expect(screen.queryByText(/youtube/i)).not.toBeInTheDocument();
  });
});

describe("enrolling someone already enrolled", () => {
  it("asks first, with the face and the name, before creating anyone", async () => {
    renderDialog();
    await fillAndEnroll();
    expect(await screen.findByTestId("duplicate-dialog")).toBeInTheDocument();
    const [query] = h.findDuplicates.mock.calls[0];
    expect(query).toMatchObject({ tenantId: "t1", displayName: "Ada Lane", offline: false });
    expect(query.probes).toHaveLength(1);
    expect(query.probes[0].embedding).toEqual(UNIT);
    expect(h.createPerson).not.toHaveBeenCalled();
  });

  it("merges: the photo and its template go to the existing record, its missing details filled in", async () => {
    const { onEnrolled, onOpenChange } = renderDialog();
    await fillAndEnroll("Ada", "Lane", "ada@example.com");
    fireEvent.click(await screen.findByRole("button", { name: /Merge into existing record/ }));
    await waitFor(() => expect(onEnrolled).toHaveBeenCalledWith({ id: "p-ada", displayName: "Ada Lane" }));
    expect(h.createPerson).not.toHaveBeenCalled();
    expect(h.upload).toHaveBeenCalledWith("t1", "p-ada", expect.anything());
    expect(registered()).toEqual(["p-ada"]);
    // The email it lacked; its phone stays.
    expect(h.fillPersonDetails).toHaveBeenCalledWith("p-ada", "t1", { email: "ada@example.com" }, false);
    expect(h.toastSuccess).toHaveBeenCalledWith("Added 1 photo to Ada Lane");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("enrolls a new person when told to", async () => {
    const { onEnrolled } = renderDialog();
    await fillAndEnroll();
    fireEvent.click(await screen.findByRole("button", { name: /Enroll as new person/ }));
    await waitFor(() => expect(onEnrolled).toHaveBeenCalledWith({ id: "p-new", displayName: "Ada Lane" }));
    expect(h.createPerson).toHaveBeenCalledTimes(1);
    expect(registered()).toEqual(["p-new"]);
    expect(h.fillPersonDetails).not.toHaveBeenCalled();
  });

  it("goes back to the form on Cancel, with nothing saved", async () => {
    const { onEnrolled, onOpenChange } = renderDialog();
    await fillAndEnroll();
    fireEvent.click(within(await screen.findByTestId("duplicate-dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("duplicate-dialog")).not.toBeInTheDocument());
    expect(h.createPerson).not.toHaveBeenCalled();
    expect(h.upload).not.toHaveBeenCalled();
    expect(onEnrolled).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    // The form keeps what was typed, ready to enroll again.
    expect(screen.getByPlaceholderText("First name")).toHaveValue("Ada");
    await waitFor(() => expect(screen.getByRole("button", { name: "Enroll Person" })).toBeEnabled());
  });

  it("enrolls at once when no one matches", async () => {
    h.findDuplicates.mockResolvedValue({ candidates: [], faceChecked: true });
    const { onEnrolled } = renderDialog();
    await fillAndEnroll("Cara", "Diaz");
    await waitFor(() => expect(onEnrolled).toHaveBeenCalledWith({ id: "p-new", displayName: "Cara Diaz" }));
    expect(screen.queryByTestId("duplicate-dialog")).not.toBeInTheDocument();
  });

  it("asks nothing when editing a person", async () => {
    const { onEnrolled } = renderDialog({ editPerson: { id: "p-ada", display_name: "Ada Lane", surname: "Lane", tags: ["Employee"] } });
    await fillAndEnroll();
    await waitFor(() => expect(onEnrolled).toHaveBeenCalledWith({ id: "p-ada", displayName: "Ada Lane" }));
    expect(h.findDuplicates).not.toHaveBeenCalled();
    expect(h.createPerson).not.toHaveBeenCalled();
  });
});
