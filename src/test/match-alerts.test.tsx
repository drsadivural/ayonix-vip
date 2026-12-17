/**
 * Match alerts: a recognition of somebody in the gallery pops up in the
 * console, once per person and camera a minute (not once per frame they are
 * seen in), and is listed under the bell in the top bar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  addSighting, categoryOf, DEFAULT_SETTINGS, loadSettings, markAllRead, saveSettings, SETTINGS_KEY, toSighting,
  unreadCount, type LogRow, type MatchAlert, type Sighting,
} from "@/lib/matchAlerts";

// ── the logic ────────────────────────────────────────────────────────────

const T0 = Date.parse("2026-12-17T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

function sighting(over: Partial<Sighting> = {}): Sighting {
  return {
    eventId: "e1", personId: "p-ada", name: "Ada", category: "Employee", cameraId: "cam-door", cameraName: "Front door",
    confidence: 0.9, photo: "/photo-1.jpg", at: at(0), ...over,
  };
}

describe("a match alert", () => {
  it("names the category a person's tags give, a Blacklist tag above all", () => {
    expect(categoryOf(["VIP", "Blacklist"])).toBe("Blacklist");
    expect(categoryOf(["vip"])).toBe("VIP");
    expect(categoryOf(["Employee"])).toBe("Employee");
    expect(categoryOf([])).toBe("Guest");
    expect(categoryOf(null)).toBe("Guest");
  });

  it("comes only from a match, with the camera's name as the device recorded it", () => {
    const row: LogRow = {
      id: "e9", created_at: at(0), camera_id: "cam-door", person_id: "p-ada", matched: true, confidence: 0.87,
      thumbnail_url: "/storage/v1/x.jpg", metadata: { camera_name: "Front door" },
      persons: { display_name: "Ada", tags: ["VIP"] },
    };
    expect(toSighting(row, (u) => (u ? `https://srv${u}` : null))).toEqual({
      eventId: "e9", personId: "p-ada", name: "Ada", category: "VIP", cameraId: "cam-door", cameraName: "Front door",
      confidence: 0.87, photo: "https://srv/storage/v1/x.jpg", at: at(0),
    });
    expect(toSighting({ ...row, matched: false })).toBeNull();          // an unknown face
    expect(toSighting({ ...row, person_id: null })).toBeNull();
    expect(toSighting({ ...row, camera_id: null, metadata: {} })?.cameraName).toBe("Webcam");
  });

  it("is one alert for the same person on the same camera within a minute, counted", () => {
    let r = addSighting([], sighting());
    expect(r.fresh).toBe(true);
    r = addSighting(r.alerts, sighting({ eventId: "e2", at: at(20), confidence: 0.95, photo: null }));
    expect(r.fresh).toBe(false);
    expect(r.alerts).toHaveLength(1);
    expect(r.alert).toMatchObject({ count: 2, confidence: 0.95, photo: "/photo-1.jpg", at: at(20), eventId: "e2" });

    // Another camera, or the same one a minute later: a new alert, on top.
    r = addSighting(r.alerts, sighting({ eventId: "e3", cameraId: "cam-hall", cameraName: "Hall", at: at(30) }));
    expect(r.fresh).toBe(true);
    r = addSighting(r.alerts, sighting({ eventId: "e4", at: at(200) }));
    expect(r.fresh).toBe(true);
    expect(r.alerts.map((a) => a.eventId)).toEqual(["e4", "e3", "e2"]);

    // The same event twice (the history and the live feed both had it): once.
    expect(addSighting(r.alerts, sighting({ eventId: "e4", at: at(200) })).alerts).toBe(r.alerts);
  });

  it("keeps the newer sighting's details when an older one arrives late", () => {
    let r = addSighting([], sighting({ eventId: "new", at: at(30), photo: "/new.jpg" }));
    r = addSighting(r.alerts, sighting({ eventId: "old", at: at(0), photo: "/old.jpg" }), undefined, true);
    expect(r.alert).toMatchObject({ eventId: "new", photo: "/new.jpg", count: 2, read: false });
  });

  it("counts unread ones until they are marked read; the history comes in read", () => {
    let alerts: MatchAlert[] = addSighting([], sighting({ eventId: "h", at: at(-500) }), undefined, true).alerts;
    expect(unreadCount(alerts)).toBe(0);
    alerts = addSighting(alerts, sighting({ eventId: "n", at: at(0) })).alerts;
    expect(unreadCount(alerts)).toBe(1);
    alerts = markAllRead(alerts);
    expect(unreadCount(alerts)).toBe(0);
    expect(markAllRead(alerts)).toBe(alerts);                         // nothing to change: same list
  });
});

describe("alert settings", () => {
  it("default to pop-ups on, sound and desktop off", () => {
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({ popups: true, sound: false, desktop: false });
  });

  it("are kept per browser, and survive bad or blocked storage", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveSettings({ popups: false, sound: true, desktop: false }, store);
    expect(loadSettings(store)).toEqual({ popups: false, sound: true, desktop: false });
    mem.set(SETTINGS_KEY, "{not json");
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    mem.set(SETTINGS_KEY, JSON.stringify({ sound: true, desktop: "yes" }));
    expect(loadSettings(store)).toEqual({ popups: true, sound: true, desktop: false });
    const blocked = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(loadSettings(blocked)).toEqual(DEFAULT_SETTINGS);
    expect(() => saveSettings(DEFAULT_SETTINGS, blocked)).not.toThrow();
  });
});

// ── in the console ───────────────────────────────────────────────────────

const TENANT = "11111111-1111-4111-8111-111111111111";
const rows: Record<string, LogRow> = {};
let history: LogRow[] = [];
let onInsert: ((payload: { new: Partial<LogRow> }) => Promise<void>) | null = null;

vi.mock("@/integrations/supabase/client", () => {
  const query = (table: string) => {
    const q: Record<string, unknown> = {};
    let byId: string | null = null;
    q.select = () => q;
    q.eq = (col: string, v: string) => {
      if (col === "id") byId = v;
      return q;
    };
    q.gte = () => q;
    q.order = () => q;
    q.limit = () => q;
    q.maybeSingle = async () => ({ data: byId ? rows[byId] ?? null : null, error: null });
    q.then = (resolve: (r: { data: LogRow[] }) => void) => resolve({ data: table === "verification_logs" ? history : [] });
    return q;
  };
  const channel = {
    on: (_t: string, _f: unknown, cb: typeof onInsert) => {
      onInsert = cb;
      return channel;
    },
    subscribe: (cb: (s: string) => void) => {
      cb("SUBSCRIBED");
      return channel;
    },
  };
  return { supabase: { from: query, channel: () => channel, removeChannel: () => {} } };
});

vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: TENANT } }) }));

// Radix's floating popover measures and repositions itself in a loop that
// jsdom cannot settle (a click took ~30 s here); a plain stand-in keeps the
// open/close contract the bell relies on. The real one is checked in Chromium.
vi.mock("@/components/ui/popover", async () => {
  const React = await import("react");
  const Ctx = React.createContext<{ open: boolean; set: (o: boolean) => void }>({ open: false, set: () => {} });
  return {
    Popover: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: React.ReactNode }) =>
      React.createElement(Ctx.Provider, { value: { open, set: onOpenChange } }, children),
    PopoverTrigger: ({ children }: { children: React.ReactElement<{ onClick?: () => void }> }) => {
      const { open, set } = React.useContext(Ctx);
      return React.cloneElement(children, { onClick: () => set(!open) });
    },
    PopoverContent: ({ children }: { children: React.ReactNode }) => {
      const { open, set } = React.useContext(Ctx);
      return open
        ? React.createElement("div", { role: "dialog", onKeyDown: (e: { key: string }) => e.key === "Escape" && set(false) }, children)
        : null;
    },
  };
});

vi.mock("sonner", () => {
  const toast = Object.assign(vi.fn(), { custom: vi.fn(), dismiss: vi.fn(), error: vi.fn() });
  return { toast, Toaster: () => null };
});

function logRow(id: string, over: Partial<LogRow> = {}): LogRow {
  return {
    id, created_at: new Date().toISOString(), camera_id: "cam-door", person_id: "p-ada", matched: true, confidence: 0.91,
    thumbnail_url: null, metadata: { camera_name: "Front door" }, persons: { display_name: "Ada", tags: ["VIP"] }, ...over,
  };
}

async function arrives(row: LogRow) {
  rows[row.id] = row;
  await act(async () => {
    await onInsert!({ new: { id: row.id, matched: row.matched, person_id: row.person_id } });
  });
}

async function renderConsole() {
  const { I18nProvider } = await import("@/contexts/I18nContext");
  const { MatchAlertsProvider } = await import("@/contexts/MatchAlertsContext");
  const { MatchAlertsBell } = await import("@/components/MatchAlertsBell");
  render(
    <MemoryRouter>
      <I18nProvider>
        <MatchAlertsProvider>
          <MatchAlertsBell />
        </MatchAlertsProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(onInsert).not.toBeNull());
}

describe("match alerts in the console", () => {
  beforeEach(async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast.custom).mockClear();
    onInsert = null;
    history = [logRow("old", { created_at: new Date(Date.now() - 600_000).toISOString(), person_id: "p-bob", persons: { display_name: "Bob", tags: [] } })];
    localStorage.clear();
  });

  it("pops up once for a new match, not for each sighting after it, nor for unknown faces", async () => {
    const { toast } = await import("sonner");
    await renderConsole();
    expect(screen.queryByTestId("alerts-unread")).toBeNull();          // the last day's matches come in read

    await arrives(logRow("e1"));
    expect(toast.custom).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.custom).mock.calls[0][1]).toMatchObject({ id: "match-p-ada-cam-door" });
    expect(screen.getByTestId("alerts-unread").textContent).toBe("1");

    await arrives(logRow("e2"));                                       // still in front of the camera
    await arrives(logRow("e3", { matched: false, person_id: null, persons: null }));   // somebody unknown
    expect(toast.custom).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("alerts-unread").textContent).toBe("1");

    await arrives(logRow("e4", { person_id: "p-cy", persons: { display_name: "Cy", tags: ["Blacklist"] } }));
    expect(toast.custom).toHaveBeenCalledTimes(2);
    expect(vi.mocked(toast.custom).mock.calls[1][1]).toMatchObject({ duration: 20_000 });   // a watchlist match stays up
    expect(screen.getByTestId("alerts-unread").textContent).toBe("2");
  });

  it("lists them under the bell, and opening it marks them read", async () => {
    await renderConsole();
    await arrives(logRow("e1"));
    const bell = screen.getByRole("button", { name: /Match alerts/ });
    fireEvent.click(bell);
    expect(await screen.findByText("Ada")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();                      // from the history
    expect(screen.getByTestId("alerts-unread").textContent).toBe("1"); // still marked while open
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("alerts-unread")).toBeNull());
  });

  it("stays quiet with pop-ups off, but still counts the match", async () => {
    const { toast } = await import("sonner");
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ popups: false, sound: false, desktop: false }));
    await renderConsole();
    await arrives(logRow("e1"));
    expect(toast.custom).not.toHaveBeenCalled();
    expect(screen.getByTestId("alerts-unread").textContent).toBe("1");
  });
});
