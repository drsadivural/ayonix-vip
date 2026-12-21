# Ayonix FRS on a Windows PC

The server is a set of Linux containers. On Windows it runs in WSL 2: in an
Ubuntu distro of its own, `AyonixFRS`, with Docker inside it. It's deployed
with `deploy/tencent/deploy.sh --local`, as on any Ubuntu server. Windows
does two things around it:

- It keeps the distro running from startup. WSL otherwise stops a distro a
  few seconds after the last Windows program using it exits, and the server
  stops with it.
- It forwards one port on the PC's network address to the console. WSL gives
  the distro's ports to the PC's own `localhost` only.

You need Windows 11 (or Windows 10 22H2) with WSL 2 (`wsl --version`),
virtualisation on in the firmware, an administrator account, and about 40 GB
free on `C:`.

## 1. The distro

In PowerShell, as an administrator:

```powershell
wsl --install Ubuntu-24.04 --name AyonixFRS --location C:\AyonixFRS --no-launch --web-download
```

The distro belongs to the Windows account that installs it. Use that same
account for the steps below.

## 2. Keep it running

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\keep-running.ps1
```

This adds a scheduled task, "Ayonix FRS (WSL)". It starts the distro at boot,
whether anyone is signed in or not, and starts it again within a minute
whenever it stops (`wsl --shutdown`, a WSL update). It stores no password. Do
this before the deploy: a deploy takes several minutes, and WSL would stop
the distro under it.

Each time the task starts the distro it first tells the server which PC
this is, for its licence: `machine-id.ps1` (copied to `C:\AyonixFRS\bin`,
which only SYSTEM and Administrators can change) reads the firmware's system
UUID, the board's and the PC's serial numbers, the TPM's endorsement key, the
disks, the network cards, Windows' installation ID and the CPU, and writes them
into the distro (`/var/lib/ayonix/host/machine.json`), where the engine keeps
only their hashes. Inside WSL the server sees only the virtual machine WSL
makes anew at each start. `machine-id.ps1 -Print` says which of them it found.

It also makes the distro's folder (found from the distro's registration, so
`C:\AyonixFRS` here) private to SYSTEM, Administrators and the account that
owns the distro. That folder holds the distro's disk, `ext4.vhdx`, which is
the whole server: the database with the face templates and the sign-in
password hashes, and the keys. A folder made directly under `C:\` takes the
drive's permissions, which let every account on the PC read that disk, and
replace it while the distro is stopped. The engine's folder,
`C:\AyonixFRS\engine`, keeps the permissions `engine.ps1` gives it. Running
the script again changes nothing once the folder is private.

## 3. Deploy, inside the distro

```powershell
wsl -d AyonixFRS -u root
```

```bash
apt-get update && apt-get install -y docker.io docker-compose-v2 docker-buildx rsync
# the repository at /root/Ayonix-FRSHUB (git clone, or copied from /mnt/c/...)
cd /root/Ayonix-FRSHUB
TENCENT_HOST=192.168.3.10 deploy/tencent/deploy.sh --local --engine arcface \
    --https-port 9443 --http-port 9080 --studio-port 3330
```

`TENCENT_HOST` is the PC's address on the network. Use ports that are free
on Windows (`Get-NetTCPConnection -State Listen`). Windows often has IIS on
80 and 443, and every port the distro publishes also appears on the PC's
`localhost`. Without a version tag (`--tag`), deploy.sh names the images
after the git commit, so a copy that isn't a git checkout needs `--tag`.

## 4. Open the console to the network

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.3.10 -Port 9443
```

The console is then `https://192.168.3.10:9443` from the network. Its
certificate is self-signed, so the browser warns once. Nothing else in the
distro is opened: not the database, the engine or Studio.

The forward is Windows' own (`netsh interface portproxy`, run by the IP Helper
service). Windows opens it only if the address is on the PC when IP Helper
starts or when the rule is added. After a restart, an address that comes up a
few seconds later, such as a Tailscale address, gets no listener and nothing
tries again: the forward and the firewall rule are still there, but the
console can't be reached from the network. So `open-port.ps1` also adds a
scheduled task, "Ayonix FRS console forward (ADDRESS, TCP PORT)". It runs
`watch-port.ps1` as SYSTEM at startup and every minute. When the address is up
and nothing listens on it, the task takes the forward out and adds it back,
and records this in the Application event log (source "Ayonix FRS console
forward"). It leaves alone a forward that someone removed, and it never
restarts IP Helper. Tailscale's service depends on IP Helper, so restarting
it restarts Tailscale too, which drops Tailscale's connections and starts the
same race again.

`watch-port.ps1` is copied to `C:\AyonixFRS\forward` (`-Root`). Only SYSTEM
and Administrators can change that folder, because SYSTEM runs what is in it.
To see what it would do, without changing anything:

```powershell
powershell -ExecutionPolicy Bypass -File C:\AyonixFRS\forward\watch-port.ps1 -Address 192.168.3.10 -Port 9443 -WhatIf
```

Running `open-port.ps1` again is safe, and immediately restores a forward that
stopped listening. `deploy\windows\test-port-forward.ps1` tests both scripts
against stand-ins for the Windows commands they use, without changing the PC.

### A LAN address and a Tailscale address

AI boxes and NVRs download their agent from the server's address
(`TENCENT_HOST`) and report to it, so it must be an address they can reach.
For a PC that devices reach on its LAN while you reach it over Tailscale,
deploy with the LAN address and give the Tailscale one with `--also`. Then
open a forward for each:

```bash
TENCENT_HOST=192.168.1.18 deploy/tencent/deploy.sh --local --also 100.112.54.44
```

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.1.18 -Port 9443
powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 100.112.54.44 -Port 9443
```

The console answers on both addresses. Its certificate is for the LAN
address, so over Tailscale the browser also warns that the name differs.
Give the PC a fixed LAN address (a DHCP reservation on the router), because
its devices keep that address. Adding a device checks, from the device, that
it can reach the server before installing anything.

## Running it

Every command runs inside the distro:

```powershell
wsl -d AyonixFRS -u root -- ayonix-frs status
wsl -d AyonixFRS -u root -- ayonix-frs login      # the administrator's email and password
wsl -d AyonixFRS -u root -- ayonix-frs logs web
```

The rest of `deploy/tencent/README.md` applies as written: backups, moving
data between servers with export and import (`MIGRATE.md`), switching the
engine, and checking tenant isolation. To update, put the new code in
`/root/Ayonix-FRSHUB` and run the same deploy command. The ports are kept,
so they can be left off.

Supabase Studio is at `http://localhost:3330` on the PC itself. It shows the
whole database without a sign-in, to anyone signed in to that PC, so keep
the PC's accounts to people who may see everything.

## Removing it

`open-port.ps1 -Remove` takes away the forward, its firewall rule and its task.
It also removes `watch-port.ps1` once no other forward uses it.

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.3.10 -Port 9443 -Remove
powershell -ExecutionPolicy Bypass -File deploy\windows\keep-running.ps1 -Remove
wsl --unregister AyonixFRS      # deletes the distro and everything in it, data included
```
