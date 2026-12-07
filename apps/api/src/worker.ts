import { Queue, Worker, type Job } from "bullmq";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { one, pool, q } from "./db/pool.js";
import { decrypt, webhookSignature } from "./lib/crypto.js";
import { bullConnectionOptions, enqueueWebhookDelivery, QUEUES, redis } from "./lib/redis.js";
import { expireStalePayments } from "./services/payments.js";
import { runScheduledSettlements } from "./services/settlements.js";

const log = (...a: unknown[]) => console.log(new Date().toISOString(), "[worker]", ...a);
const allowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE_IPS === "true" || !config.isProd;

// ───────────────────────────── Webhook delivery ─────────────────────────────

function isPrivate(ip: string) {
  return (
    /^(10\.|127\.|0\.|169\.254\.|192\.168\.)/.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ||
    ip === "::1" ||
    /^f[cd]/i.test(ip) ||
    /^fe80/i.test(ip)
  );
}

async function assertDeliverable(url: string) {
  if (allowPrivate) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addrs.some(isPrivate)) throw new Error("webhook URL resolves to a private address (blocked; set WEBHOOK_ALLOW_PRIVATE_IPS=true to allow)");
}

async function deliverWebhook(job: Job<{ deliveryId: string; manual?: boolean }>) {
  const { deliveryId, manual } = job.data;
  const d = await one(
    pool,
    `SELECT d.*, w.url, w.secret_enc, w.active, e.event, e.payload, e.id AS event_id
       FROM webhook_deliveries d JOIN webhook_endpoints w ON w.id = d.endpoint_id JOIN webhook_events e ON e.id = d.event_id
      WHERE d.id = $1`,
    [deliveryId],
  );
  if (!d) return "missing";
  if (!manual && d.status !== "pending") return `skipped (${d.status})`;
  if (!d.active && !manual) {
    await pool.query("UPDATE webhook_deliveries SET status = 'failed', last_error = 'endpoint disabled', updated_at = now() WHERE id = $1", [d.id]);
    return "endpoint disabled";
  }

  const body = JSON.stringify(d.payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = webhookSignature(decrypt(d.secret_enc), timestamp, body);
  const attemptNo = d.attempts + 1;
  const started = Date.now();
  let code: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;

  try {
    await assertDeliverable(d.url);
    const res = await fetch(d.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "user-agent": "OpenPay-Webhooks/1.0",
        "x-webhook-signature": signature,
        "x-webhook-timestamp": timestamp,
        "x-webhook-event": d.event,
        "x-webhook-id": d.event_id,
        "x-webhook-delivery": d.id,
      },
      body,
    });
    code = res.status;
    responseBody = (await res.text().catch(() => "")).slice(0, 2048);
    if (code < 200 || code >= 300) error = `non-2xx response: ${code}`;
  } catch (err: any) {
    error = err?.name === "TimeoutError" ? "timed out after 10s" : String(err?.message ?? err);
  }
  const duration = Date.now() - started;

  await pool.query(
    `INSERT INTO webhook_attempts (delivery_id, attempt_no, trigger, response_code, response_body, error, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [d.id, attemptNo, manual ? "manual" : "auto", code, responseBody, error, duration],
  );

  if (!error) {
    await pool.query(
      `UPDATE webhook_deliveries SET status = 'delivered', attempts = $2, last_response_code = $3, last_error = NULL,
              delivered_at = now(), next_retry_at = NULL, updated_at = now() WHERE id = $1`,
      [d.id, attemptNo, code],
    );
    return `delivered (${code})`;
  }

  const maxAttempts = job.opts.attempts ?? 1;
  const finalAttempt = job.attemptsMade + 1 >= maxAttempts;
  const nextDelayMs = config.webhookBackoffMs * 2 ** job.attemptsMade * 2;
  await pool.query(
    `UPDATE webhook_deliveries SET attempts = $2, last_response_code = $3, last_error = $4, updated_at = now(),
            status = CASE WHEN $5 THEN 'failed' WHEN status = 'delivered' THEN 'delivered' ELSE 'pending' END,
            next_retry_at = CASE WHEN $5 THEN NULL ELSE now() + make_interval(secs => $6) END
      WHERE id = $1`,
    [d.id, attemptNo, code, error, finalAttempt && d.status !== "delivered", nextDelayMs / 1000],
  );
  throw new Error(error);
}

// ───────────────────────────── Maintenance ─────────────────────────────

/** Outbox sweeper: re-queues deliveries that were committed but never enqueued (e.g. crash after COMMIT). */
async function sweepOutbox() {
  const rows = await q<{ id: string }>(
    pool,
    `SELECT id FROM webhook_deliveries WHERE status = 'pending' AND attempts = 0 AND created_at < now() - interval '2 minutes' LIMIT 500`,
  );
  for (const r of rows) await enqueueWebhookDelivery(r.id);
  return rows.length;
}

async function main() {
  await migrate(log);
  const connection = bullConnectionOptions();

  const webhookWorker = new Worker(QUEUES.webhooks, deliverWebhook, { connection, concurrency: 20 });
  webhookWorker.on("completed", (job, result) => log(`webhook ${job.data.deliveryId}: ${result}`));
  webhookWorker.on("failed", (job, err) => log(`webhook ${job?.data.deliveryId} attempt ${job?.attemptsMade} failed: ${err.message}`));

  const settlementQueue = new Queue(QUEUES.settlements, { connection });
  await settlementQueue.upsertJobScheduler("t-plus-1", { pattern: config.settlementCron, tz: "UTC" }, { name: "batch" });
  const settlementWorker = new Worker(
    QUEUES.settlements,
    async () => {
      const done = await runScheduledSettlements();
      return `${done.length} settlements`;
    },
    { connection, concurrency: 1 },
  );
  settlementWorker.on("completed", (_j, r) => log(`settlement batch: ${r}`));

  const maintenanceQueue = new Queue(QUEUES.maintenance, { connection });
  await maintenanceQueue.upsertJobScheduler("every-minute", { every: 60_000 }, { name: "tick" });
  const maintenanceWorker = new Worker(
    QUEUES.maintenance,
    async () => {
      const expired = await expireStalePayments();
      const swept = await sweepOutbox();
      return `expired ${expired} stale payments, re-queued ${swept} deliveries`;
    },
    { connection, concurrency: 1 },
  );
  maintenanceWorker.on("completed", (_j, r) => {
    if (!/expired 0 .* re-queued 0/.test(String(r))) log(r);
  });

  log(`started (settlement cron "${config.settlementCron}" UTC)`);

  const shutdown = async () => {
    log("shutting down");
    await Promise.all([webhookWorker.close(), settlementWorker.close(), maintenanceWorker.close()]);
    await Promise.all([settlementQueue.close(), maintenanceQueue.close()]);
    await pool.end();
    redis.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
