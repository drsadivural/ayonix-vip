/**
 * The server's installer (deploy/tencent/installer/installer.ts): what it runs
 * on a device over SSH to add it, update it or remove its agent, and that the
 * password and key never reach a command line or the job's log.
 */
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
  readPrecheck,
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
