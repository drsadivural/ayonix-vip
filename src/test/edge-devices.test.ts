/**
 * Edge devices in the console: the install command and Windows installer
 * (src/lib/edgeInstall.ts), the Devices tree and scan results
 * (src/components/edge/helpers.ts).
 */
import { describe, expect, it } from "vitest";
import { deviceRoles, sha256Hex, unixCommand, windowsInstaller } from "@/lib/edgeInstall";
import { buildTree, cameraName, cameraState, foundDevices } from "@/components/edge/helpers";
import type { Gateway } from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";

const server = { url: "https://192.168.3.10:9443/", tls: "public" as const, ca_sha256: null };

describe("the install command", () => {
  it("quotes the key for the shell", () => {
    const cmd = unixCommand("linux", { key: "ayx_it's", server });
    expect(cmd).toContain(`AYX_KEY='ayx_it'\\''s'`);
    expect(cmd).toContain("AYX_URL=https://192.168.3.10:9443 bash");
  });

  it("will not make an unchecked command for a self-signed server without its fingerprint", () => {
    expect(() => unixCommand("linux", { key: "ayx_x", server: { ...server, tls: "internal" } })).toThrow(/fingerprint/);
  });
});

describe("the Windows installer", () => {
  const PEM = "-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIQ\n-----END CERTIFICATE-----\n";

  it("writes the server, the code and the certificate above the script, with Windows line ends", () => {
    const text = windowsInstaller({ url: "https://192.168.3.10:9443/", caPem: PEM, script: "Write-Host hi\n", code: "QKYW-SGGR-3UW7" });
    expect(text.startsWith("@echo off\r\n")).toBe(true);
    // Not an administrator yet: it asks Windows for the rights and starts again.
    expect(text).toContain('set "AYX_SELF=%~f0"');
    expect(text).toContain("Start-Process -FilePath $env:AYX_SELF -Verb RunAs");
    const ps = text.slice(text.indexOf("#AYONIX-PS"));
    expect(ps).toContain("$AyxUrl = 'https://192.168.3.10:9443'\r\n");
    expect(ps).toContain("$AyxCode = 'QKYW-SGGR-3UW7'\r\n");
    expect(ps).toContain("$AyxCaPem = @'\r\n-----BEGIN CERTIFICATE-----\r\nMIIBszCCAVmgAwIBAgIQ\r\n-----END CERTIFICATE-----\r\n'@");
    expect(ps.endsWith("Write-Host hi\r\n")).toBe(true);
    expect(text).not.toMatch(/ayx_/); // the code, never the long key
  });

  it("refuses an address, a code or a certificate that could break out of the script", () => {
    expect(() => windowsInstaller({ url: "https://x/'; evil", caPem: null, script: "" })).toThrow(/address/);
    expect(() => windowsInstaller({ url: "http://x", caPem: null, script: "" })).toThrow(/address/);
    expect(() => windowsInstaller({ url: "https://x", caPem: null, script: "", code: "AB'; rm" })).toThrow(/code/);
    expect(() => windowsInstaller({ url: "https://x", caPem: "'@\nevil\n@'", script: "" })).toThrow(/PEM/);
    expect(windowsInstaller({ url: "https://frs.example.com", caPem: null, script: "" })).not.toContain("$AyxCode");
  });

  it("fingerprints text as the server does", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

const dev = (id: string, name: string, extra: Partial<Gateway> = {}): Gateway => ({
  id, tenant_id: "t", name, os: null, version: null, status: "ONLINE", last_seen_at: null, created_at: "", kind: "aibox", ...extra,
});
const cam = (id: string, name: string, gateway_id: string | null, extra: Partial<CameraRow> = {}) =>
  ({ id, name, gateway_id, ip: `10.0.0.${id.length}`, status: "UNKNOWN", ...extra }) as CameraRow;

describe("the Devices tree", () => {
  const devices = [dev("b", "Box B"), dev("a", "Box A"), dev("r", "Old box", { status: "REVOKED" })];
  const cameras = [cam("1", "Lobby", "a"), cam("2", "Door", "a"), cam("3", "Gate", "b"), cam("4", "Desk", null), cam("5", "Yard", "r")];

  it("lists the server first, then devices by name, each with its cameras by name", () => {
    const tree = buildTree(devices, cameras, "");
    expect(tree.map((n) => n.name)).toEqual(["Server", "Box A", "Box B"]);
    expect(tree[1].cameras.map((c) => c.name)).toEqual(["Door", "Lobby"]);
    // A revoked device's cameras show under the server, which can still run them.
    expect(tree[0].cameras.map((c) => c.name).sort()).toEqual(["Desk", "Yard"]);
  });

  it("finds cameras and devices by name", () => {
    expect(buildTree(devices, cameras, "gate").map((n) => [n.name, n.cameras.map((c) => c.name)])).toEqual([["Box B", ["Gate"]]]);
    expect(buildTree(devices, cameras, "box a")[0].cameras).toHaveLength(2);
  });
});

describe("scan results and camera state", () => {
  it("reads the devices a scan found", () => {
    const found = foundDevices({ devices: [{ ip: "10.0.0.5", vendor: "Hikvision", model: "DS-2CD2143" }, { nope: 1 }], count: 2 });
    expect(found).toHaveLength(1);
    expect(cameraName(found[0])).toBe("DS-2CD2143 10.0.0.5");
    expect(foundDevices(null)).toEqual([]);
    expect(cameraName({ ip: "10.0.0.6", vendor: "Unknown", model: "Camera" })).toBe("Camera 10.0.0.6");
  });

  it("says how a camera is doing on its device", () => {
    expect(cameraState(undefined, false).tone).toBe("idle");
    expect(cameraState({ state: "running", fps: 5 }, true)).toEqual({ label: "running · 5 fps", tone: "ok" });
    // A newer agent also says what the camera itself sends: it caps live view.
    expect(cameraState({ state: "running", fps: 3, source_fps: 6.1 }, true)).toEqual({
      label: "running · camera 6.1 fps · 3 face searches/s",
      tone: "ok",
    });
    expect(cameraState({ state: "running", fallback: "no engine" }, true).tone).toBe("warn");
    expect(cameraState({ state: "error", last_error: "could not open the stream" }, true)).toEqual({
      label: "could not open the stream", tone: "bad",
    });
  });

  it("knows the roles a device reported", () => {
    expect(deviceRoles({ roles: ["detection", "bogus" as never] })).toEqual(["detection"]);
    expect(deviceRoles(null)).toEqual([]);
  });
});
