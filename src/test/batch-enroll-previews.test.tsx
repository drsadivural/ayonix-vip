/**
 * Regression tests for the batch-enrollment preview leak.
 *
 * The file lists used to call `URL.createObjectURL()` inline in the JSX, so
 * every render allocated a fresh blob URL for every visible row, and nothing
 * was ever revoked — each URL pinning a full-resolution image in memory. Both
 * enrollment modes re-render the list many times while working, so a large
 * batch could exhaust the tab.
 *
 * These assert the allocation is tied to the file selection rather than to
 * renders, and that everything is released.
 */
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Stub the component's collaborators ───────────────────────

vi.mock("@/hooks/useEnrollment", () => ({
  useCreatePerson: () => ({ mutateAsync: vi.fn() }),
  useUploadEnrollmentImage: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/contexts/TenantContext", () => ({
  useTenant: () => ({ currentTenant: { id: "tenant-1" } }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/hooks/useBatchDedupe", () => ({
  runBatchWithDedupe: vi.fn(async () => ({ summary: null })),
}));

import BatchEnrollDialog from "@/components/enrollment/BatchEnrollDialog";

// ── Object URL accounting ────────────────────────────────────

let created: string[];
let revoked: string[];
let nextId: number;

beforeEach(() => {
  created = [];
  revoked = [];
  nextId = 0;
  // jsdom does not implement these, so the stubs are both the implementation
  // and the instrumentation.
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: vi.fn(() => {
      const url = `blob:mock/${nextId++}`;
      created.push(url);
      return url;
    }),
    revokeObjectURL: vi.fn((url: string) => {
      revoked.push(url);
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeFiles(n: number): File[] {
  return Array.from(
    { length: n },
    (_, i) => new File([`img-${i}`], `person_${i}.jpg`, { type: "image/jpeg" }),
  );
}

/** Drive the hidden folder input the way the browser would. */
function selectFiles(container: HTMLElement, files: File[]) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input).toBeTruthy();
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
}

function renderDialog() {
  return render(<BatchEnrollDialog open onOpenChange={() => {}} />);
}

describe("BatchEnrollDialog preview object URLs", () => {
  it("creates exactly one URL per selected file", () => {
    const { baseElement } = renderDialog();
    selectFiles(baseElement as HTMLElement, makeFiles(5));

    expect(created).toHaveLength(5);
  });

  it("does not allocate more URLs when the component re-renders", () => {
    const { baseElement, rerender } = renderDialog();
    selectFiles(baseElement as HTMLElement, makeFiles(4));
    expect(created).toHaveLength(4);

    // This is the actual bug: allocation used to scale with render count, and
    // the enrollment pipeline re-renders the list many times per file.
    for (let i = 0; i < 10; i++) {
      rerender(<BatchEnrollDialog open onOpenChange={() => {}} />);
    }

    expect(created).toHaveLength(4);
  });

  it("revokes the previous URLs when a new folder is selected", () => {
    const { baseElement } = renderDialog();
    selectFiles(baseElement as HTMLElement, makeFiles(3));
    const first = [...created];

    selectFiles(baseElement as HTMLElement, makeFiles(2));

    expect(revoked).toEqual(expect.arrayContaining(first));
    expect(created).toHaveLength(5); // 3 then 2
  });

  it("revokes every URL when the dialog unmounts", () => {
    const { baseElement, unmount } = renderDialog();
    selectFiles(baseElement as HTMLElement, makeFiles(6));
    expect(revoked).toHaveLength(0);

    unmount();

    expect(revoked).toHaveLength(6);
    expect(new Set(revoked)).toEqual(new Set(created));
  });

  it("releases URLs when the dialog is closed", () => {
    const onOpenChange = vi.fn();
    const { baseElement } = render(
      <BatchEnrollDialog open onOpenChange={onOpenChange} />,
    );
    selectFiles(baseElement as HTMLElement, makeFiles(3));
    const urls = [...created];

    // The footer's Cancel button. Radix also renders its own "Close" control,
    // so match exactly rather than by substring.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(new Set(revoked)).toEqual(new Set(urls));
  });

  it("never leaves a URL created but unrevoked after a full open-select-close cycle", () => {
    const { baseElement, unmount } = renderDialog();
    selectFiles(baseElement as HTMLElement, makeFiles(4));
    selectFiles(baseElement as HTMLElement, makeFiles(4));
    unmount();

    expect(created).toHaveLength(8);
    expect(new Set(revoked)).toEqual(new Set(created));
  });
});
