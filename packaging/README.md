# The customer install package

What a customer installs on their own PC, Ubuntu or Windows: the whole server
in prebuilt images, without the source code, and a licence check bound to
that PC. Built here; nothing in it is built on the customer's PC.

| In the package | |
|---|---|
| `install.sh` | The installer for Ubuntu 22.04 / 24.04 (x86-64). |
| `INSTALL-WINDOWS.cmd`, `windows/` | The installer for Windows 10 22H2 / 11: WSL 2 with an Ubuntu distro of its own, then `install.sh` inside it; the startup task, the PC's identity for the licence, and the console's port (`deploy/windows`). `Uninstall-AyonixFRS.ps1` removes it (with a backup first, if asked). |
| `server.tar.gz` | What goes to `/opt/ayonix-frs`: `compose.yml`, `bin/server.sh` (the `ayonix-frs` command), the database migrations, and the functions, relay and installer as **one minified JavaScript file each** (no TypeScript). |
| `images.tar` | Every image the server runs, saved: ours (`ayonix-frs/web`, the console, minified; `ayonix-frs/server`, the engine with its Python **compiled**: the licence check to machine code, the rest to bytecode, no `.py`) and the Supabase services'. Their layers are zstd-compressed (`repack-images.py`), so the tar itself is not: about 1.7 GB, against 2.3 GB as Docker saves them. No registry is needed to install. (Older packages had `images.tar.gz`; the installers take both.) |
| `engine/ayonix_frs_1n.tar.gz` | The Ayonix FRS 1:N engine for Linux x86-64 (with `--engine`). |
| `docs/` | The user manual: HTML, Markdown and PDF (`docs/customer/USER-MANUAL.md`). |
| `SHA256SUMS`, `VERSION` | The installer checks the files against SHA256SUMS before it changes anything. |

A package is a **strict** build: the server takes only a licence made for its
machine (a version 2 key, `--machine`), gives no free test, and its licence
key cannot be replaced (`_shared/edition.ts` and `app/edition.py` are
written by the build). See `docs/LICENSE-GENERATOR.md`.

## Building one

On an x86-64 Linux machine with Docker and internet access (the AyonixFRS WSL
distro of a build PC will do), from a clean checkout of this repository, as
root:

```
packaging/build-package.sh --version 1.2.0 \
    --engine /opt/ayonix-frs/models/ayonix_frs_1n \
    --manual-pdf /path/to/User-Manual.pdf \
    --out /root/packages
```

It builds the images, bundles the functions with `deno bundle` (in Docker),
saves the images, recompresses their layers, and writes `ayonix-frs-1.2.0/`,
`ayonix-frs-1.2.0-x64.tar.gz`, (with `zip` installed) `ayonix-frs-1.2.0-x64.zip`,
and the Windows setup program `AyonixFRS-Setup-1.2.0.exe`. About 45 minutes
and 10 GB of disk the first time; most of it is zstd (`--zstd-level 9` is
quicker, the package a little larger).

## The Windows setup program

`AyonixFRS-Setup-<version>.exe` (`packaging/windows/setup.nsi`, built with
NSIS in an Ubuntu container) holds the whole package. As an administrator it
makes its folder (`C:\AyonixFRS`) open to SYSTEM, Administrators and the
installing account only, before it puts anything there; copies the package
in; runs `windows\Install-AyonixFRS.ps1` from it, with the settings from its
page (the PC's address, the console's port, the administrator's email, the
company); and adds Ayonix FRS to Windows' installed apps with an uninstaller
(`Uninstall-AyonixFRS.ps1`, which offers a backup first), and to the Start
menu: the console, the administrator's sign-in (`Show-SignIn.ps1`) and the
manual. Run again, or a newer version's, it updates the server and keeps its
data. `/S` installs unattended (the user manual, 2.2, has the options).

NSIS holds at most 2 GiB: that is why the images' layers are recompressed. A
package bigger than that (an engine package of several hundred MB with it,
say) gets no setup program, and the build says so; the `.zip` with
`INSTALL-WINDOWS.cmd` installs the same.

**It is not code-signed**: Windows SmartScreen warns before it runs
("Windows protected your PC": More info, Run anyway). Signing it needs a
code-signing certificate (since 2023 on a hardware token or a cloud signing
service), applied to the built `.exe` with `signtool` or `osslsigncode`.

It stops if the engine image still has a `.py` file of ours, if the compiled
engine does not start, or if TypeScript source is left among the functions.

The PDF manual is rendered from `docs/User-Manual.html` (`packaging/manual.py`
writes it) with any browser's Print to PDF, or headless Chromium.

`--arcface DIR` adds InsightFace's ArcFace models. **They are licensed for
non-commercial research use only**: ship them only where that holds.

## What protects it

| Threat | Answer |
|---|---|
| Copying the package to more PCs | The licence is bound to the PC's hardware (UUID, board and system serials, TPM, disks, network cards, OS installation, CPU), weighted, 60% must match. Another PC, a copied disk or a cloned VM elsewhere is refused. |
| Setting the date back (in Windows, Linux or the BIOS) | The engine keeps the latest time the server has run at, following real time while the PC runs (the kernel's clock since boot, which setting the date does not move). Expiry is judged against it; a clock more than 36 h behind pauses recognition until it is right. The database keeps a copy, the licence's issue date and the build date are floors, and the latest records in the database restore it if both copies are removed. |
| A clock set ahead by mistake | Does not move the mark while the PC runs; after a boot the clock is trusted only after ten minutes (time to synchronise). If it still happens: a one-time, machine-bound clock reset from the vendor. |
| Forging or editing a key | Ed25519 signatures; the private key never leaves the vendor's Mac. |
| Replacing the public key, or the free test | Ignored in a strict build. |
| Editing the database (licence rows, trial flag, the camera trigger) | The functions check the key itself, not columns; the engine refuses to work without a licence for its machine, whatever the database says. |
| Patching the functions | They are bundled and minified, and the engine checks the licence again by itself: patching both is needed. |
| Patching the engine | The licence check is compiled machine code (Cython), the rest bytecode; no source. |
| Copying or reading the model weights | The engine's model files are packed into one encrypted, signed container (`models.AyonixMLW`); the plain `.onnx` files are not shipped, and the weights are decrypted only in memory. See below. |

No offline scheme stops someone with full control of the PC, a debugger and
the time to reverse-engineer compiled code, or a hypervisor that imitates
another PC's hardware exactly. Online activation (counting activations on a
vendor server) would close the last of these; the package is built to run
without the internet.

### Encrypted model files (`models.AyonixMLW`)

The engine's model weights (the ArcFace detector and recogniser; the box's
YuNet detector is separate and public) are packed into one authenticated,
encrypted container instead of being shipped as plain `.onnx`:

- Each model is encrypted (AES-256-GCM on x86, ChaCha20-Poly1305 on ARM
  boxes) with one random content key; the file carries no ONNX bytes.
- The manifest is signed with the vendor's Ed25519 licence key and checked
  with the public key already embedded for licences: the file cannot be
  tampered with, and no one can pack their own models under the name.
- The content key is wrapped by a key from the vendor **model root** —
  shared (one file opens on every licensed install) or, with
  `--machine <code>`, bound to one machine's licence fingerprint so a copied
  file will not open elsewhere.
- The engine (`face_engine.py`, and the box's `arcface.py` / `vision.py`)
  loads the networks from the container straight into memory; the plaintext
  never touches the disk (`service/edge/modelbox.py`).

Set up once, then build as usual:

```
# make the 32-byte model root (stored beside the signing key, backed up with it):
python3 packaging/pack-models.py --keygen-root

# build-package.sh then encrypts the --arcface models automatically and injects
# the root into the engine image, compiled to machine code with the licence:
packaging/build-package.sh --engine … --arcface /path/to/buffalo_l
```

To pack a container by hand (for example to lock one to a machine):

```
python3 packaging/pack-models.py --in /path/to/models --machine FRM-LINUX-… \
  --model-version arcface-v1.0 --out models.AyonixMLW
```

What this does **not** do: make the weights impossible to recover on a PC
someone fully controls. To run, the network is decrypted into memory, and
memory can be dumped. The container stops the weights being read off disk,
copied to another machine (machine mode), tampered with, or loaded as-is by
another program; it raises the bar a long way; it is not a mathematical
guarantee, and no on-device scheme is. The vendor root and the signing key
never ship: the root is injected into the compiled engine at build time, and
the signing key stays on the vendor's Mac.

The AI boxes' agent is installed on the boxes from the server
(`deploy/edge`); it is Python there, as a box's own Python needs.
