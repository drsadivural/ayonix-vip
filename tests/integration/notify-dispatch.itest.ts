/**
 * Waking the notification sender (20270102100000_notify_dispatch.sql): the
 * database calls the address it was given, with a key only it knows, when a
 * message is queued, and not when nothing is due.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { makeCompany, must, service, type Company } from "./stack";

const psql = (sql: string) =>
  execFileSync("scripts/dev-stack/stack.sh", ["psql", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
/** The address at which the database's container reaches this machine. */
const hostFromDb = () =>
  execFileSync("docker", ["network", "inspect", "frsdev_default", "-f", "{{(index .IPAM.Config 0).Gateway}}"], { encoding: "utf8" }).trim();

interface Call { key: string; body: string }
let server: Server;
let calls: Call[] = [];
let url = "";
let c: Company;
let hook = "";

const waitForCalls = async (n: number, ms = 8000) => {
  const until = Date.now() + ms;
  while (calls.length < n && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  return calls.length;
};
const testMessage = () => must(c.admin.client.rpc("notification_channel_test", { p_channel: hook })) as Promise<string>;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      calls.push({ key: String(req.headers["x-dispatch-key"] ?? ""), body });
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
  url = `http://${hostFromDb()}:${(server.address() as { port: number }).port}/notify-dispatch`;
  c = await makeCompany("kick");
  hook = (await must(c.admin.client.rpc("notification_channel_save", {
    p_tenant: c.tenantId, p_id: null, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/x" },
  }))) as string;
  // Nothing else may be waiting, or it would wake the sender too.
  psql("update public.notification_outbox set status = 'skipped' where status in ('pending', 'failed', 'sending')");
});

afterAll(async () => {
  await service.rpc("notify_dispatch_configure", { p_url: null });
  await new Promise((r) => server.close(r));
});

describe("waking the sender", () => {
  it("does nothing until it is told where the sender is", async () => {
    await must(service.rpc("notify_dispatch_configure", { p_url: null }));
    await testMessage();
    expect(await must(service.rpc("outbox_kick"))).toBe(false);
    const status = (await must(c.admin.client.rpc("notification_delivery_status", { p_tenant: c.tenantId }))) as Record<string, unknown>;
    expect(status).toMatchObject({ sender_configured: false, waiting: 1, held: 0 });
    expect(JSON.stringify(status)).not.toMatch(/key|url/);
  });

  it("calls it when a message is queued, with a key only the database knows", async () => {
    await must(service.rpc("notify_dispatch_configure", { p_url: url }));
    calls = [];
    await testMessage();
    expect(await waitForCalls(1)).toBeGreaterThanOrEqual(1);
    const { key } = calls[0];
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await must(service.rpc("outbox_kick_check", { p_key: key }))).toBe(true);
    expect(await must(service.rpc("outbox_kick_check", { p_key: key.replace(/.$/, key.endsWith("0") ? "1" : "0") }))).toBe(false);
    expect(await must(service.rpc("outbox_kick_check", { p_key: "" }))).toBe(false);
    const status = (await must(c.admin.client.rpc("notification_delivery_status", { p_tenant: c.tenantId }))) as Record<string, unknown>;
    expect(status.sender_configured).toBe(true);
  });

  it("stays quiet when nothing is due", async () => {
    psql("update public.notification_outbox set status = 'skipped' where status in ('pending', 'failed', 'sending')");
    expect(await must(service.rpc("outbox_kick"))).toBe(false);
    // A failed message waiting for its retry time is not due either.
    const id = await testMessage();
    expect(await waitForCalls(calls.length + 1)).toBeGreaterThanOrEqual(1);
    await must(service.rpc("outbox_claim", { p_limit: 100 }));
    await must(service.rpc("outbox_complete", { p_id: id, p_ok: false, p_response_status: 503, p_error: "busy" }));
    expect(await must(service.rpc("outbox_kick"))).toBe(false);
    psql(`update public.notification_outbox set next_attempt_at = now() where id = '${id}'`);
    expect(await must(service.rpc("outbox_kick"))).toBe(true);
  });

  it("is not something a signed-in user can do, see or redirect", async () => {
    expect((await c.admin.client.rpc("outbox_kick")).error).toBeTruthy();
    expect((await c.admin.client.rpc("outbox_kick_check", { p_key: "x" })).error).toBeTruthy();
    expect((await c.admin.client.rpc("notify_dispatch_configure", { p_url: "https://evil.example.test" })).error).toBeTruthy();
    expect((await c.admin.client.schema("private" as never).from("notify_config").select("*")).error).toBeTruthy();
    expect((await service.rpc("notify_dispatch_configure", { p_url: "ftp://x" })).error?.message).toMatch(/http/);
    const viewer = await c.add("viewer");
    expect((await viewer.client.rpc("notification_delivery_status", { p_tenant: c.tenantId })).error?.code).toBe("42501");
  });
});
