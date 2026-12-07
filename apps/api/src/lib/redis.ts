import { Redis } from "ioredis";
import { Queue } from "bullmq";
import { config } from "../config.js";

export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 3, lazyConnect: false });

function bullConnection() {
  const u = new URL(config.redisUrl);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
export const bullConnectionOptions = bullConnection;

export const QUEUES = { webhooks: "webhooks", settlements: "settlements", maintenance: "maintenance" } as const;

let webhookQueue: Queue | undefined;
export function getWebhookQueue(): Queue {
  webhookQueue ??= new Queue(QUEUES.webhooks, { connection: bullConnection() });
  return webhookQueue;
}

export async function enqueueWebhookDelivery(deliveryId: string, opts: { manual?: boolean } = {}) {
  await getWebhookQueue().add(
    "deliver",
    { deliveryId, manual: !!opts.manual },
    {
      // jobId de-duplicates: the outbox sweeper can re-enqueue without double delivery.
      jobId: opts.manual ? `${deliveryId}-manual-${Date.now()}` : deliveryId,
      attempts: opts.manual ? 1 : config.webhookMaxAttempts,
      backoff: { type: "exponential", delay: config.webhookBackoffMs },
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 86400 },
    },
  );
}
