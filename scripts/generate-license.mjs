#!/usr/bin/env node
/**
 * Ayonix FRS licence generator. Runs on the vendor's own computer with plain
 * Node.js (18 or later), nothing to install: copy this one file anywhere.
 *
 *   node generate-license.mjs                     (asks: company, machine
 *                                                  code, cameras, days)
 *   node generate-license.mjs --customer "Microtech BD" --machine FRS2-... --cameras 16 --days 365
 *   node generate-license.mjs --customer "Acme" --machine FRS2-... --cameras 4 --expires 2027-12-31
 *   node generate-license.mjs --clock-reset FRSC-...
 *   node generate-license.mjs --verify <licence key>
 *   node generate-license.mjs --public-key
 *   node generate-license.mjs --keygen            (first time only)
 *
 * Options:
 *   --machine CODE     bind it to one machine: the code its License page
 *                      shows (FRS2-...). The licence holds while most of that
 *                      machine's hardware is still there (a new disk or network
 *                      card is fine), and on no other machine, copy or virtual
 *                      machine. A customer's own server (the install package)
 *                      takes only such a licence.
 *   --need SHARE       how much of the machine must match, 0.3 to 1 (default 0.6)
 *   --force            bind to a machine that shows too little of its hardware
 *                      (a virtual machine without serial numbers): such a
 *                      licence is easier to move to another machine
 *   --cameras N        how many cameras the company may have (required)
 *   --days N           valid for N days from now, or
 *   --expires DATE     valid until the end of that day (UTC), YYYY-MM-DD
 *   --server ID        an earlier way of binding: to one installation, by the
 *                      Server ID its License page showed before machine codes
 *                      (without --machine or --server, it works on any server
 *                      that takes it)
 *   --clock-reset CODE a clock reset, for a server whose clock was set far
 *                      ahead once by mistake and now refuses its licence after
 *                      the clock was put right: the clock code its License page
 *                      shows (FRSC-...). Once, on that machine, within a week of
 *                      the code being taken (as that server's own clock counts),
 *                      and not after another reset; it can only bring the mark
 *                      back to now.
 *   --customer NAME    shown on the console's License page
 *   --edition NAME     Standard, Professional, Enterprise (default), Local or
 *                      Trial. Standard: live view, matching, enrolment, events
 *                      and alerts. Professional adds investigation, watchlist
 *                      tools, alert rules, incidents, reports and mobile.
 *                      Enterprise adds sites, the device fleet, maps, enterprise
 *                      integrations, the copilot and the audit trail.
 *   --add-ons A,B      modules on top of the edition's, by name
 *   --modules A,B      instead of the edition's modules: exactly these (and
 *                      the Standard ones, which every licence has)
 *   --sites N          how many sites the company may have (no limit if left out)
 *   --users N          how many users (recorded in the licence)
 *   --edge-devices N   how many edge devices (recorded in the licence)
 *   --grace-days N     days the licence keeps working after it expires (14; 90 at most)
 *   --type KIND        perpetual, subscription, trial, poc, site or enterprise
 *   --maintenance DATE maintenance and updates until that day, YYYY-MM-DD
 *   --keys FILE        the signing key (default ~/.ayonix-license-keys.json)
 *   --out FILE         also write the licence key to FILE
 *   --ask              ask for what the options leave out, even when the
 *                      answers come from a pipe (in a terminal it always asks)
 *
 * The licence key goes to standard output on its own (so `> key.txt` or
 * `| pbcopy` takes just the key); everything else goes to standard error. In
 * a terminal on a Mac it is also put on the clipboard.
 *
 * The signing key file holds the PRIVATE key: whoever has it can issue
 * licences. It is created readable by you only, and nothing here ever prints
 * it. Keep a backup somewhere safe. Its public half is built into the server
 * (supabase/functions/_shared/license.ts), which checks every licence.
 *
 * A licence key is base64url(payload JSON) "." base64url(Ed25519 signature).
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";

const PRODUCT = "FRS";
const EDITIONS = ["Standard", "Professional", "Enterprise", "Local", "Trial"];
// As LICENCE_MODULES and LICENCE_TYPES in supabase/functions/_shared/license.ts.
const MODULES = [
  "live", "image_match", "video_match", "enrollment", "events", "alerts",
  "investigation", "watchlists_advanced", "alert_rules", "incidents", "reports", "mobile",
  "multi_site", "edge_fleet", "maps", "integrations_enterprise", "copilot", "audit",
];
const LICENCE_TYPES = ["perpetual", "subscription", "trial", "poc", "site", "enterprise"];

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
function arg(name) {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return null;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) fail(`--${name} needs a value`);
  return v;
}
function fail(message) {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}
const say = (line = "") => process.stderr.write(`${line}\n`);

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const fromB64url = (s) => Buffer.from(String(s), "base64url");

const keysFile = resolve(arg("keys") || resolve(homedir(), ".ayonix-license-keys.json"));

/** The signing key, from the file the earlier generator made (tweetnacl's layout: seed + public key). */
function loadKeys() {
  if (!existsSync(keysFile)) fail(`No signing key at ${keysFile}. Run with --keygen once, or give --keys.`);
  // As ssh does with a private key: whoever else can read the file can issue licences.
  if (process.platform !== "win32") {
    const mode = statSync(keysFile).mode & 0o777;
    if (mode & 0o077) {
      say(`Warning: other users of this computer can read ${keysFile} (mode ${mode.toString(8)}), and whoever reads it can issue licences. Make it yours only: chmod 600 ${keysFile}`);
    }
  }
  let data;
  try {
    data = JSON.parse(readFileSync(keysFile, "utf8"));
  } catch {
    fail(`${keysFile} is not a signing key file.`);
  }
  const secret = fromB64url(data.secretKey ?? "");
  const pub = fromB64url(data.publicKey ?? "");
  if (secret.length !== 64 || pub.length !== 32) fail(`${keysFile} is not a signing key file.`);
  const privateKey = createPrivateKey({
    key: { kty: "OKP", crv: "Ed25519", d: b64url(secret.subarray(0, 32)), x: b64url(pub) },
    format: "jwk",
  });
  // The file's two halves must belong together.
  if (createPublicKey(privateKey).export({ format: "jwk" }).x !== b64url(pub)) {
    fail(`${keysFile} is damaged: its private and public keys do not match.`);
  }
  return { privateKey, publicKey: b64url(pub) };
}

function publicKeyObject(x) {
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
}

// ── machine codes (inference-server/app/licence.py makes them) ──────────────
const KIND_OF_CODE = { 1: "uuid", 2: "board", 3: "serial", 4: "tpm", 5: "disk", 6: "nic", 7: "os", 8: "cpu" };
const WEIGHT = { uuid: 3, board: 2, serial: 2, tpm: 3, disk: 2, nic: 2, os: 1, cpu: 1 };
const KIND_NAME = {
  uuid: "system UUID", board: "board serial", serial: "system serial", tpm: "TPM", disk: "disk serial",
  nic: "network card", os: "OS installation", cpu: "CPU model",
};
const PLATFORM_OF_CODE = { 0: "unknown", 1: "linux", 2: "windows", 3: "wsl" };
const PLATFORM_NAME = { linux: "Linux", windows: "Windows", wsl: "Windows (WSL)", unknown: "unknown" };
// The least a machine must show (by weight) to be licensed: inference-server/app/licence.py MIN_WEIGHT.
const MIN_WEIGHT = 4;

/** A machine code's platform and parts ([kind, hash]); throws with why it is not one. */
function parseMachineCode(code) {
  const text = String(code ?? "").replace(/\s+/g, "");
  if (!/^FRS2-/i.test(text)) throw new Error("a machine code starts with FRS2-, as the License page shows it");
  if (!/^[A-Za-z0-9_-]+$/.test(text.slice(5))) throw new Error("the machine code has characters a code cannot have: copy it again");
  const raw = Buffer.from(text.slice(5), "base64url");
  if (raw.length < 7) throw new Error("the machine code is incomplete: copy all of it");
  const body = raw.subarray(0, raw.length - 4);
  const check = createHash("sha256").update(body).digest().subarray(0, 4);
  if (!check.equals(raw.subarray(raw.length - 4))) throw new Error("the machine code is incomplete or mistyped: copy all of it");
  if (body[0] !== 2) throw new Error("this machine code is for another version of the generator");
  const count = body[2];
  if (body.length !== 3 + 9 * count) throw new Error("the machine code is incomplete or mistyped: copy all of it");
  const parts = [];
  for (let i = 0; i < count; i++) {
    const kind = KIND_OF_CODE[body[3 + 9 * i]];
    if (!kind) throw new Error("the machine code names an identifier this generator does not know: update it");
    parts.push([kind, body.subarray(4 + 9 * i, 12 + 9 * i).toString("hex")]);
  }
  return { platform: PLATFORM_OF_CODE[body[1]] ?? "unknown", parts };
}

function machineWeight(parts) {
  return [...new Set(parts.map(([k]) => k))].reduce((sum, k) => sum + (WEIGHT[k] ?? 0), 0);
}

function describeMachine(m) {
  const kinds = [...new Set(m.parts.map(([k]) => k))].map((k) => KIND_NAME[k] ?? k);
  return `${PLATFORM_NAME[m.platform] ?? m.platform}, ${kinds.length} identifiers (${kinds.join(", ")}), weight ${machineWeight(m.parts)}`;
}

/** A clock code (FRSC-...): the machine's code and its clock's mark (seconds since 1970). */
function parseClockCode(code) {
  const text = String(code ?? "").replace(/\s+/g, "");
  if (!/^FRSC-/i.test(text)) throw new Error("a clock code starts with FRSC-, as the License page shows it");
  let data;
  try {
    data = JSON.parse(Buffer.from(text.slice(5), "base64url").toString("utf8"));
  } catch {
    throw new Error("the clock code is incomplete or mistyped: copy all of it");
  }
  if (!data || typeof data.m !== "string" || typeof data.h !== "number" || !Number.isFinite(data.h)) {
    throw new Error("the clock code is incomplete or mistyped: copy all of it");
  }
  return { machine: parseMachineCode(data.m), mark: data.h };
}

function signKey(payload, privateKey) {
  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  return `${b64url(payloadBytes)}.${b64url(sign(null, payloadBytes, privateKey))}`;
}

/** The key on stdout (alone, for pipes), and on a Mac's clipboard in a terminal. */
function hand(key, what, where) {
  const out = arg("out");
  if (out) {
    writeFileSync(resolve(out), `${key}\n`, { mode: 0o600 });
    say(`  The key is also in ${resolve(out)}`);
  }
  say();
  if (process.stdout.isTTY) {
    say(`The ${what} (the whole line below, from eyJ to the end):`);
    process.stdout.write(`\n${key}\n\n`);
    const copied = platform() === "darwin" && spawnSync("pbcopy", { input: key }).status === 0;
    say(copied ? "It is on the clipboard too." : "Copy it, all of it.");
    say(where);
  } else {
    process.stdout.write(`${key}\n`);
    say(`The ${what} went to the pipe or file. ${where}`);
  }
}

// ── --keygen: a new signing key, once ──────────────────────────────────────
if (has("keygen")) {
  if (existsSync(keysFile)) {
    fail(`${keysFile} already exists: it signs the licences already issued, so it is kept. Use --public-key to see its public half.`);
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const d = fromB64url(privateKey.export({ format: "jwk" }).d);
  const x = fromB64url(publicKey.export({ format: "jwk" }).x);
  writeFileSync(keysFile, JSON.stringify({ publicKey: b64url(x), secretKey: b64url(Buffer.concat([d, x])) }, null, 2), { mode: 0o600 });
  chmodSync(keysFile, 0o600);
  say(`✓ New signing key in ${keysFile} (readable by you only). Back it up somewhere safe.`);
  say(`  Its public half, for the server (AYONIX_LICENSE_PUBLIC_KEY, or LICENSE_PUBLIC_KEY in supabase/functions/_shared/license.ts):`);
  process.stdout.write(`${b64url(x)}\n`);
  process.exit(0);
}

// ── --public-key ───────────────────────────────────────────────────────────
if (has("public-key")) {
  process.stdout.write(`${loadKeys().publicKey}\n`);
  process.exit(0);
}

// ── --verify KEY ───────────────────────────────────────────────────────────
if (has("verify")) {
  const key = String(arg("verify") ?? "").replace(/\s+/g, "");
  const parts = key.split(".");
  if (parts.length !== 2) fail("That is not a licence key (two parts with a dot between them).");
  const { publicKey } = loadKeys();
  const payloadBytes = fromB64url(parts[0]);
  const ok = verify(null, payloadBytes, publicKeyObject(publicKey), fromB64url(parts[1]));
  if (!ok) fail("The signature does not check: this key was not made with this signing key, or it was changed.");
  const p = JSON.parse(payloadBytes.toString("utf8"));
  const days = Math.ceil((Date.parse(p.expiryUtc) - Date.now()) / 86_400_000);
  say(`✓ Signature checks.`);
  if (p.type === "clock-reset") {
    say(`  Clock reset ${p.licenseId}: the mark from ${p.resetFrom} back to ${p.resetTo}`);
    say(`  For:     ${p.machine?.parts ? describeMachine({ platform: p.machine.platform ?? "unknown", parts: p.machine.parts }) : "(no machine)"}`);
    say(`  Use by:  ${p.expiryUtc} (${days > 0 ? `${days} days left` : "EXPIRED"})`);
    process.exit(p.product === PRODUCT && days > 0 ? 0 : 2);
  }
  say(`  Licence ${p.licenseId} · ${p.customerName ?? "(no customer)"} · ${p.edition ?? ""}`);
  say(`  Cameras: ${p.features?.maxCameras ?? 0}`);
  if (p.entitlements) say(`  Also:    ${describeEntitlements(p.entitlements)}`);
  if (p.v === 2 && p.machine?.parts?.length) {
    say(`  Machine: ${describeMachine({ platform: p.machine.platform ?? "unknown", parts: p.machine.parts })}`);
  } else {
    say(`  Server:  ${p.machineBinding?.enabled ? p.machineBinding.machineId : "any (not bound)"}`);
  }
  say(`  Expires: ${p.expiryUtc} (${days > 0 ? `${days} days left` : "EXPIRED"})`);
  process.exit(p.product === PRODUCT && days > 0 ? 0 : 2);
}

// ── --clock-reset CODE ─────────────────────────────────────────────────────
if (has("clock-reset")) {
  let clock;
  try {
    clock = parseClockCode(arg("clock-reset"));
  } catch (e) {
    fail(`--clock-reset: ${e.message}`);
  }
  const { privateKey } = loadKeys();
  const now = new Date();
  const from = new Date(clock.mark * 1000);
  if (from <= now) fail(`--clock-reset: that server's clock mark (${from.toISOString()}) is not ahead of now: it needs no reset. Its clock is behind: set it right.`);
  const payload = {
    type: "clock-reset",
    licenseId: randomUUID(),
    product: PRODUCT,
    issuedUtc: now.toISOString(),
    expiryUtc: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
    machine: { v: 2, platform: clock.machine.platform, parts: clock.machine.parts },
    resetFrom: from.toISOString(),
    resetTo: now.toISOString(),
  };
  say();
  say("✓ Clock reset made");
  say(`  For:     ${describeMachine(clock.machine)}`);
  say(`  Mark:    ${payload.resetFrom} back to ${payload.resetTo}`);
  say(`  Use by:  ${payload.expiryUtc.slice(0, 10)}, once`);
  hand(signKey(payload, privateKey), "clock reset", "On the server's License page: paste it in the licence box, Activate.");
  process.exit(0);
}

// ── a licence ──────────────────────────────────────────────────────────────
const SERVER_ID = /^[0-9A-F]{5}(-[0-9A-F]{5}){3}$/i;

/** Each value: a check that returns the value, or why it is not one. */
const checks = {
  customer(v) {
    const t = String(v ?? "").trim();
    if (!t) return { error: "the company name is needed" };
    if (t.length > 200 || /[\u0000-\u001f]/.test(t)) return { error: "the company name is too long or has control characters" };
    return { value: t };
  },
  server(v) {
    const t = String(v ?? "").trim();
    if (!t) return { value: null };
    if (!SERVER_ID.test(t)) return { error: "a Server ID looks like XXXXX-XXXXX-XXXXX-XXXXX, as the License page showed it" };
    return { value: t.toUpperCase() };
  },
  machine(v) {
    const t = String(v ?? "").replace(/\s+/g, "");
    if (!t) return { value: null };
    let m;
    try {
      m = parseMachineCode(t);
    } catch (e) {
      return { error: e.message };
    }
    if (machineWeight(m.parts) < MIN_WEIGHT && !has("force")) {
      return { error: `this machine shows too little of its hardware to bind a licence to (${describeMachine(m)}); see the note on its License page, or --force` };
    }
    return { value: m };
  },
  /** What the "machine" question takes: a machine code, or (earlier servers) a Server ID. */
  binding(v) {
    const t = String(v ?? "").trim();
    if (!t) return { value: null };
    if (/^FRS2-/i.test(t.replace(/\s+/g, ""))) {
      const r = checks.machine(t);
      return r.error ? r : { value: { machine: r.value } };
    }
    const r = checks.server(t);
    return r.error ? { error: `${r.error}, or a machine code (FRS2-...)` } : { value: { server: r.value } };
  },
  need(v) {
    const n = Number(String(v ?? "").trim());
    if (!Number.isFinite(n) || n < 0.3 || n > 1) return { error: "the share of the machine that must match is from 0.3 to 1" };
    return { value: n };
  },
  cameras(v) {
    const n = Number(String(v ?? "").trim());
    if (String(v ?? "").trim() === "" || !Number.isInteger(n) || n < 0 || n > 100000) return { error: "the number of cameras is a whole number from 0 to 100000" };
    return { value: n };
  },
  days(v) {
    const n = Number(String(v ?? "").trim());
    if (String(v ?? "").trim() === "" || !Number.isInteger(n) || n < 1 || n > 36500) return { error: "the number of days is a whole number from 1 to 36500" };
    return { value: n };
  },
};

function fromOption(name, check, label) {
  const raw = arg(name);
  if (raw === null) return undefined;
  const r = check(raw);
  if (r.error) fail(`--${label ?? name}: ${r.error}`);
  return r.value;
}

async function main() {
  const interactive = has("ask") || (process.stdin.isTTY && process.stderr.isTTY);
  const daysArg = arg("days");
  const expiresArg = arg("expires");
  if (daysArg !== null && expiresArg !== null) fail("Give --days or --expires, not both");

  let customer = fromOption("customer", checks.customer);
  let server = fromOption("server", checks.server);
  let machine = fromOption("machine", checks.machine);
  const need = fromOption("need", checks.need);
  if (server && machine) fail("Give --machine or --server, not both");
  let cameras = fromOption("cameras", checks.cameras) ?? fromOption("max-cameras", checks.cameras, "max-cameras");
  let days = fromOption("days", checks.days);

  const now = new Date();
  let expiry = null;
  if (expiresArg !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresArg)) fail("--expires must be a date, YYYY-MM-DD");
    expiry = new Date(`${expiresArg}T23:59:59.000Z`);
    if (!Number.isFinite(expiry.getTime()) || expiry <= now) fail("--expires must be a real date in the future");
  }

  // What the options leave out: asked, one question at a time, again until it is right.
  const missing = [
    customer === undefined && ["customer", "Company name: "],
    server === undefined && machine === undefined && ["binding", "Machine code (from the License page; Enter for any server): "],
    cameras === undefined && ["cameras", "Number of cameras: "],
    days === undefined && expiry === null && ["days", "Number of days: "],
  ].filter(Boolean);
  if (missing.length && !interactive) {
    if (cameras === undefined) fail("Say how many cameras: --cameras N (or run it in a terminal to be asked)");
    if (days === undefined && expiry === null) fail("Say how long it lasts: --days N, or --expires YYYY-MM-DD");
  }
  if (missing.length && interactive) {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: !!process.stdin.isTTY });
    const lines = rl[Symbol.asyncIterator]();
    const ask = async (question) => {
      process.stderr.write(question);
      const { value, done } = await lines.next();
      if (done) fail("No answer: stopped.");
      if (!process.stdin.isTTY) process.stderr.write(`${value}\n`);
      return value;
    };
    try {
      for (const [key, question] of missing) {
        for (;;) {
          const r = checks[key](await ask(question));
          if (!r.error) {
            if (key === "customer") customer = r.value;
            if (key === "binding") {
              server = r.value?.server ?? null;
              machine = r.value?.machine ?? null;
            }
            if (key === "cameras") cameras = r.value;
            if (key === "days") days = r.value;
            break;
          }
          say(`  ✗ ${r.error}: try again.`);
        }
      }
    } finally {
      rl.close();
    }
  }
  if (expiry === null) expiry = new Date(now.getTime() + days * 86_400_000);

  const edition = arg("edition") ?? "Enterprise";
  if (!EDITIONS.includes(edition)) fail(`--edition must be one of ${EDITIONS.join(", ")}`);

  // What the edition does not say by itself. Left out entirely when nothing
  // was asked for, so such a key is as keys always were.
  const entitlements = {};
  const whole = (name, max) => {
    const v = arg(name);
    if (v === null || v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > max) fail(`--${name} must be a whole number from 0 to ${max}`);
    return n;
  };
  for (const [option, key] of [["add-ons", "addons"], ["modules", "modules"]]) {
    const given = arg(option);
    if (!given) continue;
    const asked = given.split(",").map((m) => m.trim()).filter(Boolean);
    const unknown = asked.filter((m) => !MODULES.includes(m));
    if (unknown.length) fail(`--${option}: no such module: ${unknown.join(", ")}. The modules are: ${MODULES.join(", ")}`);
    entitlements[key] = [...new Set(asked)].sort();
  }
  for (const [option, key, max] of [["sites", "maxSites", 100000], ["users", "maxUsers", 1000000], ["edge-devices", "maxEdgeDevices", 100000], ["grace-days", "graceDays", 90]]) {
    const n = whole(option, max);
    if (n !== undefined) entitlements[key] = n;
  }
  const typeArg = arg("type");
  if (typeArg) {
    if (!LICENCE_TYPES.includes(typeArg)) fail(`--type must be one of ${LICENCE_TYPES.join(", ")}`);
    entitlements.licenceType = typeArg;
  }
  const maintenanceArg = arg("maintenance");
  if (maintenanceArg) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(maintenanceArg)) fail("--maintenance must be a date, YYYY-MM-DD");
    entitlements.maintenanceUntil = new Date(`${maintenanceArg}T23:59:59.999Z`).toISOString();
  }
  const extra = Object.keys(entitlements).length ? { entitlements } : {};

  const { privateKey } = loadKeys();
  const payload = machine
    ? {
      v: 2,
      licenseId: randomUUID(),
      customerName: customer || undefined,
      product: PRODUCT,
      edition,
      seats: 1,
      expiryUtc: expiry.toISOString(),
      issuedUtc: now.toISOString(),
      machine: { v: 2, platform: machine.platform, parts: machine.parts, ...(need !== undefined ? { need } : {}) },
      features: { maxCameras: cameras, onvif: true, rtsp: true, faceRecognition: true },
      ...extra,
    }
    : {
      licenseId: randomUUID(),
      customerName: customer || undefined,
      product: PRODUCT,
      edition,
      seats: 1,
      expiryUtc: expiry.toISOString(),
      issuedUtc: now.toISOString(),
      machineBinding: server ? { enabled: true, machineId: server } : { enabled: false },
      features: { maxCameras: cameras, onvif: true, rtsp: true, faceRecognition: true },
      ...extra,
    };
  const licenceKey = signKey(payload, privateKey);

  say();
  say(`✓ Licence made`);
  say(`  Company:  ${customer || "(none)"} · Edition: ${edition}`);
  say(`  Cameras:  ${cameras}`);
  if (extra.entitlements) say(`  Also:     ${describeEntitlements(extra.entitlements)}`);
  if (machine) say(`  Machine:  ${describeMachine(machine)}`);
  else say(`  Server:   ${server ?? "any (not bound): a customer's own server (the install package) will not take it"}`);
  say(`  Expires:  ${payload.expiryUtc.slice(0, 10)}`);
  say(`  Licence ID (for your records; it is not the key): ${payload.licenseId}`);
  hand(licenceKey, "licence key", "On the server's License page: Activate License (or Replace with another key), click in the box, paste, Activate.");
}

function describeEntitlements(e) {
  const bits = [];
  if (e.licenceType) bits.push(e.licenceType);
  if (e.addons?.length) bits.push(`add-ons: ${e.addons.join(", ")}`);
  if (e.modules) bits.push(`exactly these modules: ${e.modules.join(", ") || "(Standard only)"}`);
  if (e.maxSites !== undefined) bits.push(`${e.maxSites} site(s)`);
  if (e.maxUsers !== undefined) bits.push(`${e.maxUsers} user(s)`);
  if (e.maxEdgeDevices !== undefined) bits.push(`${e.maxEdgeDevices} edge device(s)`);
  if (e.graceDays !== undefined) bits.push(`${e.graceDays} days of grace`);
  if (e.maintenanceUntil) bits.push(`maintenance until ${e.maintenanceUntil.slice(0, 10)}`);
  return bits.join(" · ") || "(nothing)";
}

main().catch((e) => fail(e?.message ?? String(e)));
