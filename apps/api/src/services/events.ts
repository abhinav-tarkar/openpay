import type { Mode } from "../config.js";
import type { TxContext } from "../db/pool.js";
import { q } from "../db/pool.js";
import { newId } from "../lib/crypto.js";
import { enqueueWebhookDelivery } from "../lib/redis.js";

export const WEBHOOK_EVENTS = [
  "payment.authorized",
  "payment.captured",
  "payment.failed",
  "order.paid",
  "refund.processed",
  "payment_link.paid",
  "settlement.processed",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/**
 * Transactional outbox: the event and one delivery row per subscribed endpoint are written in
 * the same DB transaction as the state change, then queued after COMMIT. If the process dies
 * between commit and enqueue, the worker's sweeper picks up the pending rows.
 */
export async function emitEvent(
  tx: TxContext,
  merchantId: string,
  mode: Mode,
  event: WebhookEvent,
  payload: Record<string, unknown>,
) {
  const eventId = newId("evt");
  const body = { entity: "event", id: eventId, event, account_id: merchantId, mode, payload, created_at: nowUnix() };
  await tx.client.query(
    "INSERT INTO webhook_events (id, merchant_id, mode, event, payload) VALUES ($1, $2, $3, $4, $5)",
    [eventId, merchantId, mode, event, body],
  );
  const endpoints = await q<{ id: string }>(
    tx.client,
    `SELECT id FROM webhook_endpoints
      WHERE merchant_id = $1 AND mode = $2 AND active AND ('*' = ANY(events) OR $3 = ANY(events))`,
    [merchantId, mode, event],
  );
  for (const ep of endpoints) {
    const deliveryId = newId("whd");
    await tx.client.query(
      `INSERT INTO webhook_deliveries (id, event_id, endpoint_id, merchant_id, mode) VALUES ($1, $2, $3, $4, $5)`,
      [deliveryId, eventId, ep.id, merchantId, mode],
    );
    tx.afterCommit(() => enqueueWebhookDelivery(deliveryId));
  }
  return eventId;
}

export const nowUnix = () => Math.floor(Date.now() / 1000);
