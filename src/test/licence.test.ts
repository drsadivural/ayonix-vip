/**
 * Licences: the server's check (supabase/functions/_shared/license.ts) and the
 * vendor's generator (scripts/generate-license.mjs), which must agree, with a
 * signing key file as the earlier generator made it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import nacl from "tweetnacl";
import { beforeEach, describe, expect, it } from "vitest";
import { checkLicenseKey, companyLicence, forgetLicence, licenceRefusal, serverIdFrom } from "../../supabase/functions/_shared/license";

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

/** A signing key and a way to make licences with it, as the generator does. */
function vendor() {
  const kp = nacl.sign.keyPair();
  const issue = (payload: Record<string, unknown>) => {
    // Node's own bytes: the test page's TextEncoder makes another realm's Uint8Array.
    const bytes = new Uint8Array(Buffer.from(JSON.stringify(payload), "utf8"));
    return `${b64url(bytes)}.${b64url(nacl.sign.detached(bytes, kp.secretKey))}`;
  };
  return { kp, publicKey: b64url(kp.publicKey), issue };
}

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const payload = (over: Record<string, unknown> = {}) => ({
  licenseId: "lic-1", customerName: "Acme", product: "FRS", edition: "Enterprise",
  issuedUtc: new Date().toISOString(), expiryUtc: inDays(30), features: { maxCameras: 16 }, ...over,
});

describe("checking a licence key", () => {
  const v = vendor();

  it("takes a key signed by the vendor, with its cameras and expiry", async () => {
    const r = await checkLicenseKey(v.issue(payload()), { publicKey: v.publicKey });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.maxCameras).toBe(16);
      expect(r.payload.customerName).toBe("Acme");
    }
  });

  it("ignores the line breaks and spaces a pasted key picks up", async () => {
    const key = v.issue(payload());
    const pasted = `  ${key.slice(0, 40)}\n${key.slice(40, 90)} \r\n${key.slice(90)}\n`;
    expect((await checkLicenseKey(pasted, { publicKey: v.publicKey })).ok).toBe(true);
  });

  it("refuses a key from another signer, or one changed after signing", async () => {
    const other = vendor();
    const r1 = await checkLicenseKey(other.issue(payload()), { publicKey: v.publicKey });
    expect(r1).toMatchObject({ ok: false, problem: "signature" });
    const key = v.issue(payload());
    const [, sig] = key.split(".");
    const forged = `${b64url(new TextEncoder().encode(JSON.stringify(payload({ features: { maxCameras: 999 } }))))}.${sig}`;
    expect(await checkLicenseKey(forged, { publicKey: v.publicKey })).toMatchObject({ ok: false, problem: "signature" });
  });

  it("says when a licence ended, and refuses another product's", async () => {
    const expired = await checkLicenseKey(v.issue(payload({ expiryUtc: "2026-01-31T23:59:59Z" })), { publicKey: v.publicKey });
    expect(expired).toMatchObject({ ok: false, problem: "expired" });
    expect(!expired.ok && expired.error).toMatch(/expired on 2026-01-31/);
    expect(await checkLicenseKey(v.issue(payload({ product: "VMS" })), { publicKey: v.publicKey })).toMatchObject({ ok: false, problem: "product" });
  });

  it("refuses what is not a key at all", async () => {
    for (const k of ["", "abc", "a.b.c", "pay load.sig", "ok.ok"]) {
      const r = await checkLicenseKey(k, { publicKey: v.publicKey });
      expect(r.ok).toBe(false);
    }
  });

  it("binds a licence to one server when it names one", async () => {
    const here = await serverIdFrom("this server's secret");
    const there = await serverIdFrom("another server's secret");
    expect(here).toMatch(/^[0-9A-F]{5}(-[0-9A-F]{5}){3}$/);
    expect(here).toBe(await serverIdFrom("this server's secret"));
    expect(there).not.toBe(here);
    const bound = v.issue(payload({ machineBinding: { enabled: true, machineId: here } }));
    expect((await checkLicenseKey(bound, { publicKey: v.publicKey, serverId: here })).ok).toBe(true);
    const elsewhere = await checkLicenseKey(bound, { publicKey: v.publicKey, serverId: there });
    expect(elsewhere).toMatchObject({ ok: false, problem: "server" });
    expect(!elsewhere.ok && elsewhere.error).toContain(`this server's ID is ${there}`);
    // An unbound licence works anywhere.
    expect((await checkLicenseKey(v.issue(payload()), { publicKey: v.publicKey, serverId: there })).ok).toBe(true);
  });

  it("allows no cameras when a licence names none", async () => {
    const r = await checkLicenseKey(v.issue(payload({ features: {} })), { publicKey: v.publicKey });
    expect(r.ok && r.maxCameras).toBe(0);
  });
});

describe("a company's licence", () => {
  const v = vendor();
  let reads = 0;
  // A stand-in for the database: tenants and tenant_licenses.
  function db(rows: { trial?: boolean; key?: string | null }) {
    return {
      from(table: string) {
        reads++;
        const row = table === "tenants" ? { is_trial: !!rows.trial } : rows.key ? { license_key: rows.key } : null;
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row }) };
        return q;
      },
    };
  }
  beforeEach(() => {
    forgetLicence();
    reads = 0;
  });

  it("runs a free test without one", async () => {
    expect(await companyLicence(db({ trial: true }), "t1")).toMatchObject({ ok: true, trial: true, maxCameras: null });
  });

  it("stops a company without one, saying how to start again", async () => {
    const lic = await companyLicence(db({}), "t1");
    expect(lic).toMatchObject({ ok: false, problem: "none" });
    if (!lic.ok) expect(licenceRefusal(lic).error).toMatch(/activates one under License.*neither detected nor recognised/);
  });

  it("checks the stored key itself, and reads it again only after a while", async () => {
    const store = db({ key: v.issue(payload({ features: { maxCameras: 3 } })) });
    expect(await companyLicence(store, "t1", { publicKey: v.publicKey })).toMatchObject({ ok: true, trial: false, maxCameras: 3 });
    const after = reads;
    await companyLicence(store, "t1", { publicKey: v.publicKey });
    expect(reads).toBe(after);
    await companyLicence(store, "t1", { publicKey: v.publicKey, fresh: true });
    expect(reads).toBeGreaterThan(after);
  });

  it("does not take a key someone wrote into the database by hand", async () => {
    const lic = await companyLicence(db({ key: vendor().issue(payload()) }), "t1", { publicKey: v.publicKey });
    expect(lic).toMatchObject({ ok: false, problem: "signature" });
  });
});

describe("the generator on the vendor's computer", () => {
  const script = resolve(__dirname, "../../scripts/generate-license.mjs");
  const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("signs with a key file as the earlier generator made it, and the server takes the licence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ayx-lic-"));
    const v = vendor();
    const keys = join(dir, "keys.json");
    const secret = b64url(v.kp.secretKey);
    writeFileSync(keys, JSON.stringify({ publicKey: v.publicKey, secretKey: secret }));

    const out = run(["--keys", keys, "--customer", "Microtech BD", "--cameras", "8", "--days", "30"]);
    expect(out.status).toBe(0);
    const key = out.stdout.trim();
    const r = await checkLicenseKey(key, { publicKey: v.publicKey });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.maxCameras).toBe(8);
      expect(r.payload.customerName).toBe("Microtech BD");
    }
    // The private key shows nowhere.
    const seed = b64url(v.kp.secretKey.subarray(0, 32));
    for (const text of [out.stdout, out.stderr]) {
      expect(text).not.toContain(secret.slice(0, 12));
      expect(text).not.toContain(seed.slice(0, 12));
    }
    expect(run(["--keys", keys, "--verify", key]).status).toBe(0);
    expect(run(["--keys", keys, "--public-key"]).stdout.trim()).toBe(v.publicKey);
    // For one server only.
    const server = await serverIdFrom("mil's secret");
    const boundKey = run(["--keys", keys, "--cameras", "4", "--days", "30", "--server", server.toLowerCase()]).stdout.trim();
    expect((await checkLicenseKey(boundKey, { publicKey: v.publicKey, serverId: server })).ok).toBe(true);
    expect((await checkLicenseKey(boundKey, { publicKey: v.publicKey, serverId: await serverIdFrom("other") })).ok).toBe(false);
    expect(run(["--keys", keys, "--cameras", "4", "--days", "30", "--server", "not-an-id"]).status).toBe(1);
  });

  it("makes a key file once, for its owner only, and never replaces it", () => {
    const dir = mkdtempSync(join(tmpdir(), "ayx-lic-"));
    const keys = join(dir, "keys.json");
    const made = run(["--keys", keys, "--keygen"]);
    expect(made.status).toBe(0);
    expect(statSync(keys).mode & 0o777).toBe(0o600);
    const before = readFileSync(keys, "utf8");
    expect(made.stdout.trim()).toBe(JSON.parse(before).publicKey);
    expect(made.stdout + made.stderr).not.toContain(JSON.parse(before).secretKey.slice(0, 12));
    const again = run(["--keys", keys, "--keygen"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/already exists/);
    expect(readFileSync(keys, "utf8")).toBe(before);
  });

  it("warns when other users of the computer can read the signing key", () => {
    const dir = mkdtempSync(join(tmpdir(), "ayx-lic-"));
    const keys = join(dir, "keys.json");
    execFileSync(process.execPath, [script, "--keys", keys, "--keygen"], { stdio: "ignore" });
    expect(run(["--keys", keys, "--public-key"]).stderr).not.toMatch(/Warning/);
    chmodSync(keys, 0o644);
    const loose = run(["--keys", keys, "--public-key"]);
    expect(loose.status).toBe(0);
    expect(loose.stderr).toMatch(/other users of this computer can read .*\(mode 644\).*chmod 600/);
    expect(loose.stderr).not.toContain(JSON.parse(readFileSync(keys, "utf8")).secretKey.slice(0, 12));
  });

  it("asks for company, machine (or an earlier server ID), cameras and days, again until each is right", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ayx-lic-"));
    const keys = join(dir, "keys.json");
    execFileSync(process.execPath, [script, "--keys", keys, "--keygen"], { stdio: "ignore" });
    const server = await serverIdFrom("mil's secret");
    const out = spawnSync(process.execPath, [script, "--keys", keys, "--ask"], {
      encoding: "utf8",
      input: `Microtech BD\nnot-an-id\n${server}\nforty\n48\n3650\n`,
    });
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("Company name: ");
    expect(out.stderr).toContain("Machine code (from the License page; Enter for any server): ");
    expect(out.stderr).toMatch(/Server ID looks like XXXXX-XXXXX-XXXXX-XXXXX.*try again/);
    expect(out.stderr).toMatch(/number of cameras is a whole number.*try again/);
    expect(out.stderr).toMatch(/Licence ID \(for your records; it is not the key\)/);
    const publicKey = spawnSync(process.execPath, [script, "--keys", keys, "--public-key"], { encoding: "utf8" }).stdout.trim();
    const r = await checkLicenseKey(out.stdout.trim(), { publicKey, serverId: server });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.maxCameras).toBe(48);
      expect(r.payload.customerName).toBe("Microtech BD");
      expect(Math.round((Date.parse(r.expiresAt) - Date.now()) / 86_400_000)).toBe(3650);
    }
  });

  it("asks for the cameras and the length, and checks them", () => {
    const dir = mkdtempSync(join(tmpdir(), "ayx-lic-"));
    const keys = join(dir, "keys.json");
    execFileSync(process.execPath, [script, "--keys", keys, "--keygen"], { stdio: "ignore" });
    expect(run(["--keys", keys, "--days", "30"]).stderr).toMatch(/--cameras/);
    expect(run(["--keys", keys, "--cameras", "4"]).stderr).toMatch(/--days N, or --expires/);
    expect(run(["--keys", keys, "--cameras", "-1", "--days", "3"]).status).toBe(1);
    expect(run(["--keys", keys, "--cameras", "4", "--expires", "2020-01-01"]).status).toBe(1);
    expect(run(["--keys", keys, "--cameras", "4", "--expires", "2099-12-31"]).status).toBe(0);
  });
});
