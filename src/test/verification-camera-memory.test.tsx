/**
 * The Verification webcam comes back on by itself.
 *
 * Operators had to press Start Webcam again after every reload or new
 * sign-in. The tile now remembers that the camera was on (and which one) and
 * starts it when it mounts; only the operator's Stop forgets it. These pin
 * those rules against the tile itself, with the camera hooks stubbed.
 */
import { act, fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const cam = vi.hoisted(() => ({
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  active: false,
  activeDeviceId: undefined as string | undefined,
  options: undefined as unknown,
}));

vi.mock("@/hooks/useWebcamStream", () => ({
  useWebcamStream: (options: unknown) => {
    cam.options = options;
    return {
      videoRef: { current: null }, active: cam.active, error: null, health: "idle", permissionStatus: "granted",
      videoReady: false, fps: 0, resolution: null, start: cam.start, stop: cam.stop, reconnect: vi.fn(),
      captureFrame: vi.fn(), devices: [], refreshDevices: vi.fn(), activeDeviceId: cam.activeDeviceId, selectDevice: vi.fn(),
    };
  },
}));
vi.mock("@/hooks/useMediaPipeFaceDetection", () => ({
  useMediaPipeFaceDetection: () => ({
    facesRef: { current: [] }, rawFacesRef: { current: [] }, ready: false, error: null,
    inferenceTimeRef: { current: 0 }, fpsRef: { current: 0 },
    diagnostics: { detectionCount: 0, detectionLoopRunning: false, lastDetectionTime: 0, lastError: null },
    runFaceDetectionOnce: vi.fn(),
  }),
}));
vi.mock("@/hooks/useWebcamRecognition", () => ({
  useWebcamRecognition: () => ({
    recognitionState: { status: "idle", currentMatch: null, enrolledCount: 0, threshold: 0.5, error: undefined, lastRecognitionResult: "" },
    detectionsRef: { current: [] }, unknownRecordsRef: { current: [] },
  }),
}));
vi.mock("@/lib/drawOverlay", () => ({ drawFaceOverlays: vi.fn() }));

import WebcamTile from "@/components/verification/WebcamTile";
import { loadLayout, loadOpenCameras, loadTiles, loadWebcam, saveLayout, saveOpenCameras, saveTiles, saveWebcam } from "@/lib/verificationSession";

const KEY = "ayonix.verification.webcam";

beforeEach(() => {
  localStorage.clear();
  cam.start.mockClear();
  cam.stop.mockClear();
  cam.active = false;
  cam.activeDeviceId = undefined;
});

describe("the webcam comes back on", () => {
  it("starts by itself when it was on last time, on the same camera", () => {
    saveWebcam({ on: true, deviceId: "cam-2" });
    render(<WebcamTile tileId="webcam" />);
    expect(cam.start).toHaveBeenCalledTimes(1);
    expect(cam.options).toEqual({ deviceId: "cam-2" });
  });

  it("waits for Start when it was not on", () => {
    render(<WebcamTile tileId="webcam" />);
    expect(cam.start).not.toHaveBeenCalled();
  });

  it("remembers a camera that is running", () => {
    cam.active = true;
    cam.activeDeviceId = "cam-7";
    render(<WebcamTile tileId="webcam" />);
    expect(loadWebcam()).toEqual({ on: true, deviceId: "cam-7" });
  });

  it("forgets it when the operator presses Stop, and only then", () => {
    cam.active = true;
    cam.activeDeviceId = "cam-7";
    const { unmount } = render(<WebcamTile tileId="webcam" />);
    unmount(); // leaving the page, signing out: still remembered
    expect(loadWebcam().on).toBe(true);

    const again = render(<WebcamTile tileId="webcam" />);
    act(() => { fireEvent.click(again.getAllByTitle("Stop webcam")[0]); });
    expect(cam.stop).toHaveBeenCalled();
    expect(loadWebcam()).toEqual({ on: false, deviceId: "cam-7" });
  });
});

describe("what is remembered", () => {
  it("survives garbage in storage", () => {
    localStorage.setItem(KEY, "{not json");
    expect(loadWebcam()).toEqual({ on: false });
    localStorage.setItem("ayonix.verification.cameras", JSON.stringify(["webcam", 5, "", "cam-1"]));
    expect(loadOpenCameras()).toEqual(["webcam", "cam-1"]);
  });

  it("keeps as many tiles as the biggest grid holds, and no more", () => {
    saveOpenCameras(["a", "b", "c", "d", "e"]);
    expect(loadOpenCameras()).toEqual(["a", "b", "c", "d", "e"]);
    saveOpenCameras(Array.from({ length: 1100 }, (_, i) => `c${i}`));
    expect(loadOpenCameras()).toHaveLength(1024);
  });

  it("remembers which camera was in which place, and the layout", () => {
    saveTiles(["a", null, "b"]);
    expect(loadTiles()).toEqual(["a", null, "b"]);
    expect(loadLayout()).toBe("2x1");
    saveLayout("4x4");
    expect(loadLayout()).toBe("4x4");
    localStorage.setItem("ayonix.verification.layout", JSON.stringify("9x9"));
    expect(loadLayout()).toBe("2x1");
    localStorage.setItem("ayonix.verification.cameras", JSON.stringify(["a", "a", 7, "b"]));
    expect(loadTiles()).toEqual(["a", null, null, "b"]);
  });

  it("does not break when storage is unavailable", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceeded"); });
    expect(() => saveWebcam({ on: true })).not.toThrow();
    spy.mockRestore();
  });
});
