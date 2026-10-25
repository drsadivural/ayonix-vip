# Ayonix FRS on Tencent Cloud

One Tencent Cloud server runs the whole system: the Ayonix FRS 1:N engine,
the inference server with its gallery, and the console. The
**Deploy to Tencent Cloud** workflow (`.github/workflows/deploy-tencent.yml`)
builds it from this repository and installs it over SSH. Every later run
updates it the same way.

It's the self-contained stack from `docker/OFFLINE_DEPLOYMENT.md`. It doesn't
use Supabase or Cloudflare at all, so it keeps working where those are slow or
blocked (mainland China). frs.ayonix.com is unaffected and keeps running as
before.

```
browser ──HTTPS──▶ Caddy (with a domain: Let's Encrypt) ─┐
                   or the console's own nginx (no domain) ┤
                                                          ▼
                       nginx: sign-in, then /api and /ws with the API key
                                                          │  compose network only
                                                          ▼
                       ayonix-server :8100 ── engine (models/ayonix_frs_1n)
                                           └─ gallery (volume ayonix-frs_ayonix-data)
```

## 1. Create the server

**Lighthouse** (轻量应用服务器) or **CVM**:

| | |
|---|---|
| Image | **Ubuntu Server 24.04 LTS** |
| Size | 4 vCPU / 8 GB RAM or more; 60 GB disk |
| Login | **SSH key pair**. Create one in the console (SSH keys / 密钥), bind it to the server, and keep the downloaded private key. |

The engine runs on CPU at about 1.1 s per face, so more cores give faster
matches. This deploy doesn't set up a GPU.

**Region and ICP filing.** In a mainland China region (Guangzhou, Shanghai,
Beijing…), a domain served from the server needs an **ICP filing (备案)**
before ports 80/443 will serve it. Hong Kong, Singapore, Tokyo and other
regions outside the mainland need no filing.

## 2. Open the firewall

Use the Lighthouse **firewall** (防火墙), or the CVM **security group**:

| Port | Why |
|---|---|
| TCP 22 | The deploy logs in over SSH. GitHub's runners have no fixed address, so this has to be open; key-only login keeps it safe. |
| TCP 80 | HTTP, which redirects to HTTPS. Let's Encrypt also checks the domain over it. |
| TCP 443 | The console. |
| UDP 443 | Optional: HTTP/3, with a domain. |

Open nothing else. The inference server's port 8100 isn't published at all,
and each deploy checks that it stays closed to the internet.

## 3. A domain (recommended)

Without a domain, the console is `https://<server IP>` on a self-signed
certificate: the browser warns once, and Verification's webcam works after you
accept. With one, it's `https://<domain>` on a Let's Encrypt certificate that
renews itself.

Add an **A record** for the domain (e.g. `frs-cn.ayonix.com`) pointing at the
server's public IP **before** deploying. If ayonix.com's DNS is on Cloudflare,
set the record to **DNS only** (grey cloud), so Let's Encrypt reaches the
server directly.

## 4. Add the secrets

In GitHub, go to **Settings → Secrets and variables → Actions**.

| Secret | Value |
|---|---|
| `TENCENT_HOST` | The server's public IP |
| `TENCENT_SSH_KEY` | The private key file from step 1, whole |
| `TENCENT_SSH_HOST_KEY` | Recommended: the output of `ssh-keyscan -t ed25519 <IP>`, run once from your own machine |
| `AYONIX_FRS_PACKAGE_URL` | The engine package `ayonix_frs_1n-<ver>.tar.gz`. A Google Drive link shared as "Anyone with the link" works. Only read when the server has no engine yet. |
| `FRS_CONSOLE_PASSWORD` | Optional: the console's password. If unset, the server makes one. |

| Variable (optional) | Default |
|---|---|
| `TENCENT_DOMAIN` | none: the IP with a self-signed certificate |
| `TENCENT_SSH_USER` | `ubuntu` |
| `TENCENT_SSH_PORT` | `22` |
| `FRS_CONSOLE_USER` | `admin` |

## 5. Deploy

Go to **Actions → Deploy to Tencent Cloud → Run workflow**. The first run
takes 15–30 minutes, mostly uploading the engine (1.6 GB) and the images. Later
runs send only what changed.

The run:

1. Installs Docker on the server if it's missing, using Ubuntu's packages from
   the server's own apt mirror (on Tencent Cloud, `mirrors.tencentyun.com`).
   The server never needs Docker Hub, npm or PyPI: the images are built on
   GitHub and copied over.
2. Makes the server's API key and the console login. Both stay on the server.
3. Downloads the engine package, verifies every file against its
   `SHA256SUMS`, and installs it. This only happens the first time, or when
   you tick **update_engine**.
4. Starts the stack. Then it waits until the engine reports `ready`, and checks
   that the console asks for the sign-in and answers once signed in, from the
   server and from the internet.

The run's summary shows the console's address. To sign in, use `admin` and the
`FRS_CONSOLE_PASSWORD` secret. If you didn't set that secret, run this to see
the password the server made:

```bash
ssh ubuntu@<IP> sudo ayonix-frs login
```

You can also deploy from your own machine, if it has Docker, ssh and rsync:

```bash
TENCENT_HOST=<IP> AYONIX_FRS_PACKAGE_URL=<url> deploy/tencent/deploy.sh --domain frs-cn.ayonix.com
```

## Running it

On the server:

```bash
sudo ayonix-frs status      # what's running, the deployed version, the engine's state
sudo ayonix-frs logs        # follow the logs (or: logs ayonix-server)
sudo ayonix-frs login       # the console's username and password
sudo ayonix-frs rollback    # back to the previous deploy, if the new one misbehaves
```

Everything lives in `/opt/ayonix-frs`. To change thresholds or the profile,
edit `.env` there (`RECOGNITION_THRESHOLD`, `AYONIX_PROFILE`…; see
`docker/OFFLINE_DEPLOYMENT.md`), then redeploy. Deploys keep `.env`.

**Back up** the gallery: it's the Docker volume `ayonix-frs_ayonix-data`,
which holds the database and the enrolment photos. Either use Tencent's disk
snapshots, or copy the volume out:

```bash
sudo docker run --rm -v ayonix-frs_ayonix-data:/data -v "$PWD":/out ubuntu:24.04 \
  tar -czf /out/ayonix-data-$(date +%F).tar.gz -C /data .
```

## Cameras

The server reaches cameras over RTSP like the on-premise stack does. In the
cloud, that means each camera's RTSP address has to be reachable from the
server: a public address, port forwarding, or a VPN into the site. ONVIF
discovery only works on a LAN, so it finds nothing here. Verification with
the browser's webcam needs nothing extra.

## License

The engine's recognition weights (`cvlface_vit_kprpe_fastrpe.onnx`,
`topofr_r100.onnx`, `lvface_b_glint360k.onnx`, `det_10g.onnx`,
`dfa_resnet50_160.onnx`) are licensed for **research / non-commercial use
only**. Putting them on a public server doesn't change that. A commercial
deployment needs those weights commercially licensed or replaced; see the
package's `LICENSE_NOTICE.md`. The package is never stored in this
repository: the deploy downloads it from your URL and copies it to the server.
