/**
 * Licences bound to one machine (version 2), the licence's clock, and a
 * customer's own server (supabase/functions/_shared/license.ts). The engine's
 * side, which reads the machine and keeps the clock, is
 * inference-server/tests/test_licence.py.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import nacl from "tweetnacl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkLicenseKey, companyLicence, engineLicence, forgetLicence, machineBound, type EngineLicence, type EngineVerdict,
} from "../../supabase/functions/_shared/license";

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const DAY = 86_400_000;

function vendor() {
  const kp = nacl.sign.keyPair();
  const issue = (payload: Record<string, unknown>) => {
    const bytes = new Uint8Array(Buffer.from(JSON.stringify(payload), "utf8"));
    return `${b64url(bytes)}.${b64url(nacl.sign.detached(bytes, kp.secretKey))}`;
  };
  return { publicKey: b64url(kp.publicKey), issue };
}
const v = vendor();
const inDays = (d: number) => new Date(Date.now() + d * DAY).toISOString();
const PARTS: [string, string][] = [["uuid", "0123456789abcdef"], ["disk", "fedcba9876543210"], ["cpu", "00112233445566ff"]];
const v2 = (over: Record<string, unknown> = {}) => ({
  v: 2, licenseId: "lic-2", customerName: "Example Ltd", product: "FRS", edition: "Enterprise",
  issuedUtc: new Date().toISOString(), expiryUtc: inDays(30), machine: { v: 2, platform: "linux", parts: PARTS },
  features: { maxCameras: 8 }, ...over,
});

describe("a licence for one machine", () => {
  it("is a version 2 key with the machine's hashes", async () => {
    const r = await checkLicenseKey(v.issue(v2()), { publicKey: v.publicKey });
    expect(r.ok).toBe(true);
    expect(machineBound(v2() as never)).toBe(true);
    expect(machineBound({ ...v2(), v: 1 } as never)).toBe(false);
    expect(machineBound({ ...v2(), machine: { parts: [] } } as never)).toBe(false);
  });

  it("is not held to an earlier key's server ID", async () => {
    const key = v.issue(v2({ machineBinding: { enabled: true, machineId: "AAAAA-BBBBB-CCCCC-DDDDD" } }));
    expect((await checkLicenseKey(key, { publicKey: v.publicKey, serverId: "11111-22222-33333-44444" })).ok).toBe(true);
  });

  it("expires by the licence's clock as well as the date", async () => {
    const key = v.issue(v2({ expiryUtc: inDays(1) }));
    expect((await checkLicenseKey(key, { publicKey: v.publicKey })).ok).toBe(true);
    // The server has been seen two days from now: setting the date back gains nothing.
    const r = await checkLicenseKey(key, { publicKey: v.publicKey, trustedNow: new Date(Date.now() + 2 * DAY) });
    expect(r).toMatchObject({ ok: false, problem: "expired" });
  });

  it("takes a clock reset only where one is expected", async () => {
    const reset = v.issue({ type: "clock-reset", licenseId: "r-1", product: "FRS", machine: { v: 2, parts: PARTS },
      resetFrom: inDays(400), resetTo: new Date().toISOString(), expiryUtc: inDays(7) });
    expect(await checkLicenseKey(reset, { publicKey: v.publicKey })).toMatchObject({ ok: false, problem: "malformed" });
    expect((await checkLicenseKey(reset, { publicKey: v.publicKey, allowReset: true })).ok).toBe(true);
  });

  it("on a customer's own server, the vendor's key cannot be replaced", async () => {
    const key = v.issue(v2());
    expect((await checkLicenseKey(key, { publicKey: v.publicKey, strict: false })).ok).toBe(true);
    expect(await checkLicenseKey(key, { publicKey: v.publicKey, strict: true })).toMatchObject({ ok: false, problem: "signature" });
  });
});

/** A database stand-in: the company's row, its key, and the licence's clock. */
function db(opts: { trial?: boolean; key?: string | null; mark?: string | null } = {}) {
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === "licence_clock_mark") return { data: opts.mark ?? null, error: null };
    if (fn === "licence_clock_observe") return { data: args?.p_at ?? null, error: null };
    return { data: null, error: null };
  });
  const row = (table: string) => {
    if (table === "tenants") return { is_trial: !!opts.trial };
    if (table === "tenant_licenses") return opts.key ? { license_key: opts.key } : null;
    return null;
  };
  return {
    rpc,
    from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row(table) }) }) }) }),
  };
}

function engineSaying(verdict: EngineVerdict | null): EngineLicence & { check: ReturnType<typeof vi.fn> } {
  return {
    check: vi.fn(async () => verdict),
    machine: async () => null,
    clock: async () => null,
    reset: async () => null,
  };
}

const okVerdict: EngineVerdict = {
  ok: true, problem: null, error: null,
  machine: { ok: true, score: 5, total: 5, need: 3, matched: ["cpu", "disk", "uuid"], missing: [] },
  clock: { trusted: inDays(0.5), behind: 0, ahead: false, problem: null },
};

describe("a company's licence on this server", () => {
  beforeEach(() => forgetLicence());

  it("is the engine's to judge on this machine, and its clock is kept in the database too", async () => {
    const key = v.issue(v2());
    const sb = db({ key });
    const engine = engineSaying(okVerdict);
    const lic = await companyLicence(sb, "t1", { publicKey: v.publicKey, engine, fresh: true });
    // The key itself comes back: the functions send it to the engine with each face.
    expect(lic).toMatchObject({ ok: true, checked: true, machine: okVerdict.machine, key });
    expect(engine.check).toHaveBeenCalledWith(key, null);
    expect(sb.rpc).toHaveBeenCalledWith("licence_clock_observe", { p_at: okVerdict.clock!.trusted });
  });

  it("is refused for another machine, with how much of it matched", async () => {
    const machine = { ok: false, score: 1, total: 5, need: 3, matched: ["cpu"], missing: ["disk", "uuid"] };
    const engine = engineSaying({ ok: false, problem: "machine", error: "This licence is for another machine.", machine, clock: null });
    const lic = await companyLicence(db({ key: v.issue(v2()) }), "t1", { publicKey: v.publicKey, engine, fresh: true });
    expect(lic).toMatchObject({ ok: false, problem: "machine", error: "This licence is for another machine.", machine });
  });

  it("is refused while the clock is set back, until it is right", async () => {
    const clock = { trusted: inDays(0), behind: 60 * DAY / 1000, ahead: false, problem: "clock" };
    const engine = engineSaying({ ok: false, problem: "clock", error: "Set the correct date and time.", machine: null, clock });
    const lic = await companyLicence(db({ key: v.issue(v2()) }), "t1", { publicKey: v.publicKey, engine, fresh: true });
    expect(lic).toMatchObject({ ok: false, problem: "clock", clock });
  });

  it("stands on its own key while the engine does not answer (which then refuses to work by itself)", async () => {
    const engine = engineSaying(null);
    const lic = await companyLicence(db({ key: v.issue(v2()) }), "t1", { publicKey: v.publicKey, engine, fresh: true });
    expect(lic).toMatchObject({ ok: true, checked: false });
  });

  it("is judged by the database's clock when the engine is not asked", async () => {
    const key = v.issue(v2({ expiryUtc: inDays(1) }));
    const lic = await companyLicence(db({ key, mark: inDays(3) }), "t1", { publicKey: v.publicKey, fresh: true });
    expect(lic).toMatchObject({ ok: false, problem: "expired" });
  });

  it("has no free test on a customer's own server", async () => {
    const trial = await companyLicence(db({ trial: true }), "t1", { publicKey: v.publicKey, fresh: true, strict: false });
    expect(trial).toMatchObject({ ok: true, trial: true });
    forgetLicence();
    const strict = await companyLicence(db({ trial: true }), "t1", { publicKey: v.publicKey, fresh: true, strict: true });
    expect(strict).toMatchObject({ ok: false, problem: "none" });
  });
});

describe("asking the engine", () => {
  const verdictReply = () => new Response(JSON.stringify(okVerdict), { status: 200, headers: { "Content-Type": "application/json" } });

  it("checks a key once a minute at most, with the server's token", async () => {
    const fetcher = vi.fn(async () => verdictReply());
    const e = engineLicence("http://engine:8100/", "tok", fetcher as unknown as typeof fetch);
    expect(await e.check("key-1", "2026-12-21T10:00:00Z")).toEqual(okVerdict);
    await e.check("key-1");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://engine:8100/licence/check");
    expect((init.headers as Record<string, string>)["X-Ayonix-Token"]).toBe("tok");
    expect(JSON.parse(String(init.body))).toEqual({ key: "key-1", witness: "2026-12-21T10:00:00Z" });
  });

  it("says nothing for an engine that does not check licences, or does not answer", async () => {
    const old = engineLicence("http://engine:8100", null, (async () => new Response("Not Found", { status: 404 })) as typeof fetch);
    expect(await old.check("k")).toBeNull();
    expect(await old.machine()).toBeNull();
    const away = engineLicence("http://engine:8100", null, (async () => { throw new TypeError("connection refused"); }) as typeof fetch);
    expect(await away.check("k")).toBeNull();
    expect(await engineLicence(undefined, null).check("k")).toBeNull();
  });

  it("asks again after a clock reset", async () => {
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith("/clock-reset") ? new Response(JSON.stringify({ ok: true, message: "back", trusted: null })) : verdictReply());
    const e = engineLicence("http://engine:8100", null, fetcher as unknown as typeof fetch);
    await e.check("key-1");
    await e.reset("reset-key");
    await e.check("key-1");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe("the generator, for one machine", () => {
  // Made by the engine's own encoder (inference-server/app/licence.py) for a
  // made-up Linux machine: the generator must read it the same way.
  const CODE = "FRS2-AgEIASUvrty_LlCzAncd1Hb7Jm-2A2lNGs4eydOOBdx-jUdzBoeRBRqk5C4wE6l1Bq7B_yaaY697B_p5G-R1Iho8CB0cAHzfm_HHcyLnFA";
  const ENGINE_PARTS = [["uuid", "252faedcbf2e50b3"], ["board", "771dd476fb266fb6"], ["serial", "694d1ace1ec9d38e"],
    ["disk", "dc7e8d4773068791"], ["disk", "1aa4e42e3013a975"], ["nic", "aec1ff269a63af7b"], ["os", "fa791be475221a3c"],
    ["cpu", "1d1c007cdf9bf1c7"]];
  const TOO_LITTLE = "FRS2-AgMBCGnVWo3lO3CvMKIi-Q";
  const script = resolve(__dirname, "../../scripts/generate-license.mjs");
  const run = (args: string[], input?: string) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input });
  const keyFile = () => {
    const dir = mkdtempSync(join(tmpdir(), "ayx-lic2-"));
    const keys = join(dir, "keys.json");
    execFileSync(process.execPath, [script, "--keys", keys, "--keygen"], { stdio: "ignore" });
    const publicKey = run(["--keys", keys, "--public-key"]).stdout.trim();
    return { keys, publicKey };
  };
  const payloadOf = (key: string) => JSON.parse(Buffer.from(key.split(".")[0], "base64url").toString("utf8"));

  it("binds a licence to the machine its code names, hash for hash", async () => {
    const { keys, publicKey } = keyFile();
    const out = run(["--keys", keys, "--customer", "Example Ltd", "--machine", CODE, "--cameras", "12", "--days", "365"]);
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("Machine:  Linux, 7 identifiers");
    const key = out.stdout.trim();
    const p = payloadOf(key);
    expect(p).toMatchObject({ v: 2, product: "FRS", machine: { v: 2, platform: "linux", parts: ENGINE_PARTS } });
    expect(p.machineBinding).toBeUndefined();
    expect((await checkLicenseKey(key, { publicKey })).ok).toBe(true);
    const verified = run(["--keys", keys, "--verify", key]);
    expect(verified.status).toBe(0);
    expect(verified.stderr).toContain("Machine: Linux, 7 identifiers");
    // A share of its own for how much must match.
    expect(payloadOf(run(["--keys", keys, "--machine", CODE, "--cameras", "1", "--days", "5", "--need", "0.8"]).stdout.trim()).machine.need).toBe(0.8);
    expect(run(["--keys", keys, "--machine", CODE, "--cameras", "1", "--days", "5", "--need", "2"]).status).toBe(1);
  });

  it("refuses a code that is mistyped, cut short, or names too little of the machine", () => {
    const { keys } = keyFile();
    const typo = CODE.slice(0, 30) + (CODE[30] === "x" ? "y" : "x") + CODE.slice(31);
    const bad = run(["--keys", keys, "--machine", typo, "--cameras", "1", "--days", "5"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/mistyped: copy all of it/);
    expect(run(["--keys", keys, "--machine", CODE.slice(0, 40), "--cameras", "1", "--days", "5"]).status).toBe(1);
    expect(run(["--keys", keys, "--machine", CODE, "--server", "AB12C-DE34F-0A1B2-C3D4E", "--cameras", "1", "--days", "5"]).status).toBe(1);
    const little = run(["--keys", keys, "--machine", TOO_LITTLE, "--cameras", "1", "--days", "5"]);
    expect(little.status).toBe(1);
    expect(little.stderr).toMatch(/too little of its hardware/);
    expect(run(["--keys", keys, "--machine", TOO_LITTLE, "--cameras", "1", "--days", "5", "--force"]).status).toBe(0);
  });

  it("asks for the machine code, and takes it pasted over two lines' worth of spaces", async () => {
    const { keys, publicKey } = keyFile();
    const out = run(["--keys", keys, "--ask"], `Example Ltd\nFRS2-nonsense\n  ${CODE}  \n4\n30\n`);
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("Machine code (from the License page; Enter for any server): ");
    expect(out.stderr).toMatch(/machine code is incomplete: copy all of it: try again/);
    expect(payloadOf(out.stdout.trim()).machine.parts).toEqual(ENGINE_PARTS);
    expect((await checkLicenseKey(out.stdout.trim(), { publicKey })).ok).toBe(true);
  });

  it("makes a clock reset from a clock code: that machine, from that mark, back to now", async () => {
    const { keys, publicKey } = keyFile();
    const mark = Date.now() / 1000 + 400 * 86_400;
    const clockCode = `FRSC-${Buffer.from(JSON.stringify({ m: CODE, h: mark })).toString("base64url")}`;
    const out = run(["--keys", keys, "--clock-reset", clockCode]);
    expect(out.status).toBe(0);
    const key = out.stdout.trim();
    const p = payloadOf(key);
    expect(p).toMatchObject({ type: "clock-reset", product: "FRS", machine: { parts: ENGINE_PARTS } });
    expect(Date.parse(p.resetFrom)).toBe(Math.floor(mark * 1000));
    expect(Math.abs(Date.parse(p.resetTo) - Date.now())).toBeLessThan(60_000);
    expect(Math.round((Date.parse(p.expiryUtc) - Date.now()) / 86_400_000)).toBe(7);
    expect((await checkLicenseKey(key, { publicKey, allowReset: true })).ok).toBe(true);
    expect(run(["--keys", keys, "--verify", key]).stderr).toContain("Clock reset");
    // A mark that is not ahead needs no reset: the clock is behind, and is set right instead.
    const behind = `FRSC-${Buffer.from(JSON.stringify({ m: CODE, h: Date.now() / 1000 - 3600 })).toString("base64url")}`;
    expect(run(["--keys", keys, "--clock-reset", behind]).stderr).toMatch(/needs no reset/);
    expect(run(["--keys", keys, "--clock-reset", "FRSC-garbage"]).status).toBe(1);
  });
});

describe("the vendor's public key", () => {
  it("is the same in the functions and in the engine", async () => {
    const { readFileSync } = await import("node:fs");
    const { LICENSE_PUBLIC_KEY } = await import("../../supabase/functions/_shared/license");
    const engine = readFileSync(resolve(__dirname, "../../inference-server/app/licence.py"), "utf8");
    expect(engine).toContain(`LICENSE_PUBLIC_KEY = "${LICENSE_PUBLIC_KEY}"`);
  });

  it("is never replaced by a signing key file in the repository", async () => {
    const { execFileSync: run } = await import("node:child_process");
    const tracked = run("git", ["ls-files"], { cwd: resolve(__dirname, "../.."), encoding: "utf8" }).split("\n");
    expect(tracked.filter((f) => /ayonix-license-keys/i.test(f))).toEqual([]);
  });
});
