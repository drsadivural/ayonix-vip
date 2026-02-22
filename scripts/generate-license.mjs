#!/usr/bin/env node
/**
 * Ayonix FRS License Generator (CLI)
 *
 * Usage:
 *   node scripts/generate-license.mjs --days 30 --customer "Acme Corp" --edition Enterprise
 *   node scripts/generate-license.mjs --days 7 --machine-id abc123def456
 *   node scripts/generate-license.mjs --verify <license-key>
 *   node scripts/generate-license.mjs --keygen   (generate a new Ed25519 keypair)
 *
 * IMPORTANT: Keep the PRIVATE KEY secret. Only the PUBLIC KEY goes in the app.
 */

import nacl from "tweetnacl";
import pkg from "tweetnacl-util";
const { encodeBase64, decodeBase64 } = pkg;
import { readFileSync, writeFileSync, existsSync } from "fs";
import { resolve } from "path";

const KEYS_FILE = resolve(process.env.HOME || ".", ".ayonix-license-keys.json");

// ─── Base64url helpers ──────────────────────────────────────────────────────
function base64ToBase64url(s) {
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlToBase64(s) {
  let b = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  return b;
}

// ─── Load / generate keys ───────────────────────────────────────────────────
function loadKeys() {
  if (existsSync(KEYS_FILE)) {
    const data = JSON.parse(readFileSync(KEYS_FILE, "utf8"));
    return {
      publicKey: decodeBase64(base64urlToBase64(data.publicKey)),
      secretKey: decodeBase64(base64urlToBase64(data.secretKey)),
    };
  }
  return null;
}

function generateKeypair() {
  const kp = nacl.sign.keyPair();
  const data = {
    publicKey: base64ToBase64url(encodeBase64(kp.publicKey)),
    secretKey: base64ToBase64url(encodeBase64(kp.secretKey)),
  };
  writeFileSync(KEYS_FILE, JSON.stringify(data, null, 2));
  console.log(`\n✅ Keypair saved to: ${KEYS_FILE}`);
  console.log(`\n🔑 PUBLIC KEY (embed in app src/lib/license.ts):\n   ${data.publicKey}`);
  console.log(`\n🔒 SECRET KEY (keep private, never share):\n   ${data.secretKey.slice(0, 20)}...`);
  console.log(`\n⚠️  Keep ${KEYS_FILE} secure and backed up!\n`);
  return kp;
}

// ─── Parse args ─────────────────────────────────────────────────────────────
const args = process.argv.slice(2);

function getArg(name) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return null;
  return args[idx + 1] || null;
}

function hasFlag(name) {
  return args.includes(`--${name}`);
}

// ─── Commands ───────────────────────────────────────────────────────────────
if (hasFlag("keygen")) {
  generateKeypair();
  process.exit(0);
}

if (hasFlag("verify")) {
  const licenseKey = getArg("verify");
  if (!licenseKey) {
    console.error("Usage: --verify <license-key>");
    process.exit(1);
  }
  const keys = loadKeys();
  if (!keys) {
    console.error(`No keys found at ${KEYS_FILE}. Run --keygen first.`);
    process.exit(1);
  }

  try {
    const parts = licenseKey.split(".");
    const payloadBytes = decodeBase64(base64urlToBase64(parts[0]));
    const sigBytes = decodeBase64(base64urlToBase64(parts[1]));
    const valid = nacl.sign.detached.verify(payloadBytes, sigBytes, keys.publicKey);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes));

    console.log(`\n✅ Signature valid: ${valid}`);
    console.log("\n📋 Payload:");
    console.log(JSON.stringify(payload, null, 2));

    const expiry = new Date(payload.expiryUtc);
    const now = new Date();
    console.log(`\n⏰ Expires: ${expiry.toISOString()}`);
    console.log(`   ${expiry > now ? "ACTIVE" : "EXPIRED"} (${Math.ceil((expiry - now) / 86400000)} days remaining)\n`);
  } catch (e) {
    console.error("Failed to verify:", e.message);
  }
  process.exit(0);
}

// ─── Generate license ───────────────────────────────────────────────────────
const days = parseInt(getArg("days") || "30");
const customer = getArg("customer") || undefined;
const edition = getArg("edition") || "Trial";
const machineId = getArg("machine-id") || undefined;
const maxCameras = parseInt(getArg("max-cameras") || "10");
const seats = parseInt(getArg("seats") || "1");

let keys = loadKeys();
if (!keys) {
  console.log("No keypair found. Generating one...");
  const kp = generateKeypair();
  keys = { publicKey: kp.publicKey, secretKey: kp.secretKey };
}

const now = new Date();
const expiry = new Date(now.getTime() + days * 86400000);

const payload = {
  licenseId: crypto.randomUUID(),
  customerName: customer,
  product: "FRS",
  edition,
  seats,
  expiryUtc: expiry.toISOString(),
  issuedUtc: now.toISOString(),
  machineBinding: {
    enabled: !!machineId,
    machineId: machineId || undefined,
  },
  features: {
    maxCameras,
    onvif: true,
    rtsp: true,
    faceRecognition: true,
  },
};

const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
const signature = nacl.sign.detached(payloadBytes, keys.secretKey);

const licenseKey =
  base64ToBase64url(encodeBase64(payloadBytes)) +
  "." +
  base64ToBase64url(encodeBase64(signature));

console.log("\n════════════════════════════════════════════════════");
console.log("  Ayonix FRS License Key Generated");
console.log("════════════════════════════════════════════════════\n");
console.log("📋 Payload:");
console.log(JSON.stringify(payload, null, 2));
console.log(`\n🔑 License Key:\n\n${licenseKey}\n`);
console.log(`⏰ Valid for: ${days} days (expires ${expiry.toISOString()})`);
if (machineId) console.log(`🖥️  Bound to machine: ${machineId}`);
console.log("");
