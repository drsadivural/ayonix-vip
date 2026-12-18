#!/usr/bin/env node
/**
 * Ayonix FRS licence generator. Runs on the vendor's own computer with plain
 * Node.js (18 or later), nothing to install: copy this one file anywhere.
 *
 *   node generate-license.mjs                     (asks: company, server ID,
 *                                                  cameras, days)
 *   node generate-license.mjs --customer "Microtech BD" --cameras 16 --days 365
 *   node generate-license.mjs --customer "Acme" --cameras 4 --expires 2027-12-31
 *   node generate-license.mjs --verify <licence key>
 *   node generate-license.mjs --public-key
 *   node generate-license.mjs --keygen            (first time only)
 *
 * Options:
 *   --cameras N        how many cameras the company may have (required)
 *   --days N           valid for N days from now, or
 *   --expires DATE     valid until the end of that day (UTC), YYYY-MM-DD
 *   --server ID        bind it to one server: the Server ID its License page
 *                      shows (without it, the licence works on any server)
 *   --customer NAME    shown on the console's License page
 *   --edition NAME     Enterprise (default), Local or Trial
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

import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir, platform } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";

const PRODUCT = "FRS";
const EDITIONS = ["Enterprise", "Local", "Trial"];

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
  say(`  Licence ${p.licenseId} · ${p.customerName ?? "(no customer)"} · ${p.edition ?? ""}`);
  say(`  Cameras: ${p.features?.maxCameras ?? 0}`);
  say(`  Server:  ${p.machineBinding?.enabled ? p.machineBinding.machineId : "any (not bound)"}`);
  say(`  Expires: ${p.expiryUtc} (${days > 0 ? `${days} days left` : "EXPIRED"})`);
  process.exit(p.product === PRODUCT && days > 0 ? 0 : 2);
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
    if (!SERVER_ID.test(t)) return { error: "a Server ID looks like XXXXX-XXXXX-XXXXX-XXXXX, as the License page shows it" };
    return { value: t.toUpperCase() };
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
    server === undefined && ["server", "Server ID (from the License page; Enter for any server): "],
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
            if (key === "server") server = r.value;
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

  const { privateKey } = loadKeys();
  const payload = {
    licenseId: randomUUID(),
    customerName: customer || undefined,
    product: PRODUCT,
    edition,
    seats: 1,
    expiryUtc: expiry.toISOString(),
    issuedUtc: now.toISOString(),
    machineBinding: server ? { enabled: true, machineId: server } : { enabled: false },
    features: { maxCameras: cameras, onvif: true, rtsp: true, faceRecognition: true },
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const licenceKey = `${b64url(payloadBytes)}.${b64url(sign(null, payloadBytes, privateKey))}`;

  say();
  say(`✓ Licence made`);
  say(`  Company:  ${customer || "(none)"} · Edition: ${edition}`);
  say(`  Cameras:  ${cameras}`);
  say(`  Server:   ${server ?? "any (not bound)"}`);
  say(`  Expires:  ${payload.expiryUtc.slice(0, 10)}`);
  say(`  Licence ID (for your records; it is not the key): ${payload.licenseId}`);
  const out = arg("out");
  if (out) {
    writeFileSync(resolve(out), `${licenceKey}\n`, { mode: 0o600 });
    say(`  The key is also in ${resolve(out)}`);
  }
  say();
  if (process.stdout.isTTY) {
    // In a terminal: the key on its own, and on a Mac on the clipboard too.
    say("The licence key (the whole line below, from eyJ to the end):");
    process.stdout.write(`\n${licenceKey}\n\n`);
    const copied = platform() === "darwin" && spawnSync("pbcopy", { input: licenceKey }).status === 0;
    say(copied ? "It is on the clipboard too." : "Copy it, all of it.");
    say("On the server's License page: Activate License (or Replace with another key), click in the box, paste, Activate.");
  } else {
    // To a pipe or a file: just the key.
    process.stdout.write(`${licenceKey}\n`);
    say("The key went to the pipe or file. On the server's License page: Activate License (or Replace with another key), paste, Activate.");
  }
}

main().catch((e) => fail(e?.message ?? String(e)));
