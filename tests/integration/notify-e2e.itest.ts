/**
 * The whole delivery chain, with the real function in the real runtime:
 * the database wakes notify-dispatch, which takes the messages, decides
 * about each and records the outcome.
 *
 * Runs only when the functions runtime is up and DEV_STACK_FUNCTIONS_URL
 * gives its address as the database's container sees it (see
 * tests/integration/README.md). The messages here are ones the sender must
 * refuse, so nothing leaves the machine.
 */
import { afterAll, describe, expect, it } from "vitest";
import { makeCompany, must, service } from "./stack";

const functionsUrl = process.env.DEV_STACK_FUNCTIONS_URL;

describe.skipIf(!functionsUrl)("notify-dispatch in the functions runtime", () => {
  afterAll(async () => {
    await service.rpc("notify_dispatch_configure", { p_url: null });
  });

  it("refuses to run for anyone but the database", async () => {
    const local = process.env.DEV_STACK_FUNCTIONS_LOCAL_URL ?? functionsUrl!;
    const r = await fetch(local, { method: "POST", headers: { "Content-Type": "application/json", "x-dispatch-key": "0".repeat(64) }, body: "{}" });
    expect(r.status).toBe(401);
    expect((await fetch(local, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(local)).status).toBe(405);
  });

  it("takes queued messages, refuses the ones it must, and records why", async () => {
    const c = await makeCompany("e2e");
    const save = (name: string, kind: string, config: object) =>
      must(c.admin.client.rpc("notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: name, p_kind: kind, p_config: config })) as Promise<string>;
    const channels = {
      email: await save("Desk", "email", { to: ["desk@example.test"] }),
      lan: await save("LAN", "webhook", { url: "https://10.20.30.40/hook" }),
      metadata: await save("Metadata", "webhook", { url: "https://169.254.169.254/latest" }),
    };
    await must(service.rpc("notify_dispatch_configure", { p_url: functionsUrl }));
    for (const id of Object.values(channels)) await must(c.admin.client.rpc("notification_channel_test", { p_channel: id }));

    let rows: { channel_id: string; status: string; attempts: number; last_error: string }[] = [];
    for (let i = 0; i < 100; i++) {
      rows = (await must(c.admin.client.from("notification_outbox").select("channel_id, status, attempts, last_error"))) as typeof rows;
      if (rows.every((r) => r.status === "dead")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const by = (id: string) => rows.find((r) => r.channel_id === id)!;
    // Refused outright: one attempt each, never retried.
    expect(by(channels.lan)).toMatchObject({ status: "dead", attempts: 1, last_error: "the address is on a private network" });
    expect(by(channels.metadata)).toMatchObject({ status: "dead", attempts: 1, last_error: "the address is link-local" });
    // No email provider on this stack: said plainly, not pretended.
    expect(by(channels.email)).toMatchObject({ status: "dead", attempts: 1, last_error: "email is not set up on this server (RESEND_API_KEY)" });
    const ch = (await must(c.admin.client.from("notification_channels").select("id, verified_at, last_error"))) as { id: string; verified_at: string | null; last_error: string }[];
    expect(ch.every((x) => x.verified_at === null && x.last_error)).toBe(true);
  });
});
