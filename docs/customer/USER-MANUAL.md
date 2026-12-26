# Ayonix FRS — User Manual

Ayonix FRS is a face recognition system that runs on your own PC. It
recognises the people you enrol as they pass your cameras, keeps a history of
every face it sees, and raises alerts. Everything stays on your PC: the
console, the database, the photos and the recognition engine. Nothing depends
on a service on the internet.

This manual covers installing it on Ubuntu or Windows, activating the
licence, using the console, and looking after the server.

## 1. What you need

| | |
|---|---|
| PC | x86-64 (Intel or AMD) with AVX2. 4 CPU cores and 8 GB of memory at least; 8 cores and 16 GB for many cameras. |
| Disk | 40 GB free to install, and room for the photos and history it keeps (a few GB a year for a typical site). |
| System | **Ubuntu 22.04 or 24.04**, or **Windows 10 (22H2) or Windows 11** with virtualisation on in the firmware (BIOS/UEFI). |
| Network | A fixed address on your LAN (a DHCP reservation, or a static address). Cameras, AI boxes and the browsers that open the console reach the PC there. |
| Internet | Not needed to run. On Ubuntu, installing Docker needs it once if Docker is not installed yet; on Windows, installing WSL and Ubuntu needs it once. |

Give the PC a fixed address before you install: the console's address and its
certificate are made for that address.

## 2. Installing

The package is a folder named `ayonix-frs-<version>`. Copy the whole folder to
the PC (or extract the `.zip` / `.tar.gz` you received).

### 2.1 On Ubuntu

1. Open a terminal in the package's folder.
2. Run the installer as root:

   ```
   sudo ./install.sh
   ```

3. It checks the PC, shows the console's address, and asks before it changes
   anything. It then installs Docker (if needed), loads the server, starts it,
   and prints where to sign in.

Options, when you need them:

| Option | What it does |
|---|---|
| `--site 192.168.1.20` | The address the console is served on (default: the PC's own address). |
| `--https-port 9443 --http-port 9080` | Other ports than 443 and 80, when something else uses them. |
| `--domain frs.example.com` | A domain with a trusted certificate (Let's Encrypt): its DNS must point to the PC, and ports 80 and 443 be open from the internet. |
| `--admin-email you@example.com` | The administrator's email (default `admin@ayonix.local`). |
| `--company "Example Ltd"` | Your company's name in the console. |

If the firewall (ufw) is on, allow the console's port:
`sudo ufw allow 443/tcp` (or the port you chose).

### 2.2 On Windows

**The setup program** (the simplest way):

1. Run **AyonixFRS-Setup-<version>.exe** on the PC and allow it to make
   changes (it needs an administrator).
2. Choose the folder (`C:\AyonixFRS` is the default) and check the server's
   settings: this PC's address on the network (filled in for you), the
   console's port (empty: 443, or 9443 if 443 is in use), the administrator's
   email and the company's name.
3. If Windows has no WSL yet, setup adds it and asks you to **restart
   Windows**. After the restart, run the setup program again: it carries on.
4. A window shows the installation's progress (10 to 20 minutes). Setup makes
   an Ubuntu system of its own for the server (WSL, in `C:\AyonixFRS\distro`),
   installs the server in it, sets it to start with Windows (whether anyone
   signs in or not), and opens the console's port to your network in Windows
   Firewall. Nothing else of the server is opened.
5. At the end it shows the console's address. The Start menu has
   **Ayonix FRS**: the console, **Administrator sign-in** (the email and the
   password to sign in with the first time), the user manual and the
   uninstaller. The desktop has a link to the console.

If something goes wrong, setup says what, and keeps the details in
`C:\AyonixFRS\install.log`. Run it again once the cause is fixed: it carries
on, and keeps whatever the server has already.

For an unattended install (a script or a deployment tool), in a command
prompt as an administrator:

```
AyonixFRS-Setup-<version>.exe /S /ADDRESS=192.168.1.20 /HTTPSPORT=443 /EMAIL=admin@example.com /D=C:\AyonixFRS
```

Each option can be left out (`/D` comes last). The exit code is 0 when it is
installed, 3010 when Windows must restart first (then run it again), and 1 or
2 when it failed (see `install.log`).

**Without the setup program**, from the package folder:

1. Copy the package folder to the PC, for example to `C:\AyonixFRS-Setup`.
2. Right-click **INSTALL-WINDOWS.cmd** and choose **Run as administrator**.
3. If Windows has no WSL yet, the installer adds it and asks you to **restart
   Windows**. After the restart, run INSTALL-WINDOWS.cmd again.
4. It installs the server as the setup program does, with the distro in
   `C:\AyonixFRS`.

The console uses port 443 when it is free, otherwise 9443 (Windows often has
IIS on 443). The installer shows the address.

Keep `C:\AyonixFRS` where it is: it holds the server's disk. Only
administrators can open it.

### 2.3 Updating

Run the installer of the new version the same way (on Windows, the new
version's setup program). It keeps your data, your settings, the
administrator's password and the licence. Take a backup first (section 7).

## 3. Signing in

1. Open the console's address in a browser (Chrome, Edge or Firefox), for
   example `https://192.168.1.20`.
2. The browser warns about the certificate once: the server made its own
   certificate. Choose **Advanced** and **Continue**. (With `--domain` there is
   no warning.)
3. Sign in as the administrator. The email is the one the installer printed;
   the password is on the server:
   - Ubuntu: `sudo ayonix-frs login`
   - Windows (PowerShell as an administrator): `wsl -d AyonixFRS -u root -- ayonix-frs login`
4. Change the password: click your name at the top right, then
   **Change password**.

Add other people in **User Management**: administrators manage everything,
operators manage cameras and enrolment, viewers only watch.

## 4. The licence

Ayonix FRS works only with a licence for **this PC**. Until one is activated,
the console opens on the License page and no face is detected or recognised.

### 4.1 Activating it

1. Open **Settings → System preferences → License** (the console takes you
   there while there is no licence).
2. Under **This machine's code**, click the copy button. The code starts with
   `FRS2-`. It holds only hashes of the PC's hardware identifiers, nothing that
   names them.
3. Send the code to Ayonix with your order (the number of cameras, the
   period).
4. You receive a licence key: one long line that starts with `eyJ`. Paste it
   in **Activate License** and click **Activate**.

The License page then shows who it is licensed to, the edition, how many
cameras it allows and how many are in use, the days left, and that it is bound
to this machine.

### 4.2 What the licence is bound to

The licence is bound to this PC's hardware: its firmware's system ID, the
board's and the PC's serial numbers, the TPM, the disks, the network cards,
the operating system's installation and the CPU model.

- Replacing a disk or a network card, or reinstalling the operating system,
  keeps the licence: most of the PC is still the same.
- Another PC, a copy of the disk, or a copy of the virtual machine on other
  hardware is not licensed. A licence key does not work on any other PC.
- Moving to a new PC, or replacing the main board: send the new PC's machine
  code to Ayonix for a new key (section 7.3 moves your data).

If the License page says that too little of the PC's hardware can be read (a
virtual machine without serial numbers, for instance), tell Ayonix.

### 4.3 The date and time

Keep the PC's date and time right (Windows sets them itself; on Ubuntu,
`timedatectl` shows whether the clock is synchronised).

The licence remembers the latest time the server has run at. If the clock is
set back more than a day and a half behind it, recognition pauses and the
License page says so: put the date and time right, and it carries on by
itself. Setting the clock back never extends a licence.

If the clock was once set far **ahead** by mistake and is right again now, the
License page shows a **clock code** (it starts with `FRSC-`), also when the
licence reads as expired only because of that later date. Send it to Ayonix:
you receive a clock reset, which you paste in the licence box like a key. It
can be used once, on this PC, within a week.

### 4.4 Renewing

Before the licence runs out, ask Ayonix for a new key for the same machine
code, and paste it under **Replace with another key**. The days left are on
the License page and in Settings.

## 5. Using the console

### 5.1 Dashboard

What is happening now: the cameras online, recognitions today, the latest
faces (tick **Matched only** to see only recognised people), and the health of
the AI boxes. The numbers follow new events as they come in.

**Matches Today** shows the matches of the last 24 hours, hour by hour (the
current hour last). Point at an hour to see how many there were and the latest
of them, with their faces, names and times.

### 5.2 Cameras

- **Add Camera**: an IP camera by its RTSP address, or found on the network
  with **Auto-Scan** (ONVIF). The check before adding shows a snapshot, the
  stream's speed and frame rate; choose the stream (resolution, codec).
- **Add NVR**: a Hikvision or Dahua recorder over ONVIF, by its address and
  login; choose which channels to add.
- **Group by**: by camera, or by gateway (the AI box or server that runs it).
- Click a camera to watch it live, with the faces it sees beside the video and
  who each was. **Live View** shows several cameras at once (**Back to cameras**,
  or Esc, returns).
- **Enroll from a face**: click a face beside the video to enrol it, into
  someone enrolled already (search by name), or as a new person (name,
  surname, category). The photo is kept with the person's enrolment photos,
  and the person is recognised from it from then on.

The licence sets how many cameras can be added.

### 5.3 Enrollment

The people the system recognises. Add a person with one or more photos (from
files, the webcam, or a video); each photo with a face becomes a face template.
Several good photos (front, slightly left and right, with and without glasses)
make recognition surer. Before a new person is added the system checks whether
they are enrolled already, by face and by name, and offers to add the photos
to that person instead. Categories (Employee, VIP, Visitor, Blacklist) drive
the alerts.

Removing a photo removes the face template made from it.

**Guided capture (webcam).** In the webcam method, **Guided capture** takes
three photos as the person turns: looking straight at the camera, then with
the head turned a little to their left and to their right. Each is taken once
the head has held that pose for a moment, and is labelled Front, Left or
Right. A face seen from the side is then compared with a photo turned the same
way, so people are recognised more often when they do not face the camera.

**Masked faces.** For each photo the recognition engine also makes a masked
and a visor-cut version (a face with a cap, visor or window edge across the
eyes). A face that looks masked or covered is compared with those versions
too, at a stricter threshold, so a person in a mask is recognised more often
without more strangers matching. New photos get them when they are enrolled;
for photos enrolled before, use **Settings → Face recognition → Masked faces**.

### 5.4 Verification

Recognition as it happens, and a check of a recorded video. Choose at the top
of the page:

- **Live cameras**: open cameras (and this computer's webcam) from the list on
  the left; the faces they see, and who each was, appear on the right. The
  cameras keep running while you use the other pages. On the webcam each face
  is followed as it moves and turns, with the face's 3D landmarks drawn when
  the face-mesh model finds them, and keeps its name while the person turns
  away for a moment.
- **Video file**: drop a video on the page, or click to choose one (mp4, mov or
  webm), and play it. Every face in the picture is found, also small faces far
  from the camera, and matched against everyone enrolled; each face gets a box
  on the video with who it is and how sure, or **No match**. Pause anywhere (or
  use **Capture Frame**) to look at that frame more closely. Each person is
  listed once, with how often they were seen; click a result to see that
  moment in the video. The video stays on this computer: only the faces are
  sent to the server, and nothing is added to Event History. It pauses while
  you are on another page or the live cameras.

A name is only ever shown on a box that is on that person's face. The picture
sent for a box has some room around the face, and the server reads the face it
finds in that picture; when that face is beside the box rather than in it (the
box is on shelves, a sign or a pattern next to someone), the box gets no name,
and a live face that had one loses it at once.

### 5.5 Event History

Every face the cameras saw, newest first: who it was (or Unknown), how sure,
which camera, when. Click an event for the large face view.

- **Search by photo**: the events a face appears in.
- **Rescan**: match past events again against the people enrolled now (after
  you enrol someone, find when they were seen before). Each event keeps its
  own result; what the rescan finds is shown beside it.

### 5.6 Alerts

Recognitions of people in an alerting category, cameras and devices going
offline, the engine's health. Acknowledge and resolve them; the history stays.

### 5.7 Gateways and AI boxes

**Gateway** lists the devices that run cameras: AI boxes, NVRs with the agent,
and gateways on other PCs. **Add device** installs the agent on an AI box by
its address and login, or gives a command to run on it. Each device shows its
health and its cameras, and offers an update when a newer agent is available.

### 5.8 Settings

The company, recognition thresholds, notifications, the appearance (light and
dark), and the licence under **System preferences**. **Face recognition**
also holds learning from camera matches and **Masked faces**: how many
enrolment photos have their masked and visor-cut versions, and **Prepare now**
for the rest (it needs a recognition engine that makes them; the page says so
when the server's does not).

## 6. Looking after the server

On Ubuntu, run these as root; on Windows, in PowerShell as an administrator,
put `wsl -d AyonixFRS -u root --` in front of each.

| Command | What it does |
|---|---|
| `ayonix-frs status` | What is running, the engine, the database. |
| `ayonix-frs logs` | The services' logs (`ayonix-frs logs functions`, `… ayonix-server`). |
| `ayonix-frs login` | The administrator's email and password. |
| `ayonix-frs admin --force` | Sets the administrator's password back to the one `login` shows. |
| `ayonix-frs backup` | A backup of the database and the photos, in `/opt/ayonix-frs/backups`. |
| `ayonix-frs restore <folder> --yes` | Puts a backup back (same version). |
| `ayonix-frs rollback` | Goes back to the version installed before the last update. |

The server starts by itself after a restart of the PC.

## 7. Backups and moving to another PC

### 7.1 Backups

Run `ayonix-frs backup` regularly (daily for a busy site), and copy
`/opt/ayonix-frs/backups` to another disk. On Windows the folder is inside the
server's own system: `\\wsl.localhost\AyonixFRS\opt\ayonix-frs\backups` in
File Explorer, as an administrator.

### 7.2 Restoring

`ayonix-frs restore /opt/ayonix-frs/backups/<folder> --yes`, on a server of the
same version.

### 7.3 Moving to a new PC

1. On the old PC: `ayonix-frs export --to /root/frs-export.bin` (it asks for a
   passphrase that protects the file).
2. Install the same version on the new PC, and copy the file there.
3. On the new PC: `ayonix-frs import /root/frs-export.bin --yes`.
4. Send the new PC's machine code to Ayonix for its licence, and activate it.

## 8. When something is wrong

| What you see | What to do |
|---|---|
| The console does not open | Check the address and port. On the PC itself, `ayonix-frs status`. On Windows, the scheduled task "Ayonix FRS (WSL)" must be running (Task Scheduler). |
| "This licence is for another machine" | The key was made for another PC's code, or most of this PC's hardware changed: send this PC's machine code to Ayonix. |
| "The clock is set to …, earlier than this server has already run" | Set the correct date and time. If the clock is right, send the clock code to Ayonix (section 4.3). |
| "This licence expired on …" with a clock code below it | The server saw a later date than its clock shows now. If the clock was set ahead by mistake, send the clock code to Ayonix (section 4.3); otherwise renew the licence. |
| "Windows has not said which PC this is" (on the License page) | Restart the PC, or run INSTALL-WINDOWS.cmd again: the startup task tells the server which PC it runs on. |
| No faces are recognised | The License page must say Active. In Event History, check that the camera's faces arrive. Enrol more photos of the person. |
| A camera is offline | Check its address, login and stream in Cameras; that the PC (or the AI box) reaches it on the network. |
| The engine is "starting" | It takes up to two minutes after a start or an update. |

## 9. Uninstalling

- Ubuntu: `cd /opt/ayonix-frs && sudo docker compose -p ayonix-frs down -v`
  removes the server **and all its data**; then `sudo rm -rf /opt/ayonix-frs`.
- Windows, installed with the setup program: **Settings > Apps > Installed
  apps > Ayonix FRS > Uninstall** (or the Start menu's **Uninstall Ayonix
  FRS**). It offers to save a backup of the data first, in
  `C:\AyonixFRS-backups` (only administrators can open it), then removes the
  server **and all its data**, its startup task, the console's port and
  firewall rule, and the folder `C:\AyonixFRS`.
- Windows, installed with INSTALL-WINDOWS.cmd: in PowerShell as an
  administrator, in the package's `windows` folder:
  `.\Uninstall-AyonixFRS.ps1 -Backup C:\AyonixFRS-backups` does the same.
  Then delete the folder `C:\AyonixFRS`.

Take a backup or an export first if you may need the data again.

## 10. Licence terms

Ayonix FRS is licensed per PC, for the cameras and the period in your
licence. The package is for installing on licensed PCs only. The face models
it uses are licensed by their authors under their own terms.
