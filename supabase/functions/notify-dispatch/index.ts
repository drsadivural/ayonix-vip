/**
 * notify-dispatch: sends what the alert rules queued.
 *
 * The database wakes this when a message is queued or released, and every
 * minute for retries (20270102100000_notify_dispatch.sql). It takes due
 * messages from the outbox, sends each (../_shared/notify.ts) and records
 * how it went; the outbox decides about retries. Nothing here reads a
 * company's data beyond the messages themselves.
 *
 * It also deletes the files of records that retention deleted
 * (20270111100000_retention.sql): the database lists them, this removes them.
 *
 * Only the database may set it running: the call carries a key the database
 * made, which is handed back to be checked. The service key works too, for
 * the server's own tooling.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { inBatches, send, type OutboxJob, type SendEnv } from "../_shared/notify.ts";
import { timingSafeEqual } from "../_shared/timing-safe-equal.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const TIME_BUDGET_MS = 45_000;

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const key = req.headers.get("x-dispatch-key") ?? "";
  let allowed = bearer !== "" && (await timingSafeEqual(bearer, serviceKey));
  if (!allowed && key) {
    const { data } = await admin.rpc("outbox_kick_check", { p_key: key });
    allowed = data === true;
  }
  if (!allowed) return json({ error: "unauthorized" }, 401);

  const env: SendEnv = {
    fetch,
    resolve: async (host) => {
      const found = await Promise.allSettled([Deno.resolveDns(host, "A"), Deno.resolveDns(host, "AAAA")]);
      return found.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    },
    resendApiKey: Deno.env.get("RESEND_API_KEY") || undefined,
    emailFrom: Deno.env.get("NOTIFY_EMAIL_FROM") || undefined,
    publicUrl: Deno.env.get("SUPABASE_PUBLIC_URL") || Deno.env.get("PUBLIC_URL") || undefined,
    allowPrivateHosts: Deno.env.get("NOTIFY_ALLOW_PRIVATE_HOSTS") === "true",
  };

  /** Files whose records are gone. A file that is already missing counts as deleted. */
  const deleteFiles = async (): Promise<number> => {
    let gone = 0;
    while (Date.now() - started < TIME_BUDGET_MS) {
      const { data, error } = await admin.rpc("file_deletions_claim", { p_limit: 200 });
      // A database without retention yet has no such list.
      if (error) {
        if (error.code !== "PGRST202") console.error(`notify-dispatch: files: ${error.message}`);
        return gone;
      }
      const due = (data ?? []) as { id: number; bucket: string; path: string }[];
      if (!due.length) return gone;
      for (const bucket of new Set(due.map((f) => f.bucket))) {
        const files = due.filter((f) => f.bucket === bucket);
        const { error: failed } = await admin.storage.from(bucket).remove(files.map((f) => f.path));
        if (failed) console.error(`notify-dispatch: files in ${bucket}: ${failed.message}`);
        else gone += files.length;
        await admin.rpc("file_deletions_done", { p_ids: files.map((f) => f.id), p_error: failed?.message ?? null });
      }
    }
    return gone;
  };

  const started = Date.now();
  const tally = { sent: 0, failed: 0, dead: 0 };
  try {
    while (Date.now() - started < TIME_BUDGET_MS) {
      const { data, error } = await admin.rpc("outbox_claim", { p_limit: 20 });
      if (error) throw error;
      const jobs = (data ?? []) as OutboxJob[];
      if (!jobs.length) break;
      await inBatches(jobs, 5, async (job) => {
        const result = await send(job, env);
        const { data: status, error: e } = await admin.rpc("outbox_complete", {
          p_id: job.id, p_ok: result.ok, p_response_status: result.status ?? null,
          p_error: result.error ?? null, p_retry: result.retry,
        });
        // Not recorded: the outbox gives the message back after five minutes.
        if (e) console.error(`notify-dispatch: could not record ${job.id}: ${e.message}`);
        else if (status === "sent") tally.sent++;
        else if (status === "dead") tally.dead++;
        else tally.failed++;
      });
    }
    const files = await deleteFiles();
    return json({ ok: true, ...tally, ...(files ? { files } : {}) });
  } catch (e) {
    console.error("notify-dispatch:", (e as Error).message);
    return json({ ok: false, error: "dispatch_failed", ...tally }, 500);
  }
});
