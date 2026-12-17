/**
 * The server's live view relay (deploy/tencent/relay/relay.ts): devices are
 * asked for a camera's frames only while somebody watches, only the device
 * that hosts a camera may send its frames, and only people of the camera's
 * company may watch it.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  ASK_AGAIN_MS,
  type Camera,
  CLOSE_NO_VIEWERS,
  CLOSE_REPLACED,
  CLOSE_REVOKED,
  type Device,
  FIRST_FRAME_MS,
  GRACE_MS,
  MAX_BUFFERED,
  OPEN,
  Relay,
  RESERVE_MS,
  type Sock,
  type User,
} from "../../deploy/tencent/relay/relay";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const OTHER_COMPANY = "22222222-2222-4222-8222-222222222222";
const BOX = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_BOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CAM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ALICE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MALLORY = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

class FakeSock implements Sock {
  readyState = OPEN;
  bufferedAmount = 0;
  sent: (string | ArrayBuffer | Uint8Array)[] = [];
  closed: { code?: number; reason?: string } | null = null;
  send(data: string | ArrayBuffer | Uint8Array) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  json(): Record<string, unknown>[] {
    return this.sent.filter((d): d is string => typeof d === "string").map((d) => JSON.parse(d));
  }
  binary(): number {
    return this.sent.filter((d) => typeof d !== "string").length;
  }
}

function frame(seq = 1): Uint8Array {
  const codec = new TextEncoder().encode("mjpeg");
  const out = new Uint8Array(12 + codec.length + 4);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0, true);
  v.setUint32(4, seq, true);
  v.setUint16(8, 10, true);
  v.setUint16(10, codec.length, true);
  out.set(codec, 12);
  out.set([0xff, 0xd8, 0xff, 0xd9], 12 + codec.length);
  return out;
}

let clock = 1_000_000;
let cameras: Record<string, Camera>;
let devices: Record<string, Device | null>;
let users: Record<string, User>;
let relay: Relay;

beforeEach(() => {
  clock = 1_000_000;
  cameras = { [CAM]: { id: CAM, tenant_id: COMPANY, gateway_id: BOX } };
  devices = {
    "box-token": { gateway_id: BOX, tenant_id: COMPANY },
    "other-box-token": { gateway_id: OTHER_BOX, tenant_id: COMPANY },
    "foreign-token": { gateway_id: OTHER_BOX, tenant_id: OTHER_COMPANY },
  };
  users = {
    alice: { user_id: ALICE, tenant_id: COMPANY, platform_admin: false },
    mallory: { user_id: MALLORY, tenant_id: OTHER_COMPANY, platform_admin: false },
    admin: { user_id: MALLORY, tenant_id: null, platform_admin: true },
  };
  relay = new Relay({
    device: async (t) => devices[t] ?? null,
    user: async (t) => users[t] ?? null,
    camera: async (id) => cameras[id] ?? null,
    secret: new Uint8Array(32).fill(7),
    now: () => clock,
  });
});

async function connectBox(token = "box-token"): Promise<{ sock: FakeSock; h: ReturnType<Relay["attachControl"]> }> {
  const dev = await relay.authorizeDevice(token);
  expect(dev).not.toBeNull();
  const sock = new FakeSock();
  return { sock, h: relay.attachControl(sock, dev!, token) };
}

async function startWatching(who = "alice") {
  const r = await relay.startViewer(`Bearer ${who}`, { camera_id: CAM, quality: "main" });
  expect(r.status).toBe(200);
  const body = r.body as { viewer_session_id: string; stream_session_id: string; stream_token: string; ws_path: string };
  const url = new URL(body.ws_path, "https://x");
  expect(url.pathname).toBe("/v1/viewer/stream");
  const claims = await relay.authorizeViewer(url.searchParams.get("token"), url.searchParams.get("camera_id")!);
  expect(claims).not.toBeNull();
  const sock = new FakeSock();
  const h = relay.attachViewer(sock, claims!);
  return { body, sock, h };
}

async function openIngest(session: string, token = "box-token") {
  const ok = await relay.authorizeIngest(token, CAM, session);
  expect("status" in ok).toBe(false);
  const sock = new FakeSock();
  const h = relay.attachIngest(sock, (ok as { camera: Camera }).camera, session);
  return { sock, h };
}

describe("live view relay", () => {
  it("asks the device for the camera when the first viewer comes, and passes its frames on", async () => {
    const box = await connectBox();
    const v = await startWatching();
    const asks = box.sock.json();
    expect(asks).toEqual([{ type: "STREAM_START", camera_id: CAM, session_id: v.body.stream_session_id, quality: "main" }]);
    expect(v.sock.json()[0]).toMatchObject({ type: "hello", state: { status: "starting", device_connected: true } });

    const ingest = await openIngest(v.body.stream_session_id);
    ingest.h.message(JSON.stringify({ type: "status", status: "rtsp_connected" }));
    ingest.h.message(frame(1));
    ingest.h.message(frame(2).buffer as ArrayBuffer);
    expect(v.sock.binary()).toBe(2);
    expect(v.sock.json().at(-1)).toMatchObject({ type: "state", state: { status: "frames_decoded" } });

    // A second viewer joins the running stream: the device is not asked again,
    // and the newest frame is there at once, before the camera's next one.
    const w = await startWatching();
    expect((w.body as unknown as { first_viewer: boolean }).first_viewer).toBe(false);
    expect(w.sock.binary()).toBe(1);
    ingest.h.message(frame(3));
    expect(w.sock.binary()).toBe(2);
    expect(box.sock.json()).toHaveLength(1);
  });

  it("shows a viewer who joins a live camera its newest frame and faces at once, never a stale one", async () => {
    await connectBox();
    const v = await startWatching();
    const ingest = await openIngest(v.body.stream_session_id);
    const faces = JSON.stringify({ type: "faces", seq: 7, size: [960, 540], faces: [{ box: [1, 2, 3, 4], kind: "match", name: "Ada" }] });
    ingest.h.message(faces);
    ingest.h.message(frame(7));

    const w = await startWatching();
    const sent = w.sock.sent.filter((m) => typeof m !== "string" || !m.startsWith('{"type":"state"'));
    expect(JSON.parse(sent[0] as string).type).toBe("hello");
    expect(sent[1]).toBe(faces);
    expect(new DataView((sent[2] as Uint8Array).buffer).getUint32(4, true)).toBe(7);

    // Seconds without a frame: what the relay has is too old to show.
    clock += FIRST_FRAME_MS + 1;
    const late = await startWatching();
    expect(late.sock.binary()).toBe(0);

    // The stream restarted: nothing from before it.
    ingest.h.close();
    clock -= FIRST_FRAME_MS + 1;
    const after = await startWatching();
    expect(after.sock.binary()).toBe(0);
  });

  it("stops the device a grace period after the last viewer leaves, and not before", async () => {
    const box = await connectBox();
    const v = await startWatching();
    const ingest = await openIngest(v.body.stream_session_id);
    v.h.close();
    relay.tick();
    clock += GRACE_MS - 1000;
    relay.tick();
    expect(box.sock.json().map((m) => m.type)).toEqual(["STREAM_START"]);
    clock += 2000;
    relay.tick();
    expect(box.sock.json().at(-1)).toEqual({ type: "STREAM_STOP", camera_id: CAM, session_id: v.body.stream_session_id });
    expect(ingest.sock.closed?.code).toBe(CLOSE_NO_VIEWERS);
  });

  it("keeps the stream for a viewer who comes back within the grace period", async () => {
    const box = await connectBox();
    const v = await startWatching();
    await openIngest(v.body.stream_session_id);
    v.h.close();
    relay.tick();
    clock += GRACE_MS / 2;
    await startWatching();
    clock += GRACE_MS;
    relay.tick();
    expect(box.sock.json().map((m) => m.type)).toEqual(["STREAM_START"]);
  });

  it("waits for a device that is not connected, and asks it once it connects", async () => {
    const v = await startWatching();
    expect(v.sock.json()[0]).toMatchObject({
      state: { status: "waiting_device", last_error: { code: "device_offline" } },
    });
    const box = await connectBox();
    expect(box.sock.json()).toEqual([
      { type: "STREAM_START", camera_id: CAM, session_id: expect.any(String), quality: "main" },
    ]);
    expect(v.sock.json().at(-1)).toMatchObject({ type: "state", state: { status: "starting", last_error: null } });
  });

  it("asks again when nothing comes, keeping the device's reason on show", async () => {
    const box = await connectBox();
    const v = await startWatching();
    box.h.message(
      JSON.stringify({
        type: "STREAM_RESULT",
        camera_id: CAM,
        session_id: v.body.stream_session_id,
        ok: false,
        error: "camera_not_found",
      }),
    );
    expect(v.sock.json().at(-1)).toMatchObject({ state: { status: "failed", last_error: { code: "camera_not_found" } } });
    clock += ASK_AGAIN_MS;
    relay.tick();
    expect(box.sock.json().map((m) => m.type)).toEqual(["STREAM_START", "STREAM_START"]);
    expect(v.sock.json().at(-1)).toMatchObject({ state: { status: "starting", last_error: { code: "camera_not_found" } } });
  });

  it("takes frames only from the device that hosts the camera", async () => {
    await connectBox();
    const v = await startWatching();
    expect(await relay.authorizeIngest("other-box-token", CAM, v.body.stream_session_id)).toMatchObject({ status: 403 });
    expect(await relay.authorizeIngest("foreign-token", CAM, v.body.stream_session_id)).toMatchObject({ status: 403 });
    expect(await relay.authorizeIngest("nope", CAM, v.body.stream_session_id)).toMatchObject({ status: 401 });
    expect(await relay.authorizeIngest("box-token", "not-a-uuid", "s")).toMatchObject({ status: 400 });
  });

  it("lets only the camera's company (or a platform admin) watch it", async () => {
    expect(await relay.startViewer("Bearer mallory", { camera_id: CAM })).toMatchObject({ status: 403 });
    expect(await relay.startViewer("Bearer nobody", { camera_id: CAM })).toMatchObject({ status: 401 });
    expect(await relay.startViewer(null, { camera_id: CAM })).toMatchObject({ status: 401 });
    expect(await relay.status("Bearer mallory", CAM)).toMatchObject({ status: 403 });
    expect(await relay.startViewer("Bearer admin", { camera_id: CAM })).toMatchObject({ status: 200 });
    cameras[CAM] = { ...cameras[CAM], gateway_id: null };
    expect(await relay.startViewer("Bearer alice", { camera_id: CAM })).toMatchObject({ status: 409 });
  });

  it("refuses a viewer token that is forged, expired, for another camera, or never let in", async () => {
    const r = await relay.startViewer("Bearer alice", { camera_id: CAM });
    const token = new URL((r.body as { ws_path: string }).ws_path, "https://x").searchParams.get("token")!;
    const [body, sig] = token.split(".");
    expect(await relay.authorizeViewer(`${body}.${sig.slice(0, -2)}AA`, CAM)).toBeNull();
    expect(await relay.authorizeViewer(token, "ffffffff-ffff-4fff-8fff-ffffffffffff")).toBeNull();
    const forged = await new Relay({
      device: async () => null,
      user: async () => null,
      camera: async () => null,
      secret: new Uint8Array(32).fill(9),
      now: () => clock,
    }).sign({ camera_id: CAM, viewer_id: "v", tenant_id: COMPANY, user_id: ALICE, exp: clock / 1000 + 60 });
    expect(await relay.authorizeViewer(forged, CAM)).toBeNull();
    clock += RESERVE_MS + 1000;
    relay.tick();
    expect(await relay.authorizeViewer(token, CAM)).toBeNull();
  });

  it("passes the faces of an AI box's frame on ahead of it", async () => {
    await connectBox();
    const v = await startWatching();
    const ingest = await openIngest(v.body.stream_session_id);
    const faces = JSON.stringify({ type: "faces", seq: 1, size: [960, 540], faces: [{ box: [1, 2, 3, 4], kind: "match", name: "Ada" }] });
    ingest.h.message(faces);
    ingest.h.message(frame(1));
    // After the hello, leaving out the status changes.
    const after = v.sock.sent.slice(1).filter((m) => typeof m !== "string" || !m.startsWith('{"type":"state"'));
    expect(after[0]).toBe(faces);
    expect(typeof after[1]).not.toBe("string");
  });

  it("skips a viewer that is too far behind, without holding up the others", async () => {
    await connectBox();
    const slow = await startWatching();
    const fast = await startWatching();
    const ingest = await openIngest(slow.body.stream_session_id);
    slow.sock.bufferedAmount = MAX_BUFFERED + 1;
    ingest.h.message(frame(1));
    ingest.h.message(frame(2));
    expect(slow.sock.binary()).toBe(0);
    expect(fast.sock.binary()).toBe(2);
  });

  it("stops one of the caller's own viewers only", async () => {
    await connectBox();
    const v = await startWatching();
    await relay.stopViewer("Bearer admin", { viewer_session_id: v.body.viewer_session_id, camera_id: CAM });
    expect(v.sock.closed).toBeNull();
    await relay.stopViewer("Bearer alice", { viewer_session_id: v.body.viewer_session_id, camera_id: CAM });
    expect(v.sock.closed?.code).toBe(1000);
  });

  it("replaces a device's older sockets with its newer ones", async () => {
    const first = await connectBox();
    const second = await connectBox();
    expect(first.sock.closed?.code).toBe(CLOSE_REPLACED);
    const v = await startWatching();
    expect(second.sock.json()).toHaveLength(1);
    const a = await openIngest(v.body.stream_session_id);
    const b = await openIngest(v.body.stream_session_id);
    expect(a.sock.closed?.code).toBe(CLOSE_REPLACED);
    a.h.message(frame(1)); // the replaced one's late frame
    b.h.message(frame(2));
    expect(v.sock.binary()).toBe(1);
    first.h.close(); // the old control socket's close must not drop the new one
    expect((await relay.status("Bearer alice", CAM)).body).toMatchObject({ device_connected: true });
  });

  it("closes the sockets of a device revoked while connected", async () => {
    const box = await connectBox();
    const v = await startWatching();
    const ingest = await openIngest(v.body.stream_session_id);
    devices["box-token"] = null;
    await relay.recheckDevices();
    expect(box.sock.closed?.code).toBe(CLOSE_REVOKED);
    expect(ingest.sock.closed?.code).toBe(CLOSE_REVOKED);
    expect(v.sock.json().at(-1)).toMatchObject({ state: { status: "waiting_device" } });
  });

  it("follows a camera moved to another device", async () => {
    const box = await connectBox();
    const other = await connectBox("other-box-token");
    const v = await startWatching();
    const ingest = await openIngest(v.body.stream_session_id);
    cameras[CAM] = { ...cameras[CAM], gateway_id: OTHER_BOX };
    await startWatching();
    expect(box.sock.json().at(-1)).toMatchObject({ type: "STREAM_STOP", camera_id: CAM });
    expect(ingest.sock.closed?.code).toBe(CLOSE_REPLACED);
    expect(other.sock.json()).toEqual([
      { type: "STREAM_START", camera_id: CAM, session_id: expect.any(String), quality: "main" },
    ]);
  });

  it("turns away frames that arrive after everybody left", async () => {
    const box = await connectBox();
    const r = await relay.startViewer("Bearer alice", { camera_id: CAM });
    const session = (r.body as { stream_session_id: string }).stream_session_id;
    clock += RESERVE_MS + 1000;
    relay.tick(); // the viewer never connected
    const ok = await relay.authorizeIngest("box-token", CAM, session);
    const sock = new FakeSock();
    relay.attachIngest(sock, (ok as { camera: Camera }).camera, session);
    expect(sock.closed?.code).toBe(CLOSE_NO_VIEWERS);
    expect(box.sock.json().at(-1)).toMatchObject({ type: "STREAM_STOP", camera_id: CAM, session_id: session });
  });
});
