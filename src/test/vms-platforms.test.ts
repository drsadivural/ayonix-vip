/**
 * Reading HikCentral, Milestone XProtect and Genetec Security Center
 * (supabase/functions/_shared/vms.ts) against simulated servers that answer
 * as each maker's documentation says, and the installer's HTTPS request
 * (deploy/tencent/installer/https.ts) against a real local TLS server with
 * a certificate of its own. No real VMS is contacted.
 */
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  hikHeaders, hikStreamUrl, namedApart, parseVmsRequest, readGenetec, readHikCentral, readMilestone, readNx, vmsBases, type Fetch,
} from "../../supabase/functions/_shared/vms.ts";
import { httpsRequest, parseAnswer, readHttpsAsk, requestBytes } from "../../deploy/tencent/installer/https";

const reply = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
/** A server: every request is kept, and answered by `on`. */
function server(on: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: Fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return on(url, init);
  };
  return { calls, fetchFn };
}
const cam = (id: string, name: string) => ({ id, name, ip: null, online: null, vendor: null, model: null });

describe("the request", () => {
  it("needs Genetec's application ID, and a plain video address", () => {
    const b = { platform: "genetec", host: "192.0.2.1", username: "u", password: "p" };
    expect(parseVmsRequest(b)).toHaveProperty("error");
    expect(parseVmsRequest({ ...b, app_id: "A", video_host: "192.0.2.2:654" })).toMatchObject({ appId: "A", videoHost: "192.0.2.2:654" });
    expect(parseVmsRequest({ ...b, app_id: "A", video_host: "x/../y@z" })).toHaveProperty("error");
  });

  it("tries https, then http, on the usual port unless one is typed", () => {
    expect(vmsBases("192.0.2.1", 4590)).toEqual(["https://192.0.2.1:4590", "http://192.0.2.1:4590"]);
    expect(vmsBases("vms.local:81", null)).toEqual(["https://vms.local:81", "http://vms.local:81"]);
    expect(vmsBases("http://vms.local/x/", null)).toEqual(["http://vms.local"]);
  });

  it("keeps two cameras of one name apart", () => {
    expect(namedApart([cam("1", "Door"), cam("2", "Door"), cam("3", "Hall")]).map((c) => c.name)).toEqual(["Door", "Door (2)", "Hall"]);
  });
});

describe("Nx Witness", () => {
  it("knows version 6's answer to a username it does not have as a refused login", async () => {
    const s = server(() => reply({ error: "4", errorId: "notFound", errorString: "User not found." }, 404));
    await expect(readNx("192.0.2.4", "nobody", "x", s.fetchFn)).rejects.toThrow("refused the username or password");
    await expect(readNx("192.0.2.4", "nobody", "x", server(() => reply("<html>", 404)).fetchFn)).rejects.toThrow("answered 404");
  });
});

describe("HikCentral Professional", () => {
  it("signs a request with the partner secret", async () => {
    const path = "/artemis/api/resource/v1/cameras";
    const got = await hikHeaders(path, "KEY", "SECRET", "admin", 1700000000000, "n-1");
    const toSign = `POST\napplication/json\napplication/json;charset=UTF-8\nx-ca-key:KEY\nx-ca-nonce:n-1\nx-ca-timestamp:1700000000000\n${path}`;
    expect(got["X-Ca-Signature"]).toBe(createHmac("sha256", "SECRET").update(toSign).digest("base64"));
    expect(JSON.stringify(got)).not.toContain("SECRET");
  });

  it("lists the cameras page by page and asks for each one's RTSP address", async () => {
    const all = Array.from({ length: 501 }, (_, i) => ({ cameraIndexCode: String(i + 1), cameraName: `Cam ${i + 1}`, status: i === 0 ? 2 : 1 }));
    const s = server((url, init) => {
      const b = JSON.parse(String(init.body));
      if (url.endsWith("/previewURLs")) return reply({ code: "0", msg: "Success", data: { url: `rtsp://127.0.0.1:655/EUrl/T${b.cameraIndexCode}` } });
      return reply({ code: "0", data: { total: 501, list: all.slice((b.pageNo - 1) * b.pageSize, b.pageNo * b.pageSize) } });
    });
    const read = await readHikCentral("192.0.2.5", "K", "S", "", s.fetchFn);
    expect(read.cameras).toHaveLength(501);
    expect(read.cameras[0]).toMatchObject({ id: "1", online: false });
    expect(await read.stream(read.cameras[1])).toBe("rtsp://192.0.2.5:655/EUrl/T2");
    expect(JSON.parse(String(s.calls.at(-1)!.init.body))).toMatchObject({ cameraIndexCode: "2", protocol: "rtsp_s" });
    expect(read.streamLogin).toBe(false);
  });

  it("passes by another web server on the usual ports, and says when OpenAPI is off", async () => {
    const s = server((url) => (url.startsWith("http://192.0.2.5:8080/") ? reply({ code: "0", data: { total: 0, list: [] } }) : reply("<html>IIS</html>", 500)));
    expect((await readHikCentral("192.0.2.5", "K", "S", "", s.fetchFn)).base).toBe("http://192.0.2.5:8080");
    await expect(readHikCentral("192.0.2.5", "K", "S", "", server(() => reply("<html>404</html>", 404)).fetchFn)).rejects.toThrow("OpenAPI does not answer");
    await expect(readHikCentral("192.0.2.5", "K", "S", "", server(() => reply({ code: "0x1", msg: "Invalid signature" }, 401)).fetchFn)).rejects.toThrow("refused the partner key or secret");
  });

  it("reads the address without its prefix, and nothing but RTSP", () => {
    expect(hikStreamUrl("[sms:preview]rtsp://192.0.2.9:554/a", "https://192.0.2.5")).toBe("rtsp://192.0.2.9:554/a");
    expect(hikStreamUrl("ws://192.0.2.9/a", "https://192.0.2.5")).toBeNull();
  });
});

describe("Milestone XProtect", () => {
  const xp = (url: string) =>
    url.endsWith("/connect/token") ? reply({ access_token: "T" }) : reply({ array: [{ id: "{aa-1}", displayName: "Gate", enabled: true }, { id: "bb-2", name: "Off", enabled: false }] });

  it("signs a basic user in and streams from the Open Network Bridge", async () => {
    const s = server(xp);
    const read = await readMilestone("192.0.2.6", "op", "p@ss", "", s.fetchFn);
    expect(s.calls[0].url).toBe("https://192.0.2.6/API/IDP/connect/token");
    expect(String(s.calls[0].init.body)).toBe("grant_type=password&username=op&password=p%40ss&client_id=GrantValidatorClient");
    expect((s.calls[1].init.headers as Record<string, string>).Authorization).toBe("Bearer T");
    expect(read.cameras.map((c) => c.name)).toEqual(["Gate"]);
    expect(await read.stream(read.cameras[0])).toBe("rtsp://op:p%40ss@192.0.2.6:554/live/aa-1");
    const other = await readMilestone("192.0.2.6", "op", "p", "192.0.2.7:8554", server(xp).fetchFn);
    expect(await other.stream(other.cameras[0])).toBe("rtsp://op:p@192.0.2.7:8554/live/aa-1");
  });

  it("says a refused login, and a server that is not XProtect", async () => {
    await expect(readMilestone("192.0.2.6", "op", "x", "", server(() => reply({ error: "invalid_grant" }, 400)).fetchFn)).rejects.toThrow("refused the username or password");
    await expect(readMilestone("192.0.2.6", "op", "x", "", server(() => reply("<html/>", 500)).fetchFn)).rejects.toThrow("No XProtect sign-in");
  });
});

describe("Genetec Security Center", () => {
  const A = "11111111-1111-1111-1111-111111111111";
  const B = "22222222-2222-2222-2222-222222222222";
  const ok = (Result: unknown, Status = "Ok") => reply({ Rsp: { Status, Result } });
  const sc = (gateway: boolean) => (url: string) => {
    if (url.endsWith("/WebSdk/")) return ok(undefined);
    if (url.includes("EntityTypes@Camera,Page=1,")) return ok([{ Guid: A, Name: "Dock" }, { Guid: B }], "TooManyResults");
    if (url.includes("EntityTypes@Camera,Page=2,")) return ok([{ Guid: B }]);
    if (url.includes("EntityTypeFilter.Add(Role,Fg==)")) return ok(gateway ? [{ Guid: "99999999-9999-9999-9999-999999999999" }] : []);
    if (url.includes("ListenPort")) return ok({ ListenPort: 1654, UseRtsps: false });
    if (url.includes(B)) return ok({ Name: "Yard", IsOnline: false });
    return ok({ Name: "Dock", IsOnline: true });
  };

  it("signs in with the application ID, reads every page and the Media Gateway's port", async () => {
    const s = server(sc(true));
    const read = await readGenetec("192.0.2.7", "sdk", "pw", "APP", "", s.fetchFn);
    expect(atob((s.calls[0].init.headers as Record<string, string>).Authorization.slice(6))).toBe("sdk;APP:pw");
    expect(read.cameras.map((c) => [c.id, c.name, c.online])).toEqual([[A, "Dock", true], [B, "Yard", false]]);
    expect(await read.stream(read.cameras[0])).toBe(`rtsp://sdk:pw@192.0.2.7:1654/${A}/live`);
    expect(read.note).toBeUndefined();
  });

  it("says when there is no Media Gateway role, and a refused login", async () => {
    expect((await readGenetec("192.0.2.7", "sdk", "pw", "APP", "", server(sc(false)).fetchFn)).note).toContain("No Media Gateway role");
    await expect(readGenetec("192.0.2.7", "sdk", "pw", "APP", "", server(() => reply("", 403)).fetchFn)).rejects.toThrow("refused the login");
  });
});

describe("the installer's HTTPS request", () => {
  it("asks only https, of another machine, with one-line headers", () => {
    expect(readHttpsAsk({ url: "http://192.0.2.5/" })).toHaveProperty("error");
    expect(readHttpsAsk({ url: "https://127.0.0.1/" })).toHaveProperty("error");
    expect(readHttpsAsk({ url: "https://192.0.2.5/", headers: { "X-A": "1\r\nHost: b" } })).toHaveProperty("error");
    const ask = readHttpsAsk({ url: "https://192.0.2.5:7001/a?q=E@C,P=1", method: "POST", headers: { "X-A": "1", Host: "evil" }, body: "é" });
    if ("error" in ask) throw new Error(ask.error);
    expect(requestBytes(ask).toString("utf8")).toBe("POST /a?q=E@C,P=1 HTTP/1.1\r\nHost: 192.0.2.5:7001\r\nConnection: close\r\nX-A: 1\r\nContent-Length: 2\r\n\r\né");
  });

  it("reads answers with a length, in chunks, or until the end", () => {
    const b = (s: string) => Buffer.from(s);
    expect(parseAnswer(b("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nh"), false)).toBeNull();
    expect(parseAnswer(b("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi"), false)).toEqual({ status: 200, body: "hi" });
    const chunked = "HTTP/1.1 401 No\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhi\r\n1;x=y\r\n!\r\n0\r\n\r\n";
    expect(parseAnswer(b(chunked), false)).toEqual({ status: 401, body: "hi!" });
    for (let n = 1; n < chunked.length - 4; n++) expect(parseAnswer(b(chunked.slice(0, n)), false)).toBeNull();
    expect(parseAnswer(b("HTTP/1.0 200 OK\r\n\r\nall"), true)).toEqual({ status: 200, body: "all" });
    expect(() => parseAnswer(b("HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nhi"), true)).toThrow("cut short");
  });

  it("talks to a server with a certificate of its own, and gives its fingerprint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vms-tls-"));
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k"), "-out", join(dir, "c"), "-days", "2", "-subj", "/CN=Nx Witness"], { stdio: "ignore" });
      const srv = https.createServer({ key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) }, (q, r) => {
        let b = "";
        q.on("data", (d) => (b += d));
        q.on("end", () => r.end(`${q.method} ${q.url} ${b} ${"x".repeat(300_000)}`));
      });
      await new Promise<void>((done) => srv.listen(0, "127.0.0.1", done));
      const got = await httpsRequest({ host: "127.0.0.1", port: (srv.address() as AddressInfo).port, path: "/rest?a=1", method: "POST", headers: {}, body: "hello" });
      expect(got.status).toBe(200);
      expect(got.body.startsWith("POST /rest?a=1 hello x")).toBe(true);
      expect(got.body.length).toBeGreaterThan(300_000);
      expect(got.certificate).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      srv.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
