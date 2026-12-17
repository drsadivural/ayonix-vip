/**
 * Live view of cameras on AI boxes: the server's relay is where the console
 * finds it, an AI box's camera counts as online only while its device says
 * so, the faces in each frame are drawn with who they are, and the camera's
 * recent faces are listed beside it.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { resolveRelayUrl } from "@/lib/backend";
import { EDGE_STALE_MS, isEdgeCamera, liveStatus } from "@/lib/cameraStatus";
import { drawFaces, faceLabel, frameLatency, parseFaces } from "@/lib/relayClient";
import { mapFace, photoUrl, type CameraFace } from "@/hooks/useCameraFaces";

vi.mock("@/hooks/useCameraFaces", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useCameraFaces")>();
  return { ...real, useCameraFaces: vi.fn() };
});

const BOX = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("where the relay is", () => {
  it("is a path on the console's own address, as the server's /env.js says", () => {
    expect(resolveRelayUrl("/relay", "https://192.168.3.10:9443")).toBe("https://192.168.3.10:9443/relay");
    expect(resolveRelayUrl("https://relay.example.com/", "https://frs.example.com")).toBe("https://relay.example.com");
    expect(resolveRelayUrl(undefined, "https://frs.example.com")).toBeNull();
    expect(resolveRelayUrl("javascript:alert(1)", "https://frs.example.com")).toBeNull();
  });
});

describe("a frame's age", () => {
  it("is read from its 32-bit stamp, and not shown when the clocks disagree", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    const stamp = (now - 180) % 2 ** 32; // as the device writes it
    expect(frameLatency(stamp, now)).toBe(180);
    // Across the 32-bit wrap.
    const later = 2 ** 32 * 418 + 40;
    expect(frameLatency(2 ** 32 - 60, later)).toBe(100);
    // The device's clock ahead of the browser's, or far behind: unknown.
    expect(frameLatency((now + 500) % 2 ** 32, now)).toBeNull();
    expect(frameLatency((now - 120_000) % 2 ** 32, now)).toBeNull();
  });
});

describe("an AI box's camera status", () => {
  const now = Date.parse("2026-12-17T10:00:00Z");
  const cam = { status: "ONLINE" as const, edge_role: "detection" as const, gateway_id: BOX };

  it("is online while its device keeps saying so, and offline once it stops", () => {
    expect(liveStatus({ ...cam, last_seen_at: new Date(now - 30_000).toISOString() }, now)).toBe("ONLINE");
    expect(liveStatus({ ...cam, last_seen_at: new Date(now - EDGE_STALE_MS - 1).toISOString() }, now)).toBe("OFFLINE");
    expect(liveStatus({ ...cam, last_seen_at: null }, now)).toBe("OFFLINE");
  });

  it("leaves other cameras' status as it is", () => {
    expect(liveStatus({ status: "ONLINE", edge_role: null, gateway_id: BOX, last_seen_at: null }, now)).toBe("ONLINE");
    expect(liveStatus({ ...cam, status: "ERROR", last_seen_at: null }, now)).toBe("ERROR");
    expect(isEdgeCamera({ edge_role: "recognition", gateway_id: null })).toBe(false);
  });
});

describe("the faces in a frame", () => {
  const msg = {
    type: "faces",
    seq: 7,
    size: [960, 540],
    faces: [
      { box: [100, 50, 80, 100], kind: "match", name: "山田 太郎", confidence: 0.873, track: 1 },
      { box: [500, 200, 60, 70], kind: "unknown", track: 2 },
      { box: [10, 10, 30, 30], kind: "pending", track: 3 },
      { box: [1, 2, "x", 4], kind: "match" },
    ],
  };

  it("are read only from a well-formed message", () => {
    const faces = parseFaces(msg)!;
    expect(faces.seq).toBe(7);
    expect(faces.faces).toHaveLength(3);
    expect(parseFaces({ ...msg, type: "state" })).toBeNull();
    expect(parseFaces({ ...msg, size: [0, 540] })).toBeNull();
    expect(parseFaces(null)).toBeNull();
  });

  it("say who each is, that nobody matched, or nothing yet", () => {
    const [a, b, c] = parseFaces(msg)!.faces;
    expect(faceLabel(a)).toBe("山田 太郎 87%");
    expect(faceLabel(b)).toBe("Unknown");
    expect(faceLabel(c)).toBeNull();
  });

  it("are drawn where they are in the picture as shown, labelled", () => {
    const calls: [string, ...unknown[]][] = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      strokeRect: (...a: unknown[]) => calls.push(["strokeRect", ...a]),
      fillRect: (...a: unknown[]) => calls.push(["fillRect", ...a]),
      fillText: (...a: unknown[]) => calls.push(["fillText", ...a]),
      measureText: (t: string) => ({ width: t.length * 8 }),
    } as unknown as CanvasRenderingContext2D;
    drawFaces(ctx, parseFaces(msg)!, 1920, 1080); // the canvas at twice the preview's size
    const rects = calls.filter((c) => c[0] === "strokeRect").map((c) => c.slice(1));
    expect(rects).toEqual([[200, 100, 160, 200], [1000, 400, 120, 140], [20, 20, 60, 60]]);
    expect(calls.filter((c) => c[0] === "fillText").map((c) => c[1])).toEqual(["山田 太郎 87%", "Unknown"]);
  });
});

describe("a camera's recent faces", () => {
  it("name the person, or say unknown, with the photo on the server's address", () => {
    const row = {
      id: "e1",
      created_at: "2026-12-17T09:59:30Z",
      person_id: "p1",
      matched: true,
      confidence: 0.91,
      thumbnail_url: "/storage/v1/object/sign/enrollment-images/match-captures/x.jpg?token=t",
      persons: { display_name: "Ada" },
    };
    expect(mapFace(row)).toEqual({
      id: "e1",
      at: "2026-12-17T09:59:30Z",
      personId: "p1",
      name: "Ada",
      matched: true,
      confidence: 0.91,
      photo: expect.stringMatching(/\/storage\/v1\/object\/sign\/enrollment-images\/match-captures\/x\.jpg\?token=t$/),
    });
    expect(mapFace({ ...row, matched: false, person_id: null }).name).toBeNull();
    expect(photoUrl("/storage/v1/x.jpg", "https://192.168.3.10:9443/")).toBe("https://192.168.3.10:9443/storage/v1/x.jpg");
    expect(photoUrl("https://cdn.example.com/x.jpg", "https://a")).toBe("https://cdn.example.com/x.jpg");
    expect(photoUrl(null)).toBeNull();
  });

  it("are listed newest first, recognised or not", async () => {
    const { useCameraFaces } = await import("@/hooks/useCameraFaces");
    const { CameraFaces } = await import("@/components/cameras/CameraFaces");
    const faces: CameraFace[] = [
      { id: "1", at: new Date(Date.now() - 5_000).toISOString(), personId: "p1", name: "Ada", matched: true, confidence: 0.91, photo: null },
      { id: "2", at: new Date(Date.now() - 60_000).toISOString(), personId: null, name: null, matched: false, confidence: 0, photo: null },
    ];
    vi.mocked(useCameraFaces).mockReturnValue({ faces, loading: false, live: true });
    render(<CameraFaces cameraId="c1" />);
    const items = screen.getAllByRole("listitem");
    expect(items[0].textContent).toContain("Ada");
    expect(items[0].textContent).toContain("91%");
    expect(items[1].textContent).toContain("Unknown");
    expect(screen.getByText("Live")).toBeTruthy();
    expect(screen.getByText(/1 recognised, 1 unknown/)).toBeTruthy();
  });

  it("say so when the camera has seen nobody yet", async () => {
    const { useCameraFaces } = await import("@/hooks/useCameraFaces");
    const { CameraFaces } = await import("@/components/cameras/CameraFaces");
    vi.mocked(useCameraFaces).mockReturnValue({ faces: [], loading: false, live: false });
    render(<CameraFaces cameraId="c1" />);
    expect(screen.getByText(/No faces from this camera yet/)).toBeTruthy();
  });
});
