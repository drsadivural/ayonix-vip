/**
 * The server's installer (deploy/tencent/installer/installer.ts): what it runs
 * on a device over SSH to add it, update it or remove its agent, and that the
 * password and key never reach a command line or the job's log.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  checkHost,
  checkPort,
  checkUser,
  connectionError,
  fingerprint,
  installScript,
  jobIdFrom,
  LogBook,
  reachScript,
  readPrecheck,
  readReach,
  sudoRefusal,
  uninstallScript,
  type DeviceFacts,
} from "../../deploy/tencent/installer/installer";
import { scrubSecrets } from "../../supabase/functions/_shared/edge";

const KEY = "ayx_" + "K".repeat(43);
const SHA = "ab".repeat(32);
const linux = (sudo: DeviceFacts["sudo"]): DeviceFacts => ({ os: "Linux", arch: "aarch64", root: sudo === "root", sudo });

describe("the device's address and login", () => {
  it.each(["192.168.1.50", "10.0.0.7", "100.112.54.44", "ayonixpi", "box-1.local", "[fd00::12]"])("takes %s", (h) => {
    expect(checkHost(h)).not.toBeNull();
  });

  it.each(["127.0.0.1", "localhost", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "1.2.3", "a b", "x;rm -rf /", "", 42])(
    "refuses %s",
    (h) => {
      expect(checkHost(h)).toBeNull();
    },
  );

  it("takes ports 1 to 65535, and 22 when none is given", () => {
    expect(checkPort(undefined)).toBe(22);
    expect(checkPort("2222")).toBe(2222);
    expect(checkPort(0)).toBeNull();
    expect(checkPort(70000)).toBeNull();
  });

  it("takes login names, not shell", () => {
    expect(checkUser("pi")).toBe("pi");
    expect(checkUser("ubuntu.admin")).toBe("ubuntu.admin");
    expect(checkUser("root; reboot")).toBeNull();
    expect(checkUser("$(id)")).toBeNull();
  });
});

describe("the job's id", () => {
  it("is the console's when it gives a UUID (it follows the job by it while signing in), and nothing else", () => {
    expect(jobIdFrom("0f8e6c1a-5b2d-4c3e-9a7f-1d2e3f4a5b6c")).toBe("0f8e6c1a-5b2d-4c3e-9a7f-1d2e3f4a5b6c");
    for (const bad of ["", "job-1", "0F8E6C1A-5B2D-4C3E-9A7F-1D2E3F4A5B6C", "../../jobs", "0f8e6c1a-5b2d-4c3e-9a7f-1d2e3f4a5b6c;rm", 42, null]) {
      expect(jobIdFrom(bad)).toBeNull();
    }
  });
});

describe("what the device is", () => {
  const out = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join("\n");

  it("a Raspberry Pi whose login uses sudo with its password", () => {
    expect(readPrecheck(out({ os: "Linux", arch: "aarch64", uid: "1000", curl: "yes", bash: "yes", sudo: "password" }))).toEqual(
      linux("password"),
    );
  });

  it("root needs no sudo; sudo without a password is used as such", () => {
    expect(readPrecheck(out({ os: "Linux", arch: "x86_64", uid: "0", curl: "yes", bash: "yes", sudo: "none" }))).toMatchObject({ sudo: "root", root: true });
    expect(readPrecheck(out({ os: "Darwin", arch: "arm64", uid: "501", curl: "yes", bash: "yes", sudo: "nopass" }))).toMatchObject({ os: "Darwin", sudo: "nopass" });
  });

  it("says what is missing", () => {
    expect(readPrecheck("'uname' is not recognized as an internal or external command")).toEqual({
      error: expect.stringMatching(/Windows/),
    });
    expect(readPrecheck(out({ os: "FreeBSD", arch: "amd64", uid: "1000", curl: "yes", bash: "yes", sudo: "password" }))).toEqual({
      error: expect.stringMatching(/FreeBSD/),
    });
    expect(readPrecheck(out({ os: "Linux", arch: "armv7l", uid: "1000", curl: "no", bash: "yes", sudo: "password" }))).toEqual({
      error: expect.stringMatching(/curl/),
    });
    expect(readPrecheck(out({ os: "Linux", arch: "armv7l", uid: "1000", curl: "yes", bash: "yes", sudo: "none" }))).toEqual({
      error: expect.stringMatching(/sudo/),
    });
  });

  it("explains sudo's refusals", () => {
    expect(sudoRefusal("pi is not in the sudoers file.  This incident will be reported.", "pi")).toMatch(/pi may not use sudo/);
    expect(sudoRefusal("Sorry, try again.\nsudo: 1 incorrect password attempt", "pi")).toMatch(/does not accept/);
  });
});

describe("the install it runs", () => {
  const internal = { url: "https://192.168.3.10:9443", tls: "internal" as const, ca_sha256: SHA };

  it("checks a self-signed server's certificate, then installs as root with sudo reading the password", () => {
    const script = installScript({ server: internal, key: KEY, facts: linux("password") });
    const lines = script.split("\n");
    expect(script).toContain(`curl -fsSLk --connect-timeout 15 'https://192.168.3.10:9443/edge/ca.crt' -o ayx-ca.crt`);
    expect(script).toContain(`echo '${SHA}  ayx-ca.crt' | sha256sum -c -`);
    expect(script).toContain("--cacert ayx-ca.crt 'https://192.168.3.10:9443/edge/install.sh'");
    // sudo forgets an earlier sign-in, so it always takes the password from the input.
    expect(lines.indexOf("sudo -k")).toBeGreaterThan(0);
    expect(lines.at(-1)).toBe(`sudo -S -p '' env AYX_KEY='${KEY}' AYX_URL='https://192.168.3.10:9443' AYX_CA="$AYX_DIR/ayx-ca.crt" bash ayonix-edge.sh`);
  });

  it("uses shasum on a Mac, no sudo for root, and no certificate for a public server", () => {
    expect(installScript({ server: internal, key: KEY, facts: { os: "Darwin", arch: "arm64", root: false, sudo: "nopass" } })).toContain("shasum -a 256 -c -");
    const root = installScript({ server: { url: "https://frs.example.com", tls: "public", ca_sha256: null }, key: KEY, facts: linux("root") });
    expect(root).not.toContain("sudo");
    expect(root).not.toContain("ca.crt");
    expect(root.split("\n").at(-1)).toBe(`env AYX_KEY='${KEY}' AYX_URL='https://frs.example.com' bash ayonix-edge.sh`);
  });

  it("refuses what could break out of the script", () => {
    expect(() => installScript({ server: { ...internal, url: "https://x/';reboot;'" }, key: KEY, facts: linux("root") })).toThrow();
    expect(() => installScript({ server: internal, key: "ayx_short", facts: linux("root") })).toThrow();
    expect(() => installScript({ server: { ...internal, ca_sha256: null }, key: KEY, facts: linux("root") })).toThrow(/fingerprint/);
  });

  it("says which download failed, from where, with curl's code", () => {
    const script = installScript({ server: internal, key: KEY, facts: linux("password") });
    expect(script).toContain(
      `-o ayx-ca.crt || { echo "✗ The device could not download the server's certificate from https://192.168.3.10:9443 (curl error $?)." >&2; exit 4; }`,
    );
    expect(script).toContain(`-o ayonix-edge.sh || { echo "✗ The device could not download the install script from https://192.168.3.10:9443 (curl error $?)." >&2; exit 4; }`);
  });

  it.runIf(hasCurl())("stops at the first download it cannot make, with that line (run in sh)", () => {
    // A closed port on this machine: curl is refused at once (error 7); nothing is installed.
    const script = installScript({ server: { url: "https://127.0.0.1:9", tls: "public", ca_sha256: null }, key: KEY, facts: linux("root") });
    const run = spawnSync("sh", ["-c", script], { encoding: "utf8" });
    expect(run.status).toBe(4);
    // curl's own line, then the one the job shows as its error.
    expect(run.stderr.trim().split("\n").at(-1)).toBe("✗ The device could not download the install script from https://127.0.0.1:9 (curl error 7).");
  });

  it("removes the agent with its uninstaller, or by hand on a Mac", () => {
    expect(uninstallScript(linux("password"))).toMatch(/^sudo -k; sudo -S -p '' sh -c '.*\/opt\/ayonix-gateway\/uninstall\.sh --purge/);
    expect(uninstallScript({ os: "Darwin", arch: "arm64", root: true, sudo: "root" })).toMatch(/^sh -c '.*launchctl bootout system\/com\.ayonix\.gateway/);
  });
});

describe("what the person adding it reads", () => {
  it.each([
    ["All configured authentication methods failed", /username or password is wrong/],
    ["connect ECONNREFUSED 192.168.1.50:22", /Nothing answers SSH at 192\.168\.1\.50:22/],
    ["Timed out while waiting for handshake", /does not answer on port 22/],
    ["connect EHOSTUNREACH 192.168.1.50:22", /cannot reach/],
    ["Host denied (verification failed)", /host key/],
  ])("%s", (message, words) => {
    expect(connectionError(message, "192.168.1.50", 22)).toMatch(words);
  });
});

describe("the job's log", () => {
  it("hides the password and the key, wherever they show up", () => {
    const book = new LogBook(["hunter2!", KEY]);
    book.write(`→ Installing with key ${KEY}\n`);
    book.write("[sudo] password: hunter2!\n", "err");
    expect(book.tail().join("\n")).not.toMatch(/hunter2|KKKK/);
    expect(book.step).toBe("Installing with key ***");
  });

  it("keeps a closed job's last words, and then neither more output nor its secrets", () => {
    const book = new LogBook(["hunter2!", KEY]);
    book.write("✓ Done with hunter2!");
    book.close();
    book.write("late hunter2!\n");
    book.note("late note");
    expect(book.tail()).toEqual(["✓ Done with ***"]);
    expect(JSON.stringify(book)).not.toMatch(/hunter2|KKKK/);
  });

  it("drops colours, keeps a progress bar's last state, and keeps the streams' lines apart", () => {
    const book = new LogBook([]);
    book.write("\x1b[32mok\x1b[0m\n");
    book.write("Downloading  10%\rDownloading  55%\rDownloading 100%\n");
    book.write("half from out ", "out");
    book.write("✗ Could not download agent\n", "err");
    book.write("the rest\n", "out");
    expect(book.tail()).toEqual(["ok", "Downloading 100%", "✗ Could not download agent", "half from out the rest"]);
    expect(book.lastError()).toBe("Could not download agent");
  });

  it("fingerprints a host key as OpenSSH does", async () => {
    // ssh-keygen -lf prints SHA256: and the digest in base64 without its padding.
    expect(await fingerprint(new TextEncoder().encode("abc"))).toBe("SHA256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0");
  });
});

describe("a command's parameters once the device has used them", () => {
  it("keep no passwords, and stream addresses without their login", () => {
    expect(
      scrubSecrets({
        ip: "192.168.1.64",
        username: "admin",
        password: "p",
        rtsp_url: "rtsp://admin:p@192.168.1.64:554/live",
        timeoutSec: 8,
      }),
    ).toEqual({ ip: "192.168.1.64", username: "admin", rtsp_url: "rtsp://***:***@192.168.1.64:554/live", timeoutSec: 8 });
  });
});

function hasCurl(): boolean {
  return spawnSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).status === 0;
}

describe("whether the device reaches this server", () => {
  const tailnet = "https://100.112.54.44:9443";
  const lan = "https://192.168.1.18:9443";

  it("asks for the agent's version file, with curl's code and the HTTP status on one line", () => {
    expect(reachScript({ url: `${lan}/`, tls: "internal", ca_sha256: "ab".repeat(32) })).toBe(
      `code=$(curl -sk -o /dev/null --connect-timeout 10 --max-time 20 -w '%{http_code}' 'https://192.168.1.18:9443/edge/version.json'); printf 'reach=%s %s\\n' "$?" "$code"`,
    );
    expect(() => reachScript({ url: "https://x/';reboot;'", tls: "public", ca_sha256: null })).toThrow();
  });

  it.runIf(hasCurl())("prints curl's code when nothing answers (run in sh)", () => {
    const out = execFileSync("sh", ["-c", reachScript({ url: "https://127.0.0.1:9", tls: "public", ca_sha256: null })], { encoding: "utf8" });
    expect(out).toBe("reach=7 000\n");
  });

  it("passes a device that reaches it", () => {
    expect(readReach("reach=0 200\n", "192.168.1.79", lan)).toBeNull();
  });

  it("says a Tailscale address is out of the device's reach, and what to do", () => {
    const why = readReach("reach=28 000", "192.168.1.79", tailnet);
    expect(why).toMatch(/^The device at 192\.168\.1\.79 cannot reach this server at https:\/\/100\.112\.54\.44:9443: nothing answered within 10 seconds\./);
    expect(why).toContain("That is a Tailscale address");
    expect(why).toContain("--site set to its address on the device's network");
    expect(why).toContain("install Tailscale on the device");
  });

  it("says a refused or unknown address in words, with the general advice", () => {
    const refused = readReach("reach=7 000", "10.0.0.5", lan);
    expect(refused).toContain("cannot connect to this server at https://192.168.1.18:9443: the connection was refused, or there is no route to it.");
    expect(refused).toContain("needs a route there");
    expect(refused).not.toContain("Tailscale");
    expect(readReach("reach=6 000", "10.0.0.5", "https://frs.example.com")).toMatch(/^The device at 10\.0\.0\.5 cannot look up the name in https:\/\/frs\.example\.com\./);
    expect(readReach("reach=52 000", "10.0.0.5", lan)).toContain("(curl error 52)");
  });

  it("tells another web server, or a failed secure connection, from no route", () => {
    expect(readReach("reach=0 404", "10.0.0.5", lan)).toBe(
      "https://192.168.1.18:9443 answered the device at 10.0.0.5 with HTTP 404, not as this server does: is that address this server?",
    );
    const tls = readReach("reach=35 000", "10.0.0.5", lan);
    expect(tls).toContain("could not open a secure connection there (curl error 35)");
    expect(tls).not.toContain("needs a route");
  });

  it("leaves the install to report when the check printed nothing it can read", () => {
    expect(readReach("", "10.0.0.5", lan)).toBeNull();
    expect(readReach("sh: curl: not found", "10.0.0.5", lan)).toBeNull();
  });

  it("does not take other 100.x addresses for Tailscale's", () => {
    expect(readReach("reach=28 000", "10.0.0.5", "https://100.20.1.1")).not.toContain("Tailscale");
    expect(readReach("reach=28 000", "10.0.0.5", "https://100.127.255.1")).toContain("Tailscale");
  });
});
