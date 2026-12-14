# Moving Ayonix FRS to another server

This moves everything a server holds to a new one: every company, user and
sign-in, person, enrolment photo, face template, recognition log, camera and
setting, plus the server's keys. The new server can be another kind of machine,
for example from an ARM server on AWS to an Intel one of your own: the database
moves as a logical dump, not as files.

The old server writes **one encrypted file** (`sudo ayonix-frs export`). The new
server is deployed as usual, then takes that file (`sudo ayonix-frs import`).

## 1. On the old server: export

The old server needs a version of this software that has `export`.
`sudo ayonix-frs` lists its commands. If `export` isn't among them, deploy a
newer version first.

```bash
sudo ayonix-frs export
```

It writes three files to `/opt/ayonix-frs/backups/`, all readable only by root:

| File | What it is |
|---|---|
| `ayonix-frs-export-<site>-<time>.tar.gpg` | everything, encrypted with AES-256 |
| `….tar.gpg.sha256` | its checksum, so the import can tell if the copy was damaged |
| `….tar.gpg.passphrase` | the passphrase made for this export |

Use your own passphrase instead with `--passphrase-file FILE`, or write the
file somewhere else with `--to FILE`.

The export doesn't stop anything. It dumps the database in one consistent
snapshot, then copies the photo files. Enrolments made while it runs may be
left out, so do it when nobody is enrolling. Note the version it prints:
`sudo ayonix-frs status` shows it as `deployed:`.

## 2. Copy it to the new server

The files belong to root. First, on the old server, give a copy of the
`.tar.gpg` and its `.sha256` file to the user you sign in with:

```bash
cd /opt/ayonix-frs/backups
sudo install -m 600 -o ubuntu -t ~ubuntu ayonix-frs-export-<…>.tar.gpg ayonix-frs-export-<…>.tar.gpg.sha256
```

Then, on the new server, fetch both together:

```bash
scp 'ubuntu@<old server>:ayonix-frs-export-*.tar.gpg*' .
```

Move the passphrase separately, for example through a password manager: on
the old server, `sudo cat` the `.passphrase` file. On the new server, put it in
a file only you can read (`chmod 600`). Anyone with both the export and the
passphrase can read every photo and sign-in in it.

## 3. On the new server: deploy the same version

Install Ubuntu 22.04 or newer, then deploy **the same version as the old
server**, so that both have the same database layout:

```bash
sudo apt-get update && sudo apt-get install -y git docker.io docker-compose-v2 rsync
git clone https://github.com/drsadivural/Ayonix-FRSHUB.git && cd Ayonix-FRSHUB
git checkout <the old server's version>
```

Then deploy it in whichever of these ways fits:

- **On the local network, without a domain.** The console is then
  `https://<the server's IP>`, with a self-signed certificate the browser warns
  about once:

  ```bash
  sudo TENCENT_HOST=<the server's IP> FRS_ADMIN_EMAIL=you@example.com \
       deploy/tencent/deploy.sh --local --engine arcface
  ```

- **With a domain that points at this server** and ports 80 and 443 reachable
  from the internet, for its certificate:

  ```bash
  sudo FRS_ADMIN_EMAIL=you@example.com deploy/tencent/deploy.sh --local --domain frs.example.com --engine arcface
  ```

Use the same engine as the old server (`--engine arcface`, or `ayonix` with
its package). A face template only matches templates from the same engine. On
an Intel server you can switch to the Ayonix engine later; see
[README.md](README.md#recognition-engine).

## 4. On the new server: import

First check the file. This changes nothing:

```bash
sudo ayonix-frs import ayonix-frs-export-<…>.tar.gpg --passphrase-file <passphrase file> --check
```

The check:
- compares the file with its `.sha256`, and decrypts it;
- checks every file inside against the manifest;
- prints what the export holds;
- checks that this server has the same database version and engine.

Then import:

```bash
sudo ayonix-frs import ayonix-frs-export-<…>.tar.gpg --passphrase-file <passphrase file> --yes
```

This replaces all the data on the new server (it's meant for a fresh deploy).
It takes these steps:

1. Takes the export's keys and settings, and its administrator.
2. Stops everything except the database.
3. Loads the database in one transaction, checking every table's row count
   against the export. If anything fails or differs, nothing changes and the
   server's old settings are put back.
4. Restores the photo files and the engine's data.
5. Starts everything, signs in as the administrator, and checks that the
   console and recognition answer.

Without `--passphrase-file`, the import asks for the passphrase when run in a
terminal. With `--keep-settings`, it keeps the new server's keys, settings and
administrator, and imports only the data.

## What moves, and what doesn't

| Moves | Stays with each server |
|---|---|
| The whole database: companies, users and their passwords, people, enrolment photo records, face templates, recognition and event logs, watchlists, cameras, alert channels, all settings kept in the console | Where the console is served: the domain or IP, TLS, ports |
| The photo files | The database's own password and internal keys (the new server's fresh database has its own) |
| The engine's data | The engine itself: installed per server, and the Ayonix package is built per architecture |
| The key that signs sign-ins and the API keys made with it. Sign-ins, and cameras or gateways set up with a key, keep working against the new address | |
| The engine's API key, the company name, sign-up rules, email (SMTP, Resend), messaging (Twilio, WhatsApp) and billing (Stripe) settings | |
| The administrator's email and password (`sudo ayonix-frs login` on the new server) | |

## Afterwards

- **Sign in** at the new address with the same accounts.
- **Point anything that talks to the server at the new address:** the
  domain's DNS, camera gateways, edge apps.
- **Delete the export and its passphrase** from both servers once you're happy
  with the new one.
- **Upgrade the new server when you like:** `git pull`, then the same
  `deploy.sh` command. Its migrations then run on the imported data.

## If something goes wrong

| It says | Do this |
|---|---|
| `does not match … .sha256` | The copy was damaged. Copy the file again. |
| `could not decrypt` | Wrong passphrase, or not an export. Check you used the passphrase made with this file. |
| `another version of the database` | Deploy the version the message names (`git checkout <version>`, then `deploy.sh`), import, then update. |
| `some face templates are from another engine` | Deploy with the old server's engine, or switch with `sudo ayonix-frs use-engine …`. Those people are only matched once the server runs their engine. |
| `the data is restored, but not everything came up` | See the logs it printed (`sudo ayonix-frs logs <service>`). Once everything is up, run `sudo ayonix-frs admin --force`. |
