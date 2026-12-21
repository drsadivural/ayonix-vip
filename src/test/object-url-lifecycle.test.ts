import { describe, it, expect } from "vitest";

/**
 * Engineering rule: object URL lifecycle
 *
 * `URL.createObjectURL()` pins its blob in memory until `URL.revokeObjectURL()`
 * is called. The enrollment flow mints one per face crop or per selected file,
 * so a component that creates them and never releases them grows without bound
 * for the lifetime of the page.
 *
 * CameraMethodPanel had exactly that bug (audit F11): every detection pass
 * appended faces carrying a fresh object URL, and the file contained no
 * revoke at all. BatchEnrollDialog had a worse variant (F5) where the URL was
 * minted inside the JSX, so allocation scaled with render count.
 *
 * These tests are source-level rather than behavioural. Driving these panels
 * for real needs MediaPipe, a live MediaStream and a working canvas, none of
 * which jsdom provides; the behavioural coverage that was practical lives in
 * batch-enroll-previews.test.tsx. What these assert is the invariant that
 * would have caught F11, across every component that mints an object URL.
 */

const ENROLLMENT_SOURCES = {
  CameraMethodPanel: () => import("../components/enrollment/CameraMethodPanel.tsx?raw"),
  VideoMethodPanel: () => import("../components/enrollment/VideoMethodPanel.tsx?raw"),
  ImageMethodPanel: () => import("../components/enrollment/ImageMethodPanel.tsx?raw"),
  WebcamCapturePanel: () => import("../components/enrollment/WebcamCapturePanel.tsx?raw"),
  CreatePersonDialog: () => import("../components/enrollment/CreatePersonDialog.tsx?raw"),
  BatchEnrollDialog: () => import("../components/enrollment/BatchEnrollDialog.tsx?raw"),
};

async function sourceOf(name: keyof typeof ENROLLMENT_SOURCES): Promise<string> {
  const mod = await ENROLLMENT_SOURCES[name]();
  return (mod as { default: string }).default;
}

describe("Object URL lifecycle in the enrollment flow", () => {
  it.each(Object.keys(ENROLLMENT_SOURCES) as (keyof typeof ENROLLMENT_SOURCES)[])(
    "%s releases every object URL it creates",
    async (name) => {
      const code = await sourceOf(name);
      if (!code.includes("URL.createObjectURL")) return; // nothing to release
      expect(
        code.includes("URL.revokeObjectURL"),
        `${name} calls URL.createObjectURL but never URL.revokeObjectURL`,
      ).toBe(true);
    },
  );

  it("CameraMethodPanel revokes its face thumbnails on unmount", async () => {
    const code = await sourceOf("CameraMethodPanel");

    // An effect with an empty dependency array returning a cleanup that revokes.
    // Without this the thumbnails outlive the panel entirely.
    const cleanup = /return\s*\(\)\s*=>\s*\{[^}]*revokeObjectURL[^}]*\}/s;
    expect(cleanup.test(code)).toBe(true);
  });

  it("CameraMethodPanel offers a way to clear detected faces", async () => {
    const code = await sourceOf("CameraMethodPanel");
    // Without onClearAll the only way to release accumulated faces was to
    // navigate away, which is what let them pile up during a long session.
    expect(code).toContain("onClearAll");
    expect(code).toMatch(/clearFaces\s*=\s*useCallback/);
  });

  it("CameraMethodPanel hands the parent its own URL, not the one it displays", async () => {
    const code = await sourceOf("CameraMethodPanel");

    const addSelected = code.slice(
      code.indexOf("const handleAddSelected"),
      code.indexOf("const clearFaces"),
    );
    expect(addSelected.length).toBeGreaterThan(0);

    // CreatePersonDialog.clearEnrollmentSet revokes whatever it is given, while
    // this panel keeps rendering the same face in its own grid. Passing
    // `f.thumbnail` straight through means whichever side clears first breaks
    // the other's images, and both sides would revoke the same URL.
    expect(addSelected).toContain("URL.createObjectURL(f.blob)");
    expect(addSelected).not.toMatch(/thumbnail:\s*f\.thumbnail/);
  });

  it("BatchEnrollDialog does not mint object URLs during render", async () => {
    const code = await sourceOf("BatchEnrollDialog");

    // The F5 regression: allocation inside JSX scales with render count.
    expect(code).not.toMatch(/src=\{URL\.createObjectURL/);
    expect(code).not.toMatch(/<img[^>]*URL\.createObjectURL/s);
  });

  it("VideoMethodPanel releases the video it played, and its faces, when it goes", async () => {
    const code = await sourceOf("VideoMethodPanel");
    // A replaced video's URL goes before the new one is made.
    const open = code.slice(code.indexOf("const openFile"), code.indexOf("const onDrop"));
    expect(open).toMatch(/revokeObjectURL\(videoUrlRef\.current\)[\s\S]*createObjectURL\(file\)/);
    // And on unmount: the video and the faces it shows.
    const cleanup = /return\s*\(\)\s*=>\s*\{[^}]*revokeObjectURL\(videoUrlRef\.current\)[\s\S]*?revokeObjectURL\(f\.thumbnail\)/;
    expect(cleanup.test(code)).toBe(true);
  });

  it("VideoMethodPanel hands the parent its own URL, not the one it displays", async () => {
    const code = await sourceOf("VideoMethodPanel");
    const addSelected = code.slice(code.indexOf("const handleAddSelected"), code.indexOf("const faceTileItems"));
    expect(addSelected).toContain("URL.createObjectURL(f.blob)");
    expect(addSelected).not.toMatch(/thumbnail:\s*f\.thumbnail/);
  });
});
