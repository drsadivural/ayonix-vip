/** Settings → Privacy and Security, one's own second step: what is asked before something is deleted or required. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  can: true, aal: "aal2", calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, unknown>,
  factors: [] as Record<string, unknown>[], mfa: [] as [string, unknown][], codeOk: false,
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => h.can, logout: vi.fn(), session: { access_token: `x.${btoa(JSON.stringify({ aal: h.aal }))}.x`, user: { id: "u1" } } }),
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/integrations/supabase/client", () => {
  const rows = (table: string) => {
    const q: Record<string, unknown> = { then: (f: (v: unknown) => unknown) => Promise.resolve({ data: h.answers[table] ?? [], error: null }).then(f) };
    for (const m of ["select", "eq", "order", "limit", "or"]) q[m] = (...a: unknown[]) => { if (m === "or") h.calls.push(["or", { filter: a[0] }]); return q; };
    return q;
  };
  return {
    supabase: {
      from: rows,
      rpc: async (fn: string, args: Record<string, unknown>) => { h.calls.push([fn, args]); return { data: h.answers[fn] ?? null, error: null }; },
      auth: { mfa: {
        listFactors: async () => ({ data: { all: h.factors, totp: h.factors.filter((f) => f.status === "verified") }, error: null }),
        enroll: async (x: unknown) => { h.mfa.push(["enroll", x]); return { data: { id: "new", totp: { qr_code: "data:image/svg+xml;utf-8,<svg/>", secret: "SECRETKEY" } }, error: null }; },
        unenroll: async (x: unknown) => { h.mfa.push(["unenroll", x]); return { data: {}, error: null }; },
        challengeAndVerify: async (x: unknown) => { h.mfa.push(["verify", x]); return h.codeOk ? { error: null } : { error: { code: "mfa_verification_failed", message: "Invalid TOTP code entered" } }; },
      } },
    },
  };
});

import AccountSecurityPage from "@/pages/AccountSecurityPage";
import { MfaPolicyPanel } from "@/components/security/MfaPolicyPanel";
import { RetentionPanel } from "@/components/security/RetentionPanel";
import { stricter } from "@/components/security/data";
import { SECURITY_DICTIONARIES } from "@/components/security/strings";
import { periodGone, previousGone } from "@/components/reports/present";
import type { ReportData } from "@/components/reports/data";
import { I18nProvider } from "@/contexts/I18nContext";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
const show = (page: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}><I18nProvider><MemoryRouter>{page}</MemoryRouter></I18nProvider></QueryClientProvider>);
const called = (fn: string) => h.calls.filter(([f]) => f === fn).map(([, a]) => a);
const status = (over = {}) => ({ policy: null, holds: [], runs: [], files_waiting: 0, files_failed: 0, scheduler: true, file_worker: true, ...over });

beforeEach(() => {
  Object.assign(h, { can: true, aal: "aal2", calls: [], factors: [], mfa: [], codeOk: false, answers: {
    retention_status: status(),
    retention_preview: { events: { due: 1200, kept: 7, total: 5000, oldest: null }, alerts: { due: 0, kept: 0, total: 0, oldest: null }, incidents: { due: 0, kept: 0, total: 0, oldest: null }, messages: { due: 0, kept: 0, total: 0, oldest: null } },
    sign_in_security: { policy: "optional", from: null, members: [{ user_id: "u1", name: "A", enrolled: true, required: false }, { user_id: "u2", name: "B", enrolled: false, required: false }] },
  } });
});

describe("retention", () => {
  it("keeps everything until chosen, and shows what would go before saving", async () => {
    show(<RetentionPanel />);
    expect(await screen.findAllByText("Kept for ever")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Review and save" })).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: /Recognition events/ }));
    fireEvent.change(screen.getByLabelText("Recognition events: days"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }));
    const preview = await screen.findByTestId("ret-preview");
    expect(preview).toHaveTextContent("1,200 of 5,000 are due today");
    expect(preview).toHaveTextContent("7 older ones stay");
    expect(screen.getByText(/Deleting starts in one day/)).toBeInTheDocument();
    expect(called("retention_save")).toEqual([]);
    fireEvent.click(screen.getByTestId("ret-save"));
    await waitFor(() => expect(called("retention_save")).toEqual([{ p_tenant: "t1", p_events: 30, p_alerts: null, p_incidents: null, p_messages: null }]));
  });

  it("refuses days the server would, an empty box included", async () => {
    show(<RetentionPanel />);
    fireEvent.click(await screen.findByRole("switch", { name: /Closed incidents/ }));
    for (const bad of ["29", "", "3651", "45.5"]) {
      fireEvent.change(screen.getByLabelText("Closed incidents: days"), { target: { value: bad } });
      expect(screen.getByRole("button", { name: "Review and save" })).toBeDisabled();
    }
  });

  it("says when nothing is being deleted although it should", async () => {
    h.answers.retention_status = status({ scheduler: false, file_worker: false, files_waiting: 12, files_failed: 3, policy: { events_days: 30, alerts_days: null, incidents_days: null, messages_days: null, starts_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", updated_by_name: "Ada" } });
    show(<RetentionPanel />);
    expect(await screen.findByText(/scheduler is not running/)).toBeInTheDocument();
    expect(screen.getByText(/12 of their files are still stored/)).toBeInTheDocument();
    expect(screen.getByText(/3 files could not be deleted/)).toBeInTheDocument();
  });

  it("is an administrator's: others are told so, and nothing is asked", () => {
    h.can = false;
    show(<RetentionPanel />);
    expect(screen.getByText(/Only an administrator/)).toBeInTheDocument();
    expect(h.calls).toEqual([]);
  });

  it("knows a stricter rule from a milder one", () => {
    const days = (events: number | null) => ({ events, alerts: null, incidents: null, messages: null });
    expect([stricter(days(30), days(null)), stricter(days(30), days(60)), stricter(days(60), days(30)), stricter(days(null), days(30))]).toEqual([true, true, false, false]);
  });
});

describe("legal holds", () => {
  it("does not turn an unfinished person search into a hold on everything", async () => {
    h.answers.persons = [{ id: "p1", display_name: "Ada", surname: "Lovelace" }];
    show(<RetentionPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Place a hold" }));
    const form = within(await screen.findByTestId("hold-form"));
    fireEvent.change(form.getByLabelText("Name or case number"), { target: { value: "Case 7" } });
    fireEvent.change(form.getByLabelText("Reason"), { target: { value: "Court" } });
    fireEvent.change(form.getByLabelText("Person"), { target: { value: "Ad,a)" } });
    expect(form.getByRole("button", { name: "Place a hold" })).toBeDisabled();
    fireEvent.click(await form.findByRole("button", { name: "Ada Lovelace" }));
    expect(called("or")[0]).toEqual({ filter: "display_name.ilike.%Ad a %,surname.ilike.%Ad a %" });
    fireEvent.change(form.getByLabelText("Up to and including"), { target: { value: "2026-12-24" } });
    fireEvent.click(form.getByRole("button", { name: "Place a hold" }));
    await waitFor(() => expect(called("legal_hold_create")).toHaveLength(1));
    // The last day is included: the hold ends as the next one begins.
    expect(called("legal_hold_create")[0]).toMatchObject({ p_person: "p1", p_site: null, p_cameras: null, p_since: null, p_until: new Date(2026, 11, 25).toISOString() });
  });

  it("releases one only with a reason", async () => {
    h.answers.retention_status = status({ holds: [{ id: "h1", name: "Case 7", reason: "Court", covers: "", since: null, until: null, created_at: "2026-01-01T00:00:00Z", created_by_name: "Ada", released_at: null, released_by_name: null, release_reason: null }] });
    show(<RetentionPanel />);
    expect(await screen.findByTestId("hold")).toHaveTextContent("Everything the company has");
    fireEvent.click(screen.getByRole("button", { name: "Release: Case 7" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("button", { name: "Release" })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "Settled" } });
    fireEvent.click(dialog.getByRole("button", { name: "Release" }));
    await waitFor(() => expect(called("legal_hold_release")).toEqual([{ p_id: "h1", p_reason: "Settled" }]));
  });
});

describe("the second step", () => {
  it("cannot be required by someone without it", async () => {
    h.aal = "aal1";
    show(<MfaPolicyPanel />);
    expect(await screen.findByLabelText("Required for everyone")).toBeDisabled();
    expect(screen.getByText(/Set up your own second step before/)).toBeInTheDocument();
  });

  it("is required from the day chosen", async () => {
    show(<MfaPolicyPanel />);
    expect(await screen.findByText(/1 of 2 people/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Required for everyone"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(called("mfa_policy_save")).toEqual([{ p_tenant: "t1", p_policy: "everyone", p_grace_days: 14 }]));
  });

  it("is added only once a code was right, clearing away a start that was never finished", async () => {
    h.factors = [{ id: "old", status: "unverified", friendly_name: "My phone" }];
    show(<AccountSecurityPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add an authenticator" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByTestId("enrol-secret")).toHaveTextContent("SECRETKEY");
    expect(h.mfa[0]).toEqual(["unenroll", { factorId: "old" }]);
    // As the apps show it, with a space.
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "123 456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That code is not right");
    expect(h.mfa.at(-1)).toEqual(["verify", { factorId: "new", code: "123456" }]);
    h.codeOk = true;
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(screen.queryByTestId("enrol-form")).not.toBeInTheDocument());
  });
});

it("a report compares with no period that was partly deleted", () => {
  const r = { since: "2026-06-08T00:00:00Z", until: "2026-06-15T00:00:00Z", events_gone_before: "2026-06-03T00:00:00Z", alerts_gone_before: null } as ReportData;
  expect([previousGone(r, "events"), previousGone(r, "alerts"), periodGone(r)]).toEqual([true, false, null]);
  expect(previousGone({ ...r, events_gone_before: "2026-06-01T00:00:00Z" }, "events")).toBe(false);
  expect(periodGone({ ...r, events_gone_before: "2026-06-10T00:00:00Z" })).toBe("2026-06-10T00:00:00Z");
});

it("has every text in five languages, with the same blanks", () => {
  const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
  for (const [lang, d] of Object.entries(SECURITY_DICTIONARIES))
    for (const [k, v] of Object.entries(SECURITY_DICTIONARIES.en)) expect(blanks(d[k as keyof typeof d]), `${lang} ${k}`).toBe(blanks(v));
});
