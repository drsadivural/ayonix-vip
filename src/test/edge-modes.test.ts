/**
 * Which face processing modes run on a device (src/lib/edgeInstall.ts,
 * modeStates), and the server's side of it (supabase/functions/_shared/
 * edge.ts): the devices' engine it offers, the template sets it keeps, and the
 * recognition limit.
 */
import { describe, expect, it } from "vitest";
import { agentAtLeast, modeStates, type GalleryFacts } from "@/lib/edgeInstall";
import { deviceEngineOffer, galleryEngines, recognitionAllowed } from "../../supabase/functions/_shared/edge";

const ALL = ["detection", "extraction", "recognition"] as const;
const gallery = (over: Partial<GalleryFacts> = {}): GalleryFacts => ({
  faces: 1058, recognition_limit: 1_000_000, recognition_allowed: true, recognition_reason: null,
  engines: ["ayonix-frs-003", "arcface-v1.0"], device_engine: "arcface-v1.0", ...over,
});
const device = (version: string, engine: Record<string, unknown>, roles: string[] = [...ALL]) =>
  ({ version, capabilities: { roles: roles as never, engine } });

describe("which modes run on a device", () => {
  it("all three on a device with its built-in engine, the first time fetched from the server", () => {
    const s = modeStates(device("1.0.96", { state: "available", builtin: true, model_version: "arcface-v1.0" }), gallery());
    expect(ALL.map((r) => s[r].available)).toEqual([true, true, true]);
    expect(s.extraction.note).toBe("The first time, the device fetches its face engine from the server (about 190 MB).");
  });

  it("says how far the engine's download is, and how far the server is with the database", () => {
    const s = modeStates(device("1.0.96", { state: "downloading", progress: 45, builtin: true, model_version: "arcface-v1.0" }),
      gallery({ device_templates: { photos: 1058, missing: 58, unreadable: 0 } }));
    expect(s.recognition.available).toBe(true);
    expect(s.recognition.note).toBe(
      "The device is fetching its face engine from the server (45%); until then its faces go to the server. " +
      "The server is still preparing the face database for devices: 58 photos to go.");
  });

  it("recognition is off above the limit, extraction still runs", () => {
    const off = recognitionAllowed(1_000_001, 1_000_000);
    const s = modeStates(device("1.0.96", { state: "ready", builtin: true, model_version: "arcface-v1.0" }),
      gallery({ faces: 1_000_001, recognition_allowed: off.allowed, recognition_reason: off.reason }));
    expect(s.extraction.available).toBe(true);
    expect(s.recognition).toEqual({ available: false, note: null,
      reason: "Off: The face database has 1,000,001 faces, more than the 1,000,000 a device can hold; the server matches them instead." });
  });

  it("an old agent is told to update; a server without the engine's files says so; a broken engine says why", () => {
    expect(modeStates(device("1.0.95", {}, ["detection"]), gallery()).extraction.reason).toBe(
      "This device's agent (1.0.95) has no face engine of its own: update the agent (Modify → Update the agent) to run this on the device.");
    expect(modeStates(device("1.0.96", { state: "none", builtin: true }, ["detection"]), gallery()).recognition.reason).toBe(
      "The server has no face engine for devices yet: install the ArcFace models on the server (sudo ayonix-frs install-arcface), then deploy again.");
    expect(modeStates(device("1.0.96", { state: "error", detail: "w600k_r50.onnx did not download intact", builtin: true }, ["detection"]), gallery())
      .extraction.reason).toBe("The device's face engine could not start: w600k_r50.onnx did not download intact.");
  });

  it("an engine set on the device (Ayonix FRS on Windows) counts whatever the agent's version", () => {
    const s = modeStates(device("1.0.90", { state: "ready", name: "ayonix", model_version: "ayonix-frs-003" }), gallery());
    expect(s.extraction.available && s.recognition.available).toBe(true);
  });

  it("compares agent versions part by part", () => {
    expect(agentAtLeast("1.0.96", "1.0.96")).toBe(true);
    expect(agentAtLeast("v1.1.0", "1.0.96")).toBe(true);
    expect(agentAtLeast("1.0.100", "1.0.96")).toBe(true);
    expect(agentAtLeast("1.0.95", "1.0.96")).toBe(false);
    expect(agentAtLeast(null, "1.0.96")).toBe(false);
  });
});

describe("the server's side", () => {
  it("offers the built-in engine's two files only when it keeps that engine's templates", () => {
    expect(deviceEngineOffer("arcface-v1.0")).toEqual({
      name: "arcface", model_version: "arcface-v1.0", path: "/edge/models/arcface/", files: ["det_10g.onnx", "w600k_r50.onnx"],
    });
    expect(deviceEngineOffer("")).toBeNull();
    expect(deviceEngineOffer(undefined)).toBeNull();
    expect(deviceEngineOffer("something-else")).toBeNull();
  });

  it("keeps its own engine's templates and the devices' engine's", () => {
    const offer = deviceEngineOffer("arcface-v1.0");
    expect(galleryEngines("ayonix-frs-003", offer)).toEqual(["ayonix-frs-003", "arcface-v1.0"]);
    expect(galleryEngines("arcface-v1.0", offer)).toEqual(["arcface-v1.0"]);
    expect(galleryEngines(null, null)).toEqual([]);
  });

  it("allows a device copy of up to a million faces", () => {
    expect(recognitionAllowed(1_000_000, 1_000_000)).toEqual({ allowed: true, reason: null });
    expect(recognitionAllowed(1_000_001, 1_000_000).allowed).toBe(false);
  });
});
