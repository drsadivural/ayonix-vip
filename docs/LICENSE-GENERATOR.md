# The licence generator (on the Mac)

`scripts/generate-license.mjs` issues Ayonix FRS licence keys. It runs on the
vendor's own computer, the Mac, with Node.js and nothing else: one file, no
packages to install. It signs each key with Ayonix's **private signing key**,
which never leaves the Mac. The servers hold only the public half, and check
every key with it.

| | |
|---|---|
| The generator | `scripts/generate-license.mjs` in this repository (a copy of the one file works anywhere) |
| The signing key | `~/.ayonix-license-keys.json` on the Mac: **private, never committed, never sent** |
| Its public half | built into the server: `LICENSE_PUBLIC_KEY` in `supabase/functions/_shared/license.ts` and `inference-server/app/licence.py` (the two must match) |
| Node.js | 18 or later: `node --version` (install with `brew install node`, or from nodejs.org) |

## 1. Issuing a licence

A licence is made for one machine. The customer installs the package, opens
**Settings → System preferences → License**, copies **This machine's code**
(`FRS2-…`) and sends it to you with the order.

In Terminal, in the repository's folder:

```
node scripts/generate-license.mjs --customer "Example Ltd" --machine FRS2-AgEIASUv... --cameras 16 --days 365
```

Or run it with no options and answer its questions (company, machine code,
cameras, days); it asks again until each answer is right:

```
node scripts/generate-license.mjs
```

It prints what it made (company, cameras, which machine, expiry, the licence
ID) and the key, one line starting `eyJ`, and puts the key on the clipboard.
Send the key to the customer, who pastes it on the same License page and
clicks **Activate**.

Keep a record of each licence: the customer, the machine code, the licence ID
it printed, the cameras and the expiry.

### Options

| Option | What it does |
|---|---|
| `--machine FRS2-…` | The machine the licence is for: the code from its License page. |
| `--cameras N` | How many cameras the company may have. |
| `--days N` / `--expires YYYY-MM-DD` | How long it lasts: N days from now, or until the end of that day (UTC). |
| `--customer NAME` | The company's name, shown on its License page. |
| `--edition NAME` | `Enterprise` (default), `Local` or `Trial`. |
| `--need SHARE` | How much of the machine must still match, 0.3 to 1 (default 0.6). Higher is stricter about hardware changes. |
| `--force` | Bind to a machine that shows too little of its hardware (a virtual machine without serial numbers). Such a licence is easier to move. |
| `--out FILE` | Also write the key to FILE (readable by you only). |
| `--keys FILE` | Another signing key file than `~/.ayonix-license-keys.json`. |
| `--server ID` | The earlier way of binding: to one installation's Server ID. Servers from the install package do not take these. |

The key alone goes to standard output, so `> key.txt` or `| pbcopy` takes
just the key; everything else goes to the terminal.

### A trial

`--edition Trial --days 30` for a trial: it is bound to the machine like any
licence, so reinstalling gives no new trial.

### Renewing

Issue a new key for the same machine code with the new expiry. The customer
pastes it under **Replace with another key**. A machine code stays the same as
long as the hardware does.

## 2. Checking a key

```
node scripts/generate-license.mjs --verify eyJ...
```

It checks the signature with your key and prints the licence: company,
cameras, the machine it is bound to (platform and identifiers), and expiry.
The exit code is 0 for a valid key that has not expired.

## 3. When a customer's hardware changes

A licence holds while most of the machine is the same (by default 60% of the
identifiers' weight): a new disk or network card, or a reinstalled operating
system, keeps it. A new main board, a new PC, or a copy of the disk or of a
virtual machine elsewhere does not: the License page says "This licence is
for another machine". Ask for the new machine code and issue a key for it.

What the machine code covers: the firmware's system UUID, the board's and the
PC's serial numbers, the TPM's endorsement key (Windows), the disks' serial
numbers, the network cards' own addresses, the operating system's
installation ID and the CPU model. Only hashes of them: the code names none of
them.

## 4. Clock resets

The server remembers the latest time it has run at, so setting the clock back
gains nothing. If a customer's clock was once set far **ahead** by mistake,
the server keeps that time, and after the clock is put right the licence
waits (the License page says the clock is behind). Then it shows a **clock
code** (`FRSC-…`). Ask for it, and issue a clock reset:

```
node scripts/generate-license.mjs --clock-reset FRSC-eyJtIjoi...
```

The customer pastes the reset in the licence box like a key. A reset works
once, only on that machine, within a week of the code being taken (as the
server's own clock counts that week), and not after another reset; it brings
the server's clock mark back to when you issued it, never earlier. A clock that is simply behind needs no reset: setting it right is
enough (the generator says so).

## 5. The signing key

- It is made once: `node scripts/generate-license.mjs --keygen` (it refuses to
  replace an existing key file). `--public-key` prints its public half.
- **Back it up** somewhere safe and offline (an encrypted USB drive, a
  password manager). Without it no new licence can be issued; the licences
  already issued keep working.
- **Never commit it, email it or copy it to a server.** Whoever has it can
  issue licences. `.gitignore` covers `*.ayonix-license-keys*.json`.
- **Readable by you only**: `--keygen` makes it so. If the generator warns
  that other users of the computer can read it (a copy restored from a backup
  can lose that), run `chmod 600 ~/.ayonix-license-keys.json`.
- If it may have leaked: make a new one (`--keygen --keys <new file>`), put its
  public half in `LICENSE_PUBLIC_KEY` in both files above, build new packages,
  update the servers, and issue every customer a new key. Keys signed with the
  old one then stop working.

## 6. How a key is checked

A key is `base64url(payload JSON) "." base64url(Ed25519 signature)`. The
payload of a machine-bound licence (version 2):

```
{ "v": 2, "licenseId": "…", "customerName": "Example Ltd", "product": "FRS",
  "edition": "Enterprise", "issuedUtc": "…", "expiryUtc": "…",
  "machine": { "v": 2, "platform": "linux", "parts": [["uuid", "252faedcbf2e50b3"], …] },
  "features": { "maxCameras": 16, … } }
```

On the server, the functions check the signature, the product and the expiry
(`supabase/functions/_shared/license.ts`); the engine checks the machine and
the licence's clock (`inference-server/app/licence.py`), and refuses to work
without a licence for its machine in a customer build. Changing any byte of
the payload breaks the signature.
