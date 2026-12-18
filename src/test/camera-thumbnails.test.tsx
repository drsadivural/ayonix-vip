/**
 * Cameras: each tile shows its camera's last frame, which the camera's AI box
 * sends every minute (gateway-api POST /gateways/:id/thumbnails) and the page
 * reads again as often (src/hooks/useCameraThumbnails.ts).
 */
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  reads: [] as { table: string; column: string; value: string }[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => {
          h.reads.push({ table, column, value });
          return Promise.resolve({ data: h.rows, error: null });
        },
      }),
    }),
  },
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));

import { CameraThumbnail, frameTime } from "@/pages/Cameras";
import { THUMBNAIL_REFRESH_MS, thumbsByCamera, useCameraThumbnails } from "@/hooks/useCameraThumbnails";
import { SUPABASE_URL } from "@/lib/backend";
import type { CameraRow } from "@/hooks/useCameras";

const base = SUPABASE_URL.replace(/\/+$/, "");

function camera(over: Partial<CameraRow> = {}): CameraRow {
  return {
    id: "c1", tenant_id: "t1", name: "East Lobby", type: "RTSP", ip: "10.0.0.5", port: 554,
    onvif_username: null, onvif_password: null, rtsp_url: null, status: "ONLINE", resolution: null, fps: null,
    last_seen_at: new Date().toISOString(), gateway_id: "g1", xaddr: null, created_at: "", updated_at: "",
    edge_role: "detection", ...over,
  };
}

describe("camera thumbnails", () => {
  beforeEach(() => {
    h.rows = [];
    h.reads = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives each camera its last frame, at the server's address", () => {
    const at = "2026-12-18T09:30:00.000Z";
    expect(thumbsByCamera([
      { camera_id: "c1", url: "/storage/v1/object/sign/enrollment-images/camera-thumbnails/t1/c1.jpg?token=a", taken_at: at },
      { camera_id: "c2", url: null, taken_at: at },
    ])).toEqual({
      c1: { url: `${base}/storage/v1/object/sign/enrollment-images/camera-thumbnails/t1/c1.jpg?token=a`, at },
    });
  });

  it("reads the company's frames again every minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.rows = [{ camera_id: "c1", url: "/one.jpg?token=1", taken_at: "2026-12-18T09:30:00.000Z" }];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useCameraThumbnails(), { wrapper });

    await waitFor(() => expect(result.current.c1?.url).toBe(`${base}/one.jpg?token=1`));
    expect(h.reads).toEqual([{ table: "camera_thumbnails", column: "tenant_id", value: "t1" }]);
    expect(THUMBNAIL_REFRESH_MS).toBe(60_000);

    h.rows = [{ camera_id: "c1", url: "/one.jpg?token=2", taken_at: "2026-12-18T09:31:00.000Z" }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(THUMBNAIL_REFRESH_MS);
    });
    await waitFor(() => expect(result.current.c1?.url).toBe(`${base}/one.jpg?token=2`));
    expect(h.reads.length).toBe(2);
  });

  it("shows the last frame instead of an empty tile", () => {
    const at = "2026-12-18T09:30:00.000Z";
    render(<CameraThumbnail cam={camera()} thumb={{ url: "https://frs.example/one.jpg?token=1", at }} />);
    const img = screen.getByAltText("East Lobby preview");
    expect(img).toHaveAttribute("src", "https://frs.example/one.jpg?token=1");
    expect(img.getAttribute("title")).toBe(`Last frame, ${new Date(at).toLocaleString()}`);
    expect(img.className).not.toContain("blur");
  });

  it("dims the frame of a camera that is not online", () => {
    const cam = camera({ last_seen_at: new Date(Date.now() - 10 * 60_000).toISOString() });
    render(<CameraThumbnail cam={cam} thumb={{ url: "https://frs.example/one.jpg?token=1", at: cam.last_seen_at! }} />);
    expect(screen.getByAltText("East Lobby preview").className).toContain("blur");
  });

  it("shows the camera symbol until a frame has come", () => {
    render(<CameraThumbnail cam={camera()} thumb={null} />);
    expect(screen.queryByAltText("East Lobby preview")).toBeNull();
  });

  it("says when an offline camera's last frame was taken: the time today, else the day too", () => {
    const now = new Date(2026, 11, 18, 15, 0);
    expect(frameTime(new Date(2026, 11, 18, 13, 41).toISOString(), now))
      .toBe(new Date(2026, 11, 18, 13, 41).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    expect(frameTime(new Date(2026, 11, 16, 9, 5).toISOString(), now))
      .toBe(new Date(2026, 11, 16, 9, 5).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
    expect(frameTime("not a time", now)).toBeNull();
  });

  it("shows the newer frame when it comes", () => {
    const at = "2026-12-18T09:30:00.000Z";
    const { rerender } = render(<CameraThumbnail cam={camera()} thumb={{ url: "https://frs.example/one.jpg?token=1", at }} />);
    rerender(<CameraThumbnail cam={camera()} thumb={{ url: "https://frs.example/one.jpg?token=2", at }} />);
    expect(screen.getByAltText("East Lobby preview")).toHaveAttribute("src", "https://frs.example/one.jpg?token=2");
  });
});
