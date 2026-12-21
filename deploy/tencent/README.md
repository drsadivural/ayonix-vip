# Ayonix FRS on your own server

One Linux server runs the whole system:

- the console (frs.ayonix.com);
- its own database, sign-in, file storage, realtime updates and edge functions,
  which are the open-source Supabase services the hosted project used to run on;
- the face recogniser: the Ayonix FRS 1:N engine, or ArcFace (InsightFace's models;
  see [Recognition engine](#recognition-engine)).

It doesn't depend on supabase.com, Lovable or any other hosted service. The
scripts are written for Tencent Cloud, but any Ubuntu server works.

```
browser / edge apps ──HTTPS──▶ web (Caddy): the console, and the APIs on the same address
                                 ├─ /auth/v1       auth       sign-in (GoTrue)
                                 ├─ /rest/v1       rest       database API (PostgREST)
                                 ├─ /storage/v1    storage    enrollment photos
                                 ├─ /realtime/v1   realtime   live updates
                                 └─ /functions/v1  functions  edge functions ──▶ ayonix-server (engine)
                               db (PostgreSQL) under all of them
Studio (database admin): on the server's loopback only, through an SSH tunnel
```

Only ports 80 and 443 are public. The database, the engine and the internal
services aren't published, and every deploy checks from the outside that
they stay closed.

**The old data is gone.** The hosted Supabase project the console used before
no longer exists, so its users, people and photos can't be copied over. This
server starts empty. The deploy creates an administrator account. Everyone
else signs up again, or the administrator adds them in **User Management**.
Edge apps (the Windows and Linux camera gateways) pair again with a new code
from **Settings → Gateways**.

## 1. The server

**Lighthouse** (轻量应用服务器) or **CVM**:

| | |
|---|---|
| Image | **Ubuntu Server 24.04 LTS** (22.04 also works) |
| Size | 4 vCPU / 8 GB RAM at least; 8 vCPU / 16 GB for many cameras. 80 GB disk. |
| CPU | **x86-64** (Intel or AMD), with AVX2, for the Ayonix engine: its package is built for x86-64 only. On an ARM server (on AWS, the Graviton types, whose names have a "g": m6g, c7g, r6g) it can't run, and emulating it takes about 10 minutes per image. The deploy checks this when it installs the package and stops before changing anything. **An ARM server works with the ArcFace engine** (`--engine arcface`). |
| Login | An **SSH key pair**, or a password, for the `ubuntu` user |

The engine runs on CPU. More cores give faster matches.

**Region.** Choose a region outside mainland China: Hong Kong, Singapore or
Tokyo.

- **Software downloads.** The server downloads Supabase's images from
  `ghcr.io`, and the edge functions download their libraries from `esm.sh`
  and `jsr.io` the first time they start. Those can be slow or blocked from the
  mainland.
- **ICP filing.** A mainland region needs an ICP filing (备案) before a
  domain is served on 80/443.

## 2. Open the firewall

In the Lighthouse **firewall** (防火墙) or the CVM **security group**:

| Port | Why |
|---|---|
| TCP 22 | SSH, for you and for the deploy |
| TCP 80 | HTTP. It redirects to HTTPS, and Let's Encrypt checks the domain over it. |
| TCP 443 | The console and its APIs |
| UDP 443 | Optional: HTTP/3 |

Open nothing else.

## 3. Point the domain at it

Add (or change) the **A record** for `frs.ayonix.com` to the server's public
IP, **before** deploying. Caddy gets a Let's Encrypt certificate for it and
renews it by itself.

If ayonix.com's DNS is on Cloudflare, set the record to **DNS only** (grey
cloud). That way Let's Encrypt reaches the server directly.

Pointing frs.ayonix.com here moves the site to this server. The edge apps
connect to `https://frs.ayonix.com/functions/v1/gateway-api` by default, so
they find it there too.

Without a domain, the console is `https://<server IP>` on a self-signed
certificate. The browser warns once, and Verification's webcam works after you
accept. The edge apps won't pair with a self-signed server, so use a domain
for them.

## 4. Deploy

### On the server itself (simplest)

Log in to the server (`ssh ubuntu@<IP>`, or Lighthouse's web terminal) and run:

```bash
sudo apt-get update && sudo apt-get install -y git docker.io docker-compose-v2 rsync
git clone https://github.com/drsadivural/Ayonix-FRSHUB.git && cd Ayonix-FRSHUB
git checkout <branch or tag to deploy>

sudo FRS_ADMIN_EMAIL=you@ayonix.com \
     AYONIX_FRS_PACKAGE_URL='<link to ayonix_frs_1n-<ver>.tar.gz>' \
     deploy/tencent/deploy.sh --local --domain frs.ayonix.com
```

The repository is private: for `git clone`, sign in with a GitHub token or a
deploy key. `AYONIX_FRS_PACKAGE_URL` is the engine package. A Google Drive
link shared as "Anyone with the link" works. It's needed only the first time.
To update later, run `git pull` and the same `deploy.sh` command (without the
package URL).

### On a server that already runs a web server

If the server already serves other sites on 80/443 (Caddy, nginx), the
console can't take those ports. Deploy it behind that web server instead:

```bash
sudo deploy/tencent/deploy.sh --local --domain frs.ayonix.com --behind-proxy 8780
```

The console then listens only on `127.0.0.1:8780`. Your web server keeps the
certificate and forwards the domain to that port. With Caddy, that's a
separate file:

```
# /etc/caddy/ayonix-frs.caddy
frs.ayonix.com {
	reverse_proxy 127.0.0.1:8780
}
```

Add `import /etc/caddy/ayonix-frs.caddy` to `/etc/caddy/Caddyfile`, then run
`sudo caddy validate --config /etc/caddy/Caddyfile` and
`sudo systemctl reload caddy`. The deploy also prints an nginx equivalent.
Don't block the camera in that site's headers (for example, a
`Permissions-Policy: camera=()`): Verification needs it.

The stack's own names don't collide with another self-hosted Supabase on the
same machine: its project is `ayonix-frs`, and its containers are
`ayonix-*`.

### When 80 and 443 belong to something that can't forward

When another program holds 80 and 443 and can't forward to the console (IIS
on a Windows machine, say), serve the console on its own port instead:

```bash
sudo TENCENT_HOST=192.168.3.10 deploy/tencent/deploy.sh --local \
     --https-port 9443 --http-port 9080
```

The console is then `https://192.168.3.10:9443`, and plain HTTP on 9080 only
redirects there. This works with an IP address and its self-signed
certificate. A domain's Let's Encrypt certificate needs 80 and 443, so use
`--behind-proxy` for a domain. Later deploys keep the ports; `--https-port
443 --http-port 80` goes back. `--studio-port N` moves Supabase Studio off
`127.0.0.1:3000` when something else uses that port.

### More than one address

`--also` makes the console answer on more addresses, on the same port:
another IP of the machine, or another name. AI boxes and NVRs keep the
server's own address (`TENCENT_HOST`, or `--domain`). They download their
agent from it and report to it, so it must be an address they can reach. A
machine that devices reach on its LAN while you reach it over Tailscale is
deployed with the LAN address:

```bash
sudo TENCENT_HOST=192.168.1.18 deploy/tencent/deploy.sh --local \
     --https-port 9443 --http-port 9080 --also 100.112.54.44
```

The certificate a browser is given is the LAN address's, so on the other
address the browser also warns that the name differs. Later deploys keep the
addresses; `--also none` removes them.

### On a Windows PC

The server runs in WSL 2 there, with Windows keeping the distro running and
forwarding one port to the console. See `deploy/windows/README.md`.

### From another machine, over SSH

From a Linux or macOS machine (or WSL) with Docker, ssh and rsync, that can
log in to the server with a key:

```bash
TENCENT_HOST=<server IP> FRS_ADMIN_EMAIL=you@ayonix.com \
AYONIX_FRS_PACKAGE_URL='<engine package link>' \
deploy/tencent/deploy.sh --domain frs.ayonix.com
```

The images are built on that machine and copied over. Later deploys send only
the layers that changed.

### From GitHub Actions

**Actions → Deploy to Tencent Cloud → Run workflow** does the same as the SSH
deploy. Set these up first in **Settings → Secrets and variables → Actions**:

| Secret | Value |
|---|---|
| `TENCENT_HOST` | The server's public IP |
| `TENCENT_SSH_KEY` | The private key of the server's SSH key pair, whole |
| `TENCENT_SSH_HOST_KEY` | Recommended: the output of `ssh-keyscan -t ed25519 <IP>` |
| `AYONIX_FRS_PACKAGE_URL` | The engine package link (first deploy, or with **update_engine**) |
| `FRS_ADMIN_PASSWORD` | Optional: the administrator's password. Without it the server makes one. |

| Variable (optional) | Default |
|---|---|
| `TENCENT_DOMAIN` | none: the IP, with a self-signed certificate |
| `FRS_ADMIN_EMAIL` | `admin@ayonix.local` |
| `FRS_COMPANY` | `Ayonix` |
| `TENCENT_SSH_USER` / `TENCENT_SSH_PORT` | `ubuntu` / `22` |

### What a deploy does

1. **Installs Docker** if it's missing, from Ubuntu's own packages.
2. **Generates every secret** in `/opt/ayonix-frs/.env` on the first deploy:
   the database password, the JWT secret, the API keys signed with it, and the
   engine's key. They never leave the server, and later deploys keep them.
3. **Installs the engine.** The Ayonix package is verified file by file
   against its `SHA256SUMS`; this happens only the first time, or with
   `--update-engine`. With `--engine arcface` the server downloads the two
   ArcFace models itself and checks each against a pinned SHA-256.
4. **Gets the images.** The console and engine images are built from this
   repository. The server pulls the Supabase images from `ghcr.io` itself; if
   it can't, the deploy sends them along.
5. **Starts the database and applies the migrations** in
   `supabase/migrations`. Each runs once, in its own transaction, and is
   recorded where the Supabase CLI records them.
6. **Starts the rest**, then creates the **administrator**: a confirmed
   account with its own organisation and platform-administrator rights (every
   organisation, no licence needed).
7. **Checks it works**, the way a browser would:
   - the console loads over HTTPS;
   - the database API refuses requests without a key;
   - the administrator signs in;
   - the recognition function gets an answer from the engine.

   It then checks the same from outside the server, and that no internal port
   answers. A deploy that fails a check says so, and the previous version's
   images stay on the server.

## 5. Sign in

The administrator signs in at https://frs.ayonix.com with `FRS_ADMIN_EMAIL`
and its password. If you didn't give `FRS_ADMIN_PASSWORD`, the server made
one. To see it:

```bash
sudo ayonix-frs login
```

To change the administrator's password, put a new one in the second line of
`/opt/ayonix-frs/admin-login` and run `sudo ayonix-frs admin --force`. Or
redeploy with `FRS_ADMIN_PASSWORD`.

**Sign-up** is open, as before: a company signs up and gets its own
organisation. A company name that is already registered is refused: people
join an existing company only when its administrator adds them (User
Management). Without a mail server, accounts are confirmed as soon as they
sign up, and password-reset emails can't be sent. To send confirmation and
reset emails, set your SMTP server in `/opt/ayonix-frs/.env`:

```
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASS=...
SMTP_ADMIN_EMAIL=noreply@ayonix.com
ENABLE_EMAIL_AUTOCONFIRM=false
```

To close sign-up, set `DISABLE_SIGNUP=true`; the administrator still adds
users. Then apply: `cd /opt/ayonix-frs && sudo docker compose up -d`.

Other optional settings go in the same file, the same way: `STRIPE_SECRET_KEY`
and `STRIPE_WEBHOOK_SECRET` (billing), `RESEND_API_KEY` (alert emails), the
`TWILIO_*` and `META_WHATSAPP_*` keys (alert messages), and `AYONIX_PROFILE`
/ `AYONIX_DEVICE` for the engine (see `docker/OFFLINE_DEPLOYMENT.md`).
Match thresholds are set in the console.

## Running it

```bash
sudo ayonix-frs status            # what's running, the version, the engine, users
sudo ayonix-frs logs [service]    # follow the logs: web, db, auth, functions, ayonix-server, ...
sudo ayonix-frs login             # the administrator's email and password
sudo ayonix-frs backup            # dump the database and photos to /opt/ayonix-frs/backups
sudo ayonix-frs restore <dir> --yes
sudo ayonix-frs rollback          # the previous deploy's images
sudo ayonix-frs use-engine arcface|ayonix   # switch the face recogniser
```

`rollback` goes back to the previous images only. The database keeps the
schema the newer migrations gave it, and migrations only add, so the previous
console still runs on it.

**Database admin.** Supabase Studio runs on the server's loopback. Open a
tunnel from your machine, then browse to http://localhost:3000:

```bash
ssh -L 3000:127.0.0.1:3000 ubuntu@<server IP>
```

Studio has no sign-in of its own. The tunnel is the lock, so never open port
3000 in the firewall.

## Recognition engine

Two recognisers can run behind the same console:

| | Ayonix FRS 1:N | ArcFace |
|---|---|---|
| Server | x86-64 only, for now | x86-64 and ARM |
| Comes from | the package you download (about 1.9 GB) | InsightFace's `buffalo_l` models (about 290 MB), fetched and verified by the deploy |
| Template | 1536 numbers | 512 numbers |
| Match score | calibrated confidence | cosine similarity |

Choose one when you deploy, or switch later:

```bash
# deploy with ArcFace (the server downloads the models and checks them)
sudo deploy/tencent/deploy.sh --local --domain frs.example.com --engine arcface

# switch a running server. It restarts the engine, checks the console can
# still extract a face template, and goes back by itself if it can't.
sudo ayonix-frs use-engine arcface
sudo ayonix-frs use-engine ayonix
```

A deploy without `--engine` keeps whatever the server runs, and a new server
runs Ayonix. `sudo ayonix-frs status` says which, and whether each one's files
are installed.

**ArcFace on an ARM server, until the Ayonix package is built for ARM.** Deploy
with `--engine arcface`. When you have the ARM build of the package, install it
and switch:

```bash
sudo ayonix-frs install-engine <the package>
sudo ayonix-frs use-engine ayonix
```

**People are enrolled per engine.** A template from one engine can't be
compared with one from the other, so after a switch the people enrolled under
the old engine are not matched until they are enrolled again. Nothing is
deleted (their photos stay, and their old templates are ignored), and
`use-engine` tells you how many people this affects. Enrol them again from
**Enrollment**, or switch back. Check the **Match Threshold** in Settings too:
with ArcFace it is a cosine similarity (0.48 by default).

**ArcFace models.** `install-arcface` fetches `buffalo_l.zip` from the
InsightFace project's GitHub release, takes `det_10g.onnx` and `w600k_r50.onnx`
(and the optional `2d106det.onnx`) out of it, and installs them only if each
matches the SHA-256 this repository pins. On a server that can't reach GitHub,
download the zip elsewhere and give it: `sudo ayonix-frs install-arcface --from
buffalo_l.zip`, or `AYONIX_ARCFACE_FILE=buffalo_l.zip deploy.sh ...` from your
machine. The models are loaded when the engine starts, so the first face a
camera shows is matched at once.

## Backups

The database and the photos are now yours to keep safe. Do both of these:

- **Snapshots.** Turn on automatic snapshots of the server's disk:
  Lighthouse → **Snapshots** (快照), or CVM → **scheduled snapshots**
  (定期快照). A snapshot restores the whole server in one step.
- **`sudo ayonix-frs backup`.** This writes one folder with the whole database
  (`pg_dump`, one consistent snapshot), the stored photos and the engine's
  data. Run it daily, for example from cron:

  ```bash
  echo '17 3 * * * root /usr/local/bin/ayonix-frs backup >/dev/null' | sudo tee /etc/cron.d/ayonix-frs-backup
  ```

  Copy the folders off the server (to COS, for example) and keep them private:
  they hold everyone's data and sign-ins. Delete old ones from
  `/opt/ayonix-frs/backups`.

**Restore** a backup folder onto a server running the same version:

```bash
sudo ayonix-frs restore /opt/ayonix-frs/backups/<folder> --yes
```

It replaces the data: users, people, photos, settings. It runs in one
transaction and checks every table's row count against the backup, so if
anything fails or differs nothing changes. It then sets the administrator's
password back to the current one. On a new server, deploy the version the
backup came from first (it's written in the folder's `version` file), then
restore.

**Moving to another server** (another machine, or another architecture, such
as from an ARM server on AWS to an Intel one) is `sudo ayonix-frs export` on
the old server and `sudo ayonix-frs import` on the new one. It carries the
keys, settings and administrator too, in one encrypted file. See
[MIGRATE.md](MIGRATE.md).

## Tenant isolation

Each company sees only its own people, photos and settings. The database
enforces it, with row-level security, storage policies, and guards on the
sign-up and profile tables; `supabase/migrations/20261213100000_tenant_isolation.sql`
explains what each one stops. To check it on a running server:

```bash
sudo ayonix-frs test-isolation
```

It signs up two throwaway companies through the public API, as a visitor
would, and tries to cross from one to the other: sign-up naming an existing
company, editing your own profile into a platform admin, reading, planting and
deleting each other's photos, face search. It also checks that the legitimate
paths still work (a company's own users, `create-user`, a platform admin).
Everything it creates is removed again. It takes about a minute: run it after
every deploy, and before opening a new server to the internet. (Sign-ups and
sign-ins are limited to 30 per 5 minutes from one address; if it says the
limit was reached, wait five minutes.)

A platform admin sees every company, and nothing in the console or the API can
make one: only the service role can, through `sudo ayonix-frs admin` and the
edge functions. To see who has it:

```bash
sudo docker exec ayonix-db psql -U postgres -c "select email, tenant_id from public.profiles where is_platform_admin"
```

## Cameras

Cameras connect through the edge apps:

1. In the console, open **Settings → Gateways** and generate a pairing code.
2. Enter the code in the Windows or Linux app.
3. The app finds the site's cameras and streams them to the server.

An app installed before this move must be paired again with a new code. Its
old pairing lived in the old database.

The browser's webcam in Verification needs nothing extra.

### What an AI box or NVR does with faces

Each camera on a device has a face processing mode (Cameras → Devices → Add
cameras, or the camera's settings):

- **Face detection**: the device follows each face and sends its best view;
  the server makes the template and matches it.
- **Face feature extraction**: the device makes the best view's template
  itself and sends only that; the server matches it.
- **Face recognition**: the device keeps a copy of the face database and
  matches there; the server records the results and raises the alerts. Off
  when the database has more than 1,000,000 faces (`EDGE_RECOGNITION_LIMIT`),
  or more than the device's memory can hold; the console says which.

The last two need a face engine on the device. An agent from 1.0.96 on has
one built in: ArcFace, the server's own models, run with onnxruntime (or
OpenCV where there is no onnxruntime for the device). It fetches the two
model files from this server the first time a camera needs them
(`/edge/models/arcface/`, each checked against its `.sha256`), never from
the internet. Their templates can only be matched against ArcFace
templates, so where the ArcFace models are installed (`sudo ayonix-frs
install-arcface`) the deploy also starts `ayonix-device-templates`, which
keeps an ArcFace template of every enrolment photo beside the main engine's,
made here from the stored photo. Without those files, devices do face
detection (or use an engine set on them with `ayonix-gateway engine --url`).

#### Updating a device's agent

When a connected device runs an older agent than this server has
(`/edge/version.json`, made with the agent package at each deploy), an
administrator sees an update icon beside it: in the Devices tree, on the
Gateways page and on the dashboard. Clicking it updates the device. The
device installs this server's agent again and keeps its pairing and cameras.
Its cameras pause for a minute or two while it restarts, and the icon turns
until the device reports the new version. If an update fails, the icon stays
and its tooltip says why; clicking it tries again.

A device updates itself from agent 1.0.97 on (Linux, systemd). The agent
cannot change its own files: it leaves a request in its folder. A root
helper set up by the installer (`ayonix-gateway-update.path`, which starts
`/opt/ayonix-gateway/update.sh`) runs the install again from this server. It
takes the server's address and certificate only from its own root-owned
`update.env`, never from the agent. How the last update went is in
`/var/lib/ayonix-gateway-update/status.json`; its full output is in
`journalctl -u ayonix-gateway-update`.

An older agent cannot update itself yet. Clicking its icon opens Modify →
Update the agent, which signs in to the device with its password and
installs 1.0.97 or later. From then on, the icon is enough. A Mac or Windows
device is updated by running the install command again.

Devices also report their processor, memory, GPU or AI accelerator, disk and
temperature, which the dashboard shows.

## Licences

Each company needs a licence: without a valid one the console stops (it
shows only the License page), and the server detects and recognises no faces
for it. The recognition API refuses, devices are given no cameras to run, and
their faces are not taken in. A licence says how many cameras the company may
have: the database refuses more, and devices run only that many. A free-test
company runs without one, as before.

Licences are signed with the vendor's private key, on the vendor's own
computer; the server has only the public key
(`supabase/functions/_shared/license.ts`, or `AYONIX_LICENSE_PUBLIC_KEY` in
the server's `.env`). To issue one, with Node.js 18 or later and nothing else:

```bash
# Once, if there is no ~/.ayonix-license-keys.json yet (never replaces one):
node scripts/generate-license.mjs --keygen

# A licence: run it, and it asks for the company name, the machine code, the
# number of cameras and the number of days; on a Mac the key also goes to the
# clipboard.
node scripts/generate-license.mjs

# Or all on one line (for a script):
node scripts/generate-license.mjs --customer "Acme" --cameras 16 --days 365 \
  --machine FRS2-... | pbcopy
```

- `--machine` binds the licence to one machine: copy **This machine's code**
  (`FRS2-…`) from that server's License page. The engine reads the machine's
  hardware (hashes only) and checks the licence there, against a clock that
  setting the date back does not move (`inference-server/app/licence.py`).
  A server from the customer install package (`packaging/`) takes only such a
  licence. On Windows the PC's identity comes from Windows itself, at startup
  (`deploy/windows/machine-id.ps1`, run by keep-running.ps1's task).
- `--server` is the earlier binding, to one installation's **Server ID**;
  without either, the licence works on any server that is not a customer
  package. `--clock-reset FRSC-…` makes a clock reset. The full run manual is
  `docs/LICENSE-GENERATOR.md`.
- `--expires 2027-12-31` instead of `--days`; `--edition Local|Trial`;
  `--out key.txt`; `--verify <key>` shows what a key says.
- The key is printed on its own line (so `| pbcopy` copies just the key). An
  administrator pastes it under **License → Activate License**; the server
  checks it before it takes it, and says why if it does not.
- `~/.ayonix-license-keys.json` is the private key: whoever has it can issue
  licences. It is readable by its owner only, and nothing prints it. Back it
  up somewhere safe; a new one would not match the servers' public key.

## Updating Supabase

The Supabase services are pinned to the versions upstream's self-hosting setup
used on the date in `supabase/NOTICE.md`. To move to newer ones, compare the
files listed there with upstream's `docker/` directory at a newer commit. Then
update the image tags in `compose.yml` together, and deploy.

## License

The engine's recognition weights (`cvlface_vit_kprpe_fastrpe.onnx`,
`topofr_r100.onnx`, `lvface_b_glint360k.onnx`, `det_10g.onnx`,
`dfa_resnet50_160.onnx`) are licensed for **research / non-commercial use
only**. Putting them on a public server doesn't change that. A commercial
deployment needs those weights commercially licensed or replaced; see the
package's `LICENSE_NOTICE.md`. The package is never stored in this
repository: the deploy downloads it from your link.

**ArcFace has the same restriction.** InsightFace's models (`det_10g.onnx`,
`w600k_r50.onnx`, `2d106det.onnx`) are released for non-commercial research
use only. Running ArcFace on a public server for a business doesn't change
that: it is a stopgap for testing and for a server the Ayonix package can't
run on yet, not a licence. The models are never stored in this repository: the
server downloads them.

The vendored Supabase files under `supabase/` are Apache 2.0 (`supabase/LICENSE`).
