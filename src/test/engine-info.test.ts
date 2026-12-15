import { describe, expect, it } from "vitest";
import { engineDescription, engineLabel, parseEngineInfo } from "@/lib/engineInfo";

describe("engine info", () => {
  it("reads verification-api's engine and the inference server's recognition alike", () => {
    const fromFunctions = parseEngineInfo({ name: "ayonix", state: "ready", model_version: "ayonix-frs-003", dim: 1536 });
    const fromHealth = parseEngineInfo({ engine: "ayonix", state: "ready", id: "ayonix-frs-003", dim: 1536, package: "C:/x" });
    expect(fromFunctions).toEqual({ name: "ayonix", modelVersion: "ayonix-frs-003", dim: 1536 });
    expect(fromHealth).toEqual(fromFunctions);
  });

  it("names the Ayonix engine and nothing else", () => {
    const ayonix = parseEngineInfo({ name: "ayonix", model_version: "ayonix-frs-003", dim: 1536 });
    const interim = parseEngineInfo({ engine: "arcface", state: "ready" });
    expect(engineLabel(ayonix, "fastapi")).toBe("Ayonix FRS");
    expect(engineDescription(ayonix, "fastapi")).toBe("Ayonix FRS · ayonix-frs-003");
    // The interim engine's version is not passed on, so its name never shows.
    expect(interim).toEqual({ name: "arcface", modelVersion: null, dim: null });
    expect(engineDescription(interim, "fastapi")).toBe("Face engine");
    expect(engineLabel(null, "fastapi")).toBe("Face engine");
    expect(engineLabel(null, "huggingface")).toBe("Hosted engine");
    expect(engineLabel(null, "disabled")).toBe("No engine");
    expect(engineLabel(null, "checking")).toBe("Checking…");
  });

  it("ignores what is not an engine report", () => {
    expect(parseEngineInfo(null)).toBeNull();
    expect(parseEngineInfo("ayonix")).toBeNull();
    expect(parseEngineInfo({ engine: "not_started", state: "not_started" })).toBeNull();
    expect(parseEngineInfo({ name: "ayonix", dim: -1 })).toEqual({ name: "ayonix", modelVersion: null, dim: null });
  });
});
