# Ayonix Camera Gateway

A lightweight edge service installed on customer premises to bridge IP cameras with the Ayonix SaaS platform.

## Architecture

```
┌──────────────────┐   HTTPS (outbound only)   ┌─────────────────────┐
│  Ayonix SaaS     │ ◄─────────────────────────► │  Camera Gateway     │
│  (Cloud)         │                             │  (Customer LAN)     │
└──────────────────┘                             │                     │
                                                 │  ┌─ ONVIF Discovery │
                                                 │  ├─ RTSP Test       │
                                                 │  ├─ Snapshot Capture│
                                                 │  └─ Profile Fetch   │
                                                 └─────────────────────┘
```

## Components

| Component | Description |
|-----------|-------------|
| `service/` | FastAPI local service on `127.0.0.1:17610` |
| `tray/` | Windows system tray + macOS menu bar UI |
| `packaging/` | PyInstaller specs, Inno Setup, macOS DMG scripts |
| `.github/workflows/` | CI/CD for building installers |

## Local API access

The service binds `127.0.0.1` and **every route requires an API key**, because it
exposes camera credentials, live video, camera CRUD and pairing control.

* The key is generated on first run and stored in `~/.ayonix-gateway/api_key`
  (owner-readable only). `AYONIX_GATEWAY_API_KEY` overrides it.
* Present it as `X-Ayonix-Token: <key>`, `Authorization: Bearer <key>`, or a
  `?token=<key>` query parameter for URLs given to `<img>`/`<video>`.
* `GET /health` is the only route that needs no key, so liveness probes work.
* The bundled console at `http://127.0.0.1:17610` receives the key inline from
  the page the service serves — nothing to configure on the gateway machine.
  Opened from another computer, paste the key once under **Settings → Gateway
  API Key**; it is kept in that browser.

```bash
curl -H "X-Ayonix-Token: $(cat ~/.ayonix-gateway/api_key)" \
     http://127.0.0.1:17610/v1/cameras
```

Camera payloads returned by the API never include `onvif_password`, and
credentials embedded in `rtsp_url` are masked. Stream setup reads the
unredacted rows in-process.

To manage the gateway from elsewhere on the LAN, set
`AYONIX_GATEWAY_HOST=0.0.0.0`. The key is still required, and the key is not
injected into pages served to non-loopback clients. Cloud streaming does **not**
need this — the gateway dials out to the Cloudflare relay.

## Quick Start (Development)

```bash
cd gateway
python -m venv .venv
source .venv/bin/activate   # or .venv\Scripts\activate on Windows
pip install -r requirements.txt

# Start the service
python -m service.main

# In another terminal, start the tray app
python -m tray.main
```

## Install and pair

An admin generates a pairing code in frs.ayonix.com → Settings → Gateways (it
works once and expires after 10 minutes), then installs the gateway on a
machine that can reach the cameras:

| | Interactive | Unattended |
|---|---|---|
| **Windows** | Run `AyonixCameraGateway-Setup-<v>.exe`; after installing it asks for the code on **Connect to Ayonix FRS** (a rejected code can be retyped in place) | `Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /CODE=ABCD2345 [/NAME="Front office"] [/API=<url>]` |
| **Linux** | `tar xzf ayonix-camera-gateway-<v>-linux-x86_64.tar.gz && cd ayonix-camera-gateway-<v>-linux-x86_64 && sudo ./install.sh --code ABCD2345 --name "Front office"` | the same command |

Running either installer again updates the gateway and keeps its pairing.
Pairing later, or on a machine already installed:

```bash
sudo ayonix-gateway pair --code ABCD2345 --name "Front office"   # Linux
sudo ayonix-gateway status                                        # pairing, service, cloud link, cameras
sudo ayonix-gateway unpair
```

On Windows the same commands are `AyonixGatewayService.exe pair|status|unpair`
(run as Administrator), and the tray's local console still pairs too.

`pair` redeems the code with the cloud API (`POST /gateways/pair`) and writes
the credentials to the service's state; the running service notices within
seconds and connects — no restart. Then add cameras in frs.ayonix.com →
Cameras → Auto Scan; live view streams through the gateway over the relay.

Exit codes (`pair`, `install.sh`): 0 done · 2 code rejected · 3 cloud
unreachable · 4 already paired · 64 usage. A silent Windows setup whose
pairing fails exits 10 + that code (12, 13, 11).

### Linux layout

| Path | What |
|---|---|
| `/opt/ayonix-gateway/` | program (a self-contained binary from the release tarball, or a venv when installed from a checkout with `gateway/installer/install.sh`) |
| `/var/lib/ayonix-gateway/` | token, API key, camera database — `0700`, owned by the `ayonix-gateway` account |
| `/etc/systemd/system/ayonix-gateway.service` | hardened unit (`ProtectSystem=strict`, writes only the state directory) |
| `/usr/local/bin/ayonix-gateway` | the command line, run as the service account |

`sudo /opt/ayonix-gateway/uninstall.sh [--purge]` removes it; `--purge` also
deletes the state. Build the package with
`packaging/linux/build_tarball.sh <version>` (release.yml does, on Ubuntu 22.04,
and installs and pairs it on the runner before publishing).

## Environment / Config

Configuration is stored in `config.json` in the service's state directory —
`~/.ayonix-gateway` of the service account (on Windows, LocalSystem's
`%SystemRoot%\System32\config\systemprofile\.ayonix-gateway`), or
`AYONIX_GATEWAY_HOME` when set (Linux installs: `/var/lib/ayonix-gateway`):

```json
{
  "gateway_id": "uuid",
  "gateway_token": "hex-token",
  "cloud_api_base": "https://...",
  "tenant_name": "Acme Corp"
}
```

## Cameras on a small board (Raspberry Pi)

What fills a Raspberry Pi is decoding its cameras' video, not finding faces:
OpenCV decodes every frame of a stream in software, and one 1080p30 H.265
stream takes two or three of a Raspberry Pi 4's four cores. So on a small
board, or any device with hardware video decoders, the agent decodes with
the FFmpeg program instead (`service/edge/capture.py`):

| | |
|---|---|
| Hardware decoding | A Raspberry Pi 4 has an H.264 decoder (V4L2 M2M, `/dev/video10`: about **1080p60 in all**, so two 1080p30 cameras, and **no picture bigger than 1920x1080**) and an HEVC one (`/dev/video19`, **4Kp60**: eight 1080p30 cameras, or two 4K ones). Each camera gets the decoder for its codec when the decoder takes its picture and has room; a camera beyond that decodes in software and the console says why and what to set the camera to. A hardware decoder that gives a camera no picture in 20 s is dropped for software. A Raspberry Pi 5 has the HEVC decoder only. |
| Only the frames wanted | FFmpeg hands on 5 frames a second for faces (more while somebody watches the camera: 15 on a small board), not the camera's 25 or 30; each is turned into colour only if it is used. |
| Searching only when something moved | A frame where nothing moved and nobody is being followed is not searched for faces, though one is at least every 2 seconds (`MotionGate`). |
| Smaller searches | On a small board frames are searched at 640 px (faces from about 40 px in a 1080p frame), and OpenCV's threads are shared out between the cameras, one camera's search to a core. |
| Software decoding, lighter | Without the loop filter (a little blockier, a third quicker), two threads a stream. |

**For four 1080p30 cameras on a Raspberry Pi 4, set them to H.265** (in each
camera's video settings): all four then decode in hardware. In H.264 only two
fit its decoder at 30 fps; at 15 fps, four do. **A 4K camera in H.264 always
decodes in software** on a Raspberry Pi (its H.264 decoder stops at 1080p):
set it to H.265, or its main stream to 1920x1080. One 4K H.264 stream in
software takes about a third of a Raspberry Pi 4's processor; it cannot
take four.

A Raspberry Pi 4 has **no NPU** and no "TOPS" of its own: besides the video
decoders, what it has for faces is its Cortex-A72 cores' NEON instructions,
which OpenCV and ONNX Runtime use. An accelerator is an add-on: a Coral USB
Accelerator (Edge TPU, 4 TOPS) on a USB 3 port; a Raspberry Pi 5 takes a
Hailo-8L (13 TOPS) on PCIe. The agent reports one when it is attached (the
console's dashboard, Gateways); with its decoding in hardware, a Raspberry
Pi 4 finds faces for four cameras on its cores.

The service account needs the `video` and `render` groups for the decoders
(the installer gives them; run it again on a device installed before). The
console's dashboard shows what each device has and uses; each camera's line
(Cameras, Devices) says how its stream is decoded.

| Setting (environment) | |
|---|---|
| `AYONIX_EDGE_DECODER` | `auto` (default), `ffmpeg` (also on a PC), `opencv` (as before) |
| `AYONIX_EDGE_DETECT_SIDE` | how large frames are searched, in pixels (default 640 on a small board, 960 otherwise) |
| `AYONIX_EDGE_PREVIEW_FPS` | live view's frames a second (default 15 on a small board, 25 otherwise) |
| `AYONIX_EDGE_FFMPEG` | the FFmpeg program to use |
| `AYONIX_EDGE_MODELBOX` | an encrypted model container (`models.AyonixMLW`) to load the detector from, if not in the usual model folders |

## Model files

The engine loads its networks (the YuNet detector, and the ArcFace detector
and recogniser when the box does recognition itself) from plain `.onnx` files,
or, when one is present, from a single encrypted container `models.AyonixMLW`
(`service/edge/modelbox.py`). The container is decrypted in memory and the
weights are never written to disk in the clear; a container packed for one
machine (`pack-models.py --machine`) will not open on another. See
`packaging/README.md` for how it is made and what it does and does not protect.

## System Requirements

- **OS**: Windows 10+, macOS 12+, Linux with systemd (Ubuntu 22.04+, Debian 12, Raspberry Pi OS 12)
- **CPU**: Any x86_64, or 64-bit ARM (Raspberry Pi 4 or 5; no GPU required)
- **RAM**: 256 MB
- **Network**: Outbound HTTPS to Ayonix SaaS, LAN access to IP cameras
- **Dependencies**: FFmpeg (bundled with installer)
