/**
 * Adding an NVR on the Gateways page: the device checks the connection over
 * ONVIF (NVR_PROBE), the channels found are listed with their streams, and
 * those chosen are added under the NVR (gateway-api POST /nvrs, whose request
 * is read by supabase/functions/_shared/nvrs.ts). No real NVR: the device's
 * answer is as gateway/service/nvr/probe.py gives it (fictional addresses).
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { maskLogin, parseNvrRequest, streamHost, streamPort } from "../../supabase/functions/_shared/nvrs.ts";
import type { CameraRow } from "@/hooks/useCameras";
import type { Gateway, NvrProbe } from "@/hooks/useGateways";

const h = vi.hoisted(() => ({
  commands: {} as Record<string, unknown>,
  created: [] as { gateway_id: string; command_type: string; params: Record<string, unknown> }[],
  added: [] as Record<string, unknown>[],
  addResult: null as unknown,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useGateways", () => ({
  useStartNvrProbe: () => (gatewayId: string, params: Record<string, unknown>) => {
    h.created.push({ gateway_id: gatewayId, command_type: "NVR_PROBE", params });
    return Promise.resolve("cmd-1");
  },
  usePollCommand: (id: string | null) => ({ data: id ? h.commands[id] : undefined }),
  useAddNvr: () => ({
    isPending: false,
    mutate: (input: Record<string, unknown>, cb?: { onSuccess?: (r: unknown) => void }) => {
      h.added.push(input);
      cb?.onSuccess?.(h.addResult);
    },
  }),
}));

import { AddNvrDialog } from "@/components/edge/AddNvrDialog";
import { chosenChannels, nvrCheckError, streamFacts } from "@/components/edge/nvrHelpers";
import { deviceCameraRows } from "@/components/edge/helpers";

const BOX: Gateway = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", tenant_id: "t1", name: "Lobby AI box", os: "linux", version: "1.0.101",
  status: "ONLINE", last_seen_at: null, created_at: "2026-12-01T00:00:00Z", kind: "aibox",
  capabilities: { roles: ["detection", "extraction"] } as Gateway["capabilities"],
};

const HIK = (n: number) => `rtsp://192.0.2.50:554/Streaming/Channels/${n}?transportmode=unicast`;
const PROBE: NvrProbe = {
  device: { manufacturer: "HIKVISION", model: "DS-7608NI-K2", firmware: "V4.30.085" },
  count: 2,
  channels: [
    {
      channel_number: 1, name: "Channel 1",
      main: { token: "101", name: "Profile_101", codec: "H.265", width: 3840, height: 2160, fps: 25, stream: HIK(101) },
      sub: { token: "102", name: "Profile_102", codec: "H.264", width: 640, height: 360, fps: 15, stream: HIK(102) },
    },
    {
      channel_number: 2, name: "Channel 2",
      main: { token: "201", name: "Profile_201", codec: "H.264", width: 1920, height: 1080, fps: 25, bitrate_kbps: 4096, stream: HIK(201) },
      sub: null,
    },
  ],
};

beforeEach(() => {
  h.commands = {};
  h.created = [];
  h.added = [];
  h.addResult = { nvr: { id: "n1", name: "Front NVR" }, channels: [{ id: "c1" }, { id: "c2" }], refused: [] };
});

function fill(dialog: HTMLElement, label: string, value: string) {
  fireEvent.change(within(dialog).getByText(label).parentElement!.querySelector("input")!, { target: { value } });
}

describe("adding an NVR", () => {
  it("checks the connection on the device, then adds the channels chosen", async () => {
    const onClose = vi.fn();
    const view = render(<AddNvrDialog device={BOX} onClose={onClose} />);
    const dialog = screen.getByTestId("add-nvr-dialog");
    expect(within(dialog).getByRole("radio", { name: "Hikvision" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByText(/Integration Protocol/)).toBeInTheDocument();
    const check = within(dialog).getByRole("button", { name: "Check connection" });
    expect(check).toBeDisabled();

    fill(dialog, "IP address", "192.0.2.50");
    fill(dialog, "Username", "onvif");
    fill(dialog, "Password", "pw");
    fill(dialog, "Name", "Front NVR");
    await act(async () => { fireEvent.click(check); });
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toEqual({
      gateway_id: BOX.id, command_type: "NVR_PROBE",
      params: { vendor: "hikvision", ip: "192.0.2.50", port: 80, username: "onvif", password: "pw" },
    });
    expect(await within(dialog).findByText(/signing in to the NVR/)).toBeInTheDocument();

    // The device answers.
    h.commands["cmd-1"] = { status: "DONE", result: PROBE };
    view.rerender(<AddNvrDialog device={{ ...BOX }} onClose={onClose} />);
    expect(await within(dialog).findByText(/Connected: HIKVISION DS-7608NI-K2/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Main 3840 × 2160 · H.265 · 25 fps · Sub 640 × 360 · H.264 · 15 fps/)).toBeInTheDocument();
    expect(within(dialog).getByText("2 of 2 chosen")).toBeInTheDocument();
    // Only the first channel, its sub stream, its faces' templates made on the device.
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Channel 2" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "Sub stream (lighter)" }));
    expect(within(dialog).queryByRole("radio", { name: "Face recognition" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Face feature extraction" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 channel" }));

    expect(h.added).toEqual([{
      gateway_id: BOX.id, name: "Front NVR", vendor: "hikvision", model: "DS-7608NI-K2", serial: null, firmware: "V4.30.085",
      ip: "192.0.2.50", port: 80, username: "onvif", password: "pw",
      channels: [{ channel_number: 1, name: "Front NVR CH 1", rtsp_url: HIK(102), substream_url: HIK(101), edge_role: "extraction" }],
    }]);
    expect(onClose).toHaveBeenCalled();
  });

  it("says which channels the licence had no room for", async () => {
    h.commands["cmd-1"] = { status: "DONE", result: PROBE };
    h.addResult = {
      nvr: { id: "n1", name: "Dahua NVR 192.0.2.60" }, channels: [{ id: "c1" }],
      refused: [{ channel_number: 2, error: "The licence allows 4 cameras", licence: true }],
    };
    const onClose = vi.fn();
    render(<AddNvrDialog device={BOX} onClose={onClose} />);
    const dialog = screen.getByTestId("add-nvr-dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Dahua" }));
    fill(dialog, "IP address", "192.0.2.60");
    fill(dialog, "Password", "pw");
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Check connection" })); });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Add 2 channels" }));
    expect(h.added[0]).toMatchObject({ vendor: "dahua", name: "Dahua NVR 192.0.2.60" });
    expect(within(dialog).getByRole("status")).toHaveTextContent("Channel 2: The licence allows 4 cameras");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says when the device's agent is too old to check NVRs, or what the NVR said", () => {
    expect(nvrCheckError({ status: "ERROR", error: "Unknown command type: NVR_PROBE" } as never)).toMatch(/too old to check NVRs/);
    expect(nvrCheckError({ status: "ERROR", error: "The NVR refused the username or password." } as never)).toBe("The NVR refused the username or password.");
    expect(nvrCheckError({ status: "DONE" } as never)).toBeNull();
  });

  it("describes a stream, and keeps the other one as the channel's second stream", () => {
    expect(streamFacts(PROBE.channels[1].main)).toBe("1920 × 1080 · H.264 · 25 fps · 4.1 Mbit/s");
    expect(streamFacts(null)).toBe("—");
    const main = chosenChannels(PROBE.channels, new Set([1, 2]), "main", "detection", "NVR");
    expect(main.map((c) => [c.rtsp_url, c.substream_url])).toEqual([[HIK(101), HIK(102)], [HIK(201), null]]);
    // Asked for the sub stream of a channel with none: its main stream.
    expect(chosenChannels(PROBE.channels, new Set([2]), "sub", "detection", "NVR")[0].rtsp_url).toBe(HIK(201));
  });
});

describe("the request that adds an NVR", () => {
  const body = {
    tenant_id: "t1", gateway_id: BOX.id, name: "Front NVR", vendor: "Hikvision", ip: "192.0.2.50", port: 80,
    username: "onvif", password: "pw",
    channels: [
      { channel_number: 2, rtsp_url: HIK(201), edge_role: "detection" },
      { channel_number: 1, name: "Door", rtsp_url: HIK(101), substream_url: HIK(102), edge_role: "extraction" },
    ],
  };

  it("is read and bounded, the channels in order with their names", () => {
    const out = parseNvrRequest(body);
    if ("error" in out) throw new Error(out.error);
    expect(out).toMatchObject({ tenantId: "t1", vendor: "hikvision", port: 80, username: "onvif", password: "pw" });
    expect(out.channels).toEqual([
      { channel_number: 1, name: "Door", rtsp_url: HIK(101), substream_url: HIK(102), edge_role: "extraction" },
      { channel_number: 2, name: "Front NVR CH 2", rtsp_url: HIK(201), substream_url: null, edge_role: "detection" },
    ]);
  });

  it("refuses what it cannot add", () => {
    const bad = (over: Record<string, unknown>) => parseNvrRequest({ ...body, ...over });
    expect(bad({ vendor: "acme" })).toHaveProperty("error");
    expect(bad({ ip: "192.0.2.50/../x" })).toHaveProperty("error");
    expect(bad({ port: 0 })).toHaveProperty("error");
    expect(bad({ channels: [] })).toEqual({ error: "Choose at least one of the NVR's channels" });
    expect(bad({ channels: [{ channel_number: 1, rtsp_url: "file:///etc/passwd" }] })).toHaveProperty("error");
    expect(bad({ channels: [{ channel_number: 1, rtsp_url: HIK(101) }, { channel_number: 1, rtsp_url: HIK(201) }] }))
      .toEqual({ error: "Channel 1 is listed twice" });
    expect(bad({ channels: [{ channel_number: 1, rtsp_url: HIK(101), edge_role: "everything" }] })).toHaveProperty("error");
    expect(parseNvrRequest({ ...body, gateway_id: undefined })).toHaveProperty("error");
  });

  it("keeps stream addresses without their login, and their host and port", () => {
    expect(maskLogin("rtsp://admin:pw@192.0.2.50:554/x")).toBe("rtsp://***:***@192.0.2.50:554/x");
    expect(maskLogin(null)).toBeNull();
    expect(streamHost(HIK(101))).toBe("192.0.2.50");
    expect(streamPort("rtsp://192.0.2.50/x")).toBe(554);
    expect(streamPort("rtsp://192.0.2.50:8554/x")).toBe(8554);
  });
});

describe("a device's cameras", () => {
  const cam = (id: string, over: Partial<CameraRow> = {}) => ({ id, name: id, kind: "CAMERA", parent_camera_id: null, ...over }) as CameraRow;

  it("list each NVR followed by its channels in order, then the others", () => {
    const rows = deviceCameraRows([
      cam("door"),
      cam("ch2", { parent_camera_id: "nvr", channel_number: 2 }),
      cam("nvr", { kind: "NVR" }),
      cam("ch1", { parent_camera_id: "nvr", channel_number: 1 }),
      cam("orphan", { parent_camera_id: "gone" }),
    ]);
    expect(rows.map((r) => [r.cam.id, r.depth])).toEqual([["nvr", 0], ["ch1", 1], ["ch2", 1], ["door", 0], ["orphan", 0]]);
  });
});
