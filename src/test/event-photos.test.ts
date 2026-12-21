/**
 * Event photos (src/lib/eventPhotos.ts): a stored link expires (the webcam's
 * lasted ten minutes), so the console signs a new one from the photo's
 * storage path, many to a request, and keeps them until shortly before they
 * expire. The webcam now stores its photos as the devices do: a path, and a
 * link for 30 days. Nothing here reaches a server; the photos are fictional.
 */
import { renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  createSignedUrls: vi.fn(),
  createSignedUrl: vi.fn(),
  upload: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { storage: { from: (bucket: string) => (storage.from(bucket), storage) } },
}));
vi.mock("@/lib/backend", () => ({ SUPABASE_URL: "https://frs.test" }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));

import {
  PHOTO_LINK_SECONDS,
  STORED_LINK_SECONDS,
  cachedPhotoLink,
  freshPhotoLinks,
  photoUrl,
  resetEventPhotos,
  signPhotoPath,
  storagePathOf,
  storeEventPhoto,
  useStoredPhoto,
} from "@/lib/eventPhotos";

const T = "11111111-2222-3333-4444-555555555555";
const signedFor = (path: string, n = 1) => `https://frs.test/storage/v1/object/sign/enrollment-images/${path}?token=new${n}`;

beforeEach(() => {
  resetEventPhotos();
  storage.createSignedUrls.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({ path, error: null, signedURL: "x", signedUrl: signedFor(path) })),
    error: null,
  }));
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("where an event's photo is kept", () => {
  it("reads the path from the event's metadata first", () => {
    expect(storagePathOf("/whatever", { thumbnail_path: `match-captures/${T}/2026-12-20/a.jpg` })).toBe(`match-captures/${T}/2026-12-20/a.jpg`);
  });

  it("reads it from a stored link: absolute, relative, public, or with characters escaped", () => {
    const path = `match-captures/${T}/1734_abc.jpg`;
    expect(storagePathOf(`https://192.168.3.10:9443/storage/v1/object/sign/enrollment-images/${path}?token=old`)).toBe(path);
    expect(storagePathOf(`/storage/v1/object/sign/enrollment-images/${path}?token=old`)).toBe(path);
    expect(storagePathOf(`https://x.supabase.co/storage/v1/object/public/enrollment-images/${path}`)).toBe(path);
    expect(storagePathOf(`/storage/v1/object/sign/enrollment-images/match-captures/${T}/a%20b.jpg?token=t`)).toBe(`match-captures/${T}/a b.jpg`);
  });

  it("finds none in other links, and takes no path that climbs out", () => {
    expect(storagePathOf("data:image/jpeg;base64,AAAA")).toBeNull();
    expect(storagePathOf("/api/events/7/thumbnail")).toBeNull();
    expect(storagePathOf("https://cdn.test/face.jpg")).toBeNull();
    expect(storagePathOf(null)).toBeNull();
    expect(storagePathOf("/storage/v1/object/sign/enrollment-images/../secrets/x.jpg?token=t")).toBeNull();
    expect(storagePathOf(null, { thumbnail_path: "a//b.jpg" })).toBeNull();
  });

  it("makes a relative link one the browser can open on the API's address", () => {
    expect(photoUrl("/storage/v1/object/sign/x?token=1")).toBe("https://frs.test/storage/v1/object/sign/x?token=1");
    expect(photoUrl("https://cdn.test/a.jpg")).toBe("https://cdn.test/a.jpg");
    expect(photoUrl(null)).toBeNull();
  });
});

describe("signing links to show photos", () => {
  it("signs the photos asked for together in one request, and keeps the links", async () => {
    const paths = Array.from({ length: 30 }, (_, i) => `match-captures/${T}/p${i}.jpg`);
    const links = await Promise.all(paths.map((p) => signPhotoPath(p)));
    expect(storage.createSignedUrls).toHaveBeenCalledTimes(1);
    expect(storage.createSignedUrls).toHaveBeenCalledWith(paths, PHOTO_LINK_SECONDS);
    expect(links[3]).toBe(signedFor(paths[3]));
    // Asked again: from what was kept.
    expect(await signPhotoPath(paths[3])).toBe(signedFor(paths[3]));
    expect(storage.createSignedUrls).toHaveBeenCalledTimes(1);
  });

  it("signs at most a hundred to a request", async () => {
    const paths = Array.from({ length: 230 }, (_, i) => `match-captures/${T}/q${i}.jpg`);
    await Promise.all(paths.map((p) => signPhotoPath(p)));
    expect(storage.createSignedUrls.mock.calls.map(([p]) => (p as string[]).length)).toEqual([100, 100, 30]);
  });

  it("remembers a photo that is not there for a while, and does not keep a failed request", async () => {
    storage.createSignedUrls.mockResolvedValueOnce({
      data: [{ path: "gone.jpg", error: "not found", signedURL: null, signedUrl: null }],
      error: null,
    });
    expect(await signPhotoPath("gone.jpg")).toBeNull();
    expect(cachedPhotoLink("gone.jpg")).toBeNull();

    storage.createSignedUrls.mockResolvedValueOnce({ data: null, error: { message: "JWT expired" } });
    expect(await signPhotoPath("later.jpg")).toBeNull();
    expect(cachedPhotoLink("later.jpg")).toBeUndefined();
    expect(await signPhotoPath("later.jpg")).toBe(signedFor("later.jpg"));
  });

  it("signs again a link about to expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 20, 9, 0));
      await signPhotoPath("a.jpg");
      vi.setSystemTime(new Date(2026, 11, 20, 9, 30));
      expect(cachedPhotoLink("a.jpg")).toBe(signedFor("a.jpg"));
      vi.setSystemTime(new Date(2026, 11, 20, 9, 55));
      expect(cachedPhotoLink("a.jpg")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives each event its newly signed link, or the stored one where there is no path", async () => {
    const path = `match-captures/${T}/w.jpg`;
    const links = await freshPhotoLinks([
      { link: `https://192.168.3.10:9443/storage/v1/object/sign/enrollment-images/${path}?token=expired`, metadata: { source: "webcam" } },
      { link: "/api/events/1/thumbnail" },
      { link: null },
    ]);
    expect(links).toEqual([signedFor(path), "https://frs.test/api/events/1/thumbnail", null]);
  });
});

describe("one photo in a picture", () => {
  it("shows the newly signed link, and signs once more when the picture will not load", async () => {
    let n = 0;
    storage.createSignedUrls.mockImplementation(async (paths: string[]) => {
      n += 1;
      return { data: paths.map((path) => ({ path, error: null, signedURL: "x", signedUrl: signedFor(path, n) })), error: null };
    });
    const { result } = renderHook(() => useStoredPhoto("/storage/v1/object/sign/enrollment-images/m/a.jpg?token=old", "m/a.jpg"));
    expect(result.current.src).toBeNull(); // while it is signed: nothing that would not load
    await waitFor(() => expect(result.current.src).toBe(signedFor("m/a.jpg", 1)));
    act(() => result.current.onError());
    await waitFor(() => expect(result.current.src).toBe(signedFor("m/a.jpg", 2)));
    act(() => result.current.onError());
    expect(result.current.src).toBeNull();
  });

  it("shows a stored link as it is when there is no path", () => {
    const { result } = renderHook(() => useStoredPhoto("https://cdn.test/a.jpg", null));
    expect(result.current.src).toBe("https://cdn.test/a.jpg");
    expect(storage.createSignedUrls).not.toHaveBeenCalled();
  });
});

describe("keeping a webcam event's photo", () => {
  it("stores it as the devices do: a dated path, and a relative link for 30 days", async () => {
    storage.upload.mockResolvedValue({ error: null });
    storage.createSignedUrl.mockImplementation(async (path: string) => ({
      data: { signedUrl: `https://192.168.3.10:9443/storage/v1/object/sign/enrollment-images/${path}?token=long` },
    }));
    const fetchMock = vi.fn(async () => new Response(new Blob([new Uint8Array([255, 216, 255])], { type: "image/jpeg" })));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const photo = await storeEventPhoto(T, "data:image/jpeg;base64,/9j/");
      expect(photo.path).toMatch(new RegExp(`^match-captures/${T}/\\d{4}-\\d{2}-\\d{2}/[0-9a-f-]{36}\\.jpg$`));
      expect(storage.upload).toHaveBeenCalledWith(photo.path, expect.anything(), { contentType: "image/jpeg" });
      expect(storage.createSignedUrl).toHaveBeenCalledWith(photo.path, STORED_LINK_SECONDS);
      expect(photo.url).toBe(`/storage/v1/object/sign/enrollment-images/${photo.path}?token=long`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps nothing when the upload fails", async () => {
    storage.upload.mockResolvedValue({ error: { message: "quota" } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob([new Uint8Array([1])]))));
    try {
      expect(await storeEventPhoto(T, "data:image/jpeg;base64,AA==")).toEqual({ url: null, path: null });
      expect(storage.createSignedUrl).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the webcam's events", () => {
  it("store their photo's path with every event, matches and unknown faces alike", async () => {
    const code = ((await import("../hooks/useWebcamRecognition.ts?raw")) as { default: string }).default;
    expect(code).not.toContain("uploadDetectedFace");
    expect(code).not.toMatch(/createSignedUrl\(path, 600\)/);
    // Both inserts take the stored photo: its link and its path in the metadata.
    expect(code.match(/storeEventPhoto\(tenantId, eventPhoto\(\)\)/g)).toHaveLength(2);
    expect(code.match(/thumbnail_url: photo\.url/g)).toHaveLength(2);
    expect(code.match(/metadata: webcamMetadata\(trackId, photo\.path\)/g)).toHaveLength(2);
  });
});
