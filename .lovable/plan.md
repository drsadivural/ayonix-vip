
# Enterprise Hybrid Camera + NVR Discovery & Multi-View

This plan upgrades discovery, channel enumeration, the Cameras page tree, and the FRSHUB viewer to enterprise-grade. All work is additive — existing analytics, verification pipeline, RLS policies, recognition hooks, and offline mode stay intact.

---

## Step 1 — Hybrid Discovery Engine (Gateway)

Discovery runs in the **gateway** (LAN side), not the cloud. We extend `gateway/service/` with a unified discovery engine that fans out to multiple protocols in parallel and merges results.

New module: `gateway/service/discovery/` with sub-modules:

- `onvif_probe.py` — refactor of existing `onvif_handler.py` WS-Discovery (kept).
- `sadp.py` — **Hikvision SADP** (UDP multicast `239.255.255.250:37020` + unicast 37020). Sends the SADP `<Probe>` XML, parses replies for: `DeviceType`, `DeviceDescription` (model), `MAC`, `SerialNo`, `IPv4Address`, `Port`, `HttpPort`, `DSPVersion` (firmware), `Activated`, `SubSerialNumber`. Determines RTSP capability from device family lookup (Hik NVR/IPC always has 554) and ONVIF capability from `Support` field.
- `dahua_discovery.py` — Dahua DHIP discovery on UDP 37810 (binary header + JSON payload `{"method":"DHDiscover.search"}`).
- `rtsp_validator.py` — for each candidate device, probe RTSP/554 and HTTP/80 with short timeouts to confirm liveness.
- `fingerprint.py` — pulls `/ISAPI/System/deviceInfo` (Hik), `/cgi-bin/magicBox.cgi?action=getSystemInfo` (Dahua), and ONVIF `GetDeviceInformation` to confirm vendor/model/firmware/serial.
- `merge.py` — duplicate suppression with priority **MAC → Serial → ONVIF UUID → RTSP endpoint (host:port/path)**. Returns one canonical `DiscoveredDevice`.

New endpoint: `POST /v1/discovery/scan` with body `{ timeoutSec, protocols: ["onvif","sadp","dahua"] }` → returns `jobId`. `GET /v1/discovery/scan/{jobId}` returns merged device list with shape:

```
{
  id, vendor, model, kind: "NVR"|"IPC", ip, port,
  mac, serial, firmware, channels: number|null,
  capabilities: { onvif, rtsp, isapi, sadp },
  source: ["sadp","onvif"], onvif_xaddr, onvif_uuid
}
```

The existing `/v1/onvif/discover` endpoint is preserved for backward compatibility.

---

## Step 2 — NVR Channel Enumeration

New module `gateway/service/nvr/` with vendor adapters:

- `hikvision.py`
  - Login via Digest auth to `/ISAPI/ContentMgmt/InputProxy/channels` and `/ISAPI/Streaming/channels` to enumerate channels.
  - For each channel pull: name, channel number, codec, resolution, FPS, mainstream URL `rtsp://user:pass@ip:554/Streaming/Channels/<ch>01`, substream `<ch>02`, online state from `/ISAPI/ContentMgmt/InputProxy/channels/<id>/status`.
  - Confirmed working with **DS-7104NI-Q1/4P/M** (4-channel PoE NVR) — uses `/ISAPI/ContentMgmt/InputProxy/channels` for connected IP cameras.
- `dahua.py` — uses `/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle` and RTSP `rtsp://user:pass@ip:554/cam/realmonitor?channel=N&subtype=0|1`.
- `onvif_nvr.py` — ONVIF `GetProfiles` per media service for generic NVRs.

New endpoint `POST /v1/nvr/enumerate` body `{ ip, port, vendor, username, password }` → returns array of channel objects. Credentials stay in the gateway, never sent to the cloud.

### Storage model

`cameras` table already supports the needed fields. We add (migration):

- `parent_camera_id uuid NULL` — references parent NVR row.
- `kind text NOT NULL DEFAULT 'CAMERA'` — `NVR` | `CAMERA` | `WEBCAM`.
- `vendor text`, `model text`, `mac text`, `serial text`, `firmware text`, `channel_number int`, `substream_url text`.

NVR is stored as one row (`kind='NVR'`, no rtsp_url), each child channel as a row with `parent_camera_id` set. RLS unchanged — same `tenant_id` scoping. Local SQLite registry in `gateway/service/camera_registry.py` mirrors the same columns.

---

## Step 3 — Cameras Page Tree UI

`src/pages/Cameras.tsx` is restructured around a hierarchical tree. The current discovery drawer, add-camera flow, gateway integration, and analytics callouts are kept; only the list view changes.

New components (`src/components/cameras/`):

- `CameraTree.tsx` — virtualized tree (uses `@tanstack/react-virtual`, already in deps via shadcn). Roots:
  - **Server AYONIX** (always present) → groups `Local Server` + each NVR.
  - `Local Server` node — contains every camera with `parent_camera_id IS NULL` and `kind != 'NVR'` (RTSP/ONVIF cams added directly + WEBCAM).
  - One node per NVR row, expandable to its channels.
- `TreeNode.tsx` — expand/collapse chevron, vendor icon (Hik/Dahua/ONVIF/Webcam/Server), online badge, health dot, channel count chip for NVRs, stream status + detection status pill for cameras.
- `CameraTreeToolbar.tsx` — Auto-Scan button (calls new `/v1/discovery/scan`), Add Camera, Add NVR, search filter, expand/collapse all.
- `AddNvrDialog.tsx` — manual NVR add (vendor select, IP, port, creds, "Test & Enumerate" button → preview channels before saving).
- `DiscoveryResultsDialog.tsx` — replaces current discovery drawer; shows merged devices grouped by NVR vs standalone, with per-row "Add" / "Enumerate channels & add all".

Styling follows the existing luxury biometric theme (charcoal + gold, glass cards, smooth Framer-style transitions via Tailwind `transition-all`). Dark/light already handled by existing token system. All copy uses i18n keys (added to `src/locales/*`).

The existing single-camera preview (`CameraPreview`) and webcam path remain reachable from a tree node's "Preview" action.

---

## Step 4 — FRSHUB Multi-Camera View (1 / 4 / 9 / 16)

Upgrade `src/pages/Verification.tsx` + `src/components/verification/CameraGrid.tsx` (already exists with grid presets — extend, don't replace).

### Frontend

- `GridPresetSelector` already supports presets — extend to 1/4/9/16 with explicit aspect handling.
- Each tile (`CameraTile.tsx`) uses **MJPEG over HTTP from the gateway** as the transport: gateway exposes `GET /v1/stream/{cameraId}/mjpeg?quality=sub|main` which is served by a **shared FFmpeg worker** (one per channel, many viewers). Browser `<img>` consumes the multipart MJPEG — zero browser codec issues, works with H.264/H.264+/H.265/H.265+ (FFmpeg decodes, re-encodes to MJPEG), low memory, no WebRTC complexity. This is the same approach Blue Iris uses for grid views.
- **Substream auto-switch**: in 4/9/16 layouts each tile requests `quality=sub`; on maximize (existing `MatchInspectorModal` / fullscreen) it requests `quality=main`. Cap MJPEG at 10 FPS for 16-grid, 15 FPS for 9, 25 FPS for 1/4 (dynamic FPS scaling).
- Virtualized rendering: only tiles in viewport mount the `<img>`; off-screen tiles unmount and the gateway worker is reference-counted so the FFmpeg process is killed when last viewer disconnects (prevents memory leaks).
- Frame-skip under overload: tile measures decode time via `requestAnimationFrame`; if browser FPS < 20 it drops to a lower MJPEG quality endpoint (`?quality=sub&fps=5`).
- Auto-reconnect: `<img>` `onerror` triggers exponential backoff (1s, 2s, 5s, max 10s) reload of the MJPEG URL with a cache-buster.

### Gateway streaming worker

New module `gateway/service/streaming/`:

- `stream_manager.py` — registry keyed by `(cameraId, quality)`; reference-counted. Spawns `ffmpeg_worker.py` per stream.
- `ffmpeg_worker.py` — `ffmpeg -rtsp_transport tcp -stimeout 5000000 -i <rtsp> -an -vf scale=...,fps=... -f mjpeg -q:v <q> pipe:1`. Watchdog thread: if no frame for 8 s, kill + restart with exponential backoff. Connection pool limits concurrent ffmpeg processes (configurable, default 32).
- `mjpeg_router.py` — FastAPI streaming response that fans out the worker's stdout to N HTTP clients (one process, many sockets). Implements per-client buffer with drop-old policy so a slow client never stalls others.

Result: **one RTSP pull per channel**, multiple viewers reuse the same worker, watchdog handles reconnects, no browser codec dependency, supports H.264/H.264+/H.265/H.265+/MJPEG transparently.

---

## Step 5 — Cloud-side glue

- New edge function `gateway-discovery-proxy` (or extend existing `gateway-api`): receives `command_type='discovery_scan'` / `'nvr_enumerate'` / `'add_nvr_with_channels'`, writes to `gateway_commands`. Gateway already polls this table.
- `useCameras` hook gains `parent_camera_id` and `kind` mapping. New `useCameraTree()` hook builds the tree client-side from the existing query (no extra round-trip).
- New `useDiscoveryScan()` hook wraps gateway command create + poll.

---

## Step 6 — Performance & Safety

- **Virtual scrolling** for both tree and grid via `@tanstack/react-virtual`.
- **Lazy MJPEG mount** — off-screen tiles do not connect.
- **Dynamic FPS** based on layout density.
- **GPU**: ffmpeg uses `-hwaccel auto` (NVDEC/QSV/VideoToolbox/VAAPI auto-detected); falls back to CPU cleanly.
- **Connection pool** in `stream_manager.py` with hard cap and FIFO eviction of idle streams.
- **Memory leak guards**: tile cleanup on unmount, gateway worker SIGKILL on refcount=0, periodic `psutil` RSS check with auto-restart of any worker > 500 MB.
- Existing recognition pipeline (`useWebcamRecognition`, `useOfflineRecognition`) is untouched — it can subscribe to the same MJPEG stream by URL if needed later, but current behavior is preserved.

---

## Files to add / modify

**Gateway (new)**
- `gateway/service/discovery/{__init__,sadp,dahua_discovery,rtsp_validator,fingerprint,merge}.py`
- `gateway/service/nvr/{__init__,hikvision,dahua,onvif_nvr}.py`
- `gateway/service/streaming/{__init__,stream_manager,ffmpeg_worker,mjpeg_router}.py`

**Gateway (edit)**
- `gateway/service/main.py` — register new routers, new endpoints `/v1/discovery/scan`, `/v1/nvr/enumerate`, `/v1/stream/{id}/mjpeg`.
- `gateway/service/camera_registry.py` — add `parent_camera_id`, `kind`, `vendor`, `model`, `mac`, `serial`, `firmware`, `channel_number`, `substream_url` columns + migration.
- `gateway/service/onvif_handler.py` — keep, called by new `discovery/onvif_probe.py`.
- `gateway/ui/src/lib/api.ts` + `gateway/ui/src/pages/CameraDiscovery.tsx` — surface new endpoints in the local gateway UI too.
- `gateway/requirements.txt` — no new deps (uses stdlib socket + existing httpx/ffmpeg).

**Cloud DB**
- New migration: add NVR columns to `public.cameras`, add CHECK on `kind`, index `(tenant_id, parent_camera_id)`. RLS policies unchanged.

**Cloud frontend (new)**
- `src/components/cameras/{CameraTree,TreeNode,CameraTreeToolbar,AddNvrDialog,DiscoveryResultsDialog}.tsx`
- `src/hooks/useCameraTree.ts`, `src/hooks/useDiscoveryScan.ts`, `src/hooks/useNvrEnumerate.ts`
- `src/components/verification/MjpegTile.tsx` — new MJPEG-based tile.

**Cloud frontend (edit)**
- `src/pages/Cameras.tsx` — replace flat list with `<CameraTree>`; keep existing add/preview/delete logic.
- `src/hooks/useCameras.ts` — extend `CameraRow` with new fields.
- `src/components/verification/{CameraGrid,GridPresetSelector,CameraTile}.tsx` — 1/4/9/16 presets, MJPEG tile, sub/main switch, virtualization.
- `src/locales/{en,ja,ar,es,ru}.ts` — new keys: `cameras.tree.*`, `cameras.nvr.*`, `verification.grid.*`.

**Edge functions**
- `supabase/functions/gateway-api/index.ts` — accept new command types.

---

## Out of scope (kept as-is)

- Recognition pipeline, embeddings, verification logs, billing, RBAC, license, integrations, evaluation — untouched.
- Existing offline mode / inference server — untouched (MJPEG endpoint is gateway-only; offline server already has its own MJPEG path per memory).
- Existing single-camera webcam capture flow.

---

## Hardware verification target

Acceptance criteria includes a manual smoke test against a **Hikvision DS-7104NI-Q1/4P/M**:

1. Auto-Scan from Cameras page → NVR appears under "Server AYONIX".
2. Provide creds → 4 channels enumerated and stored as children.
3. Open Verification, choose 4-grid → all 4 channels stream concurrently using substream, no freezes for 10 min.
4. Maximize one tile → switches to mainstream automatically.
5. Pull network on one channel → tile shows "reconnecting", recovers within 10 s when restored.

After approval I'll implement gateway-side first (discovery + NVR + streaming), ship a new gateway version, then the cloud UI changes.
