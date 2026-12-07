import { z } from "zod";
import { config, type Mode } from "../config.js";
import { one, pool, q, withTx } from "../db/pool.js";
import { badRequest, notFound } from "../lib/errors.js";
import { encrypt, hashPassword, newId, randomDigits, randomId, sha256 } from "../lib/crypto.js";
import { assertCurrency, assertMinorUnits } from "../lib/money.js";
import { WEBHOOK_EVENTS } from "./events.js";
import { createOrder, parse, type MerchantCtx } from "./payments.js";
import { serializePaymentLink } from "./serialize.js";

// ───────────────────────────── Merchants ─────────────────────────────

export const signupSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email().max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

export async function createMerchant(raw: unknown) {
  const input = parse(signupSchema, raw);
  const id = newId("acc");
  try {
    return await one(
      pool,
      `INSERT INTO merchants (id, name, email, password_hash, bank_account_number, bank_ifsc)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, email, created_at`,
      [id, input.name, input.email, await hashPassword(input.password), randomDigits(14), "OPSM0000001"],
    );
  } catch (err: any) {
    if (err?.code === "23505") throw badRequest("An account with this email already exists", "email");
    throw err;
  }
}

// ───────────────────────────── API keys ─────────────────────────────

/**
 * Generates a key pair. The secret is returned exactly once. We store a SHA-256 hash (to
 * authenticate requests) and an AES-256-GCM ciphertext under MASTER_KEY (HMAC signing needs the
 * secret itself — the same reason real gateways keep secrets in an HSM/KMS rather than only hashed).
 */
export async function createApiKey(m: MerchantCtx) {
  const keyId = `op_${m.mode}_${randomId(14)}`;
  const secret = randomId(24);
  await pool.query(
    `INSERT INTO api_keys (id, merchant_id, mode, secret_hash, secret_enc, secret_last4) VALUES ($1, $2, $3, $4, $5, $6)`,
    [keyId, m.merchantId, m.mode, sha256(secret), encrypt(secret), secret.slice(-4)],
  );
  return { key_id: keyId, key_secret: secret, mode: m.mode };
}

export async function listApiKeys(m: MerchantCtx) {
  return q(
    pool,
    `SELECT id AS key_id, mode, status, secret_last4, created_at, revoked_at FROM api_keys
      WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC`,
    [m.merchantId, m.mode],
  );
}

export async function revokeApiKey(m: MerchantCtx, keyId: string) {
  const row = await one(
    pool,
    `UPDATE api_keys SET status = 'revoked', revoked_at = now()
      WHERE id = $1 AND merchant_id = $2 AND mode = $3 AND status = 'active' RETURNING id`,
    [keyId, m.merchantId, m.mode],
  );
  if (!row) throw notFound("Active API key");
  return { key_id: keyId, status: "revoked" };
}

// ───────────────────────────── Webhook endpoints ─────────────────────────────

const webhookSchema = z.object({
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//.test(u), "Webhook URL must be http(s)"),
  events: z.array(z.enum(["*", ...WEBHOOK_EVENTS])).min(1).default(["*"]),
  active: z.boolean().default(true),
});

export async function createWebhook(m: MerchantCtx, raw: unknown) {
  const input = parse(webhookSchema, raw);
  if (config.isProd && m.mode === "live" && !input.url.startsWith("https://")) {
    throw badRequest("Live-mode webhooks must use https", "url");
  }
  const secret = `whsec_${randomId(32)}`;
  const id = newId("wh");
  await pool.query(
    "INSERT INTO webhook_endpoints (id, merchant_id, mode, url, secret_enc, events, active) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [id, m.merchantId, m.mode, input.url, encrypt(secret), input.events, input.active],
  );
  return { id, url: input.url, events: input.events, active: input.active, secret };
}

export async function updateWebhook(m: MerchantCtx, id: string, raw: unknown) {
  const input = parse(webhookSchema.partial(), raw);
  const row = await one(
    pool,
    `UPDATE webhook_endpoints SET url = COALESCE($4, url), events = COALESCE($5, events), active = COALESCE($6, active)
      WHERE id = $1 AND merchant_id = $2 AND mode = $3 RETURNING id, url, events, active, created_at, secret_rotated_at`,
    [id, m.merchantId, m.mode, input.url ?? null, input.events ?? null, input.active ?? null],
  );
  if (!row) throw notFound("Webhook");
  return row;
}

export async function rotateWebhookSecret(m: MerchantCtx, id: string) {
  const secret = `whsec_${randomId(32)}`;
  const row = await one(
    pool,
    `UPDATE webhook_endpoints SET secret_enc = $4, secret_rotated_at = now()
      WHERE id = $1 AND merchant_id = $2 AND mode = $3 RETURNING id`,
    [id, m.merchantId, m.mode, encrypt(secret)],
  );
  if (!row) throw notFound("Webhook");
  return { id, secret };
}

export async function listWebhooks(m: MerchantCtx) {
  return q(
    pool,
    `SELECT w.id, w.url, w.events, w.active, w.created_at, w.secret_rotated_at,
            COUNT(d.id) FILTER (WHERE d.status = 'delivered') AS delivered,
            COUNT(d.id) FILTER (WHERE d.status = 'failed') AS failed,
            COUNT(d.id) FILTER (WHERE d.status = 'pending') AS pending
       FROM webhook_endpoints w LEFT JOIN webhook_deliveries d ON d.endpoint_id = w.id
      WHERE w.merchant_id = $1 AND w.mode = $2 GROUP BY w.id ORDER BY w.created_at DESC`,
    [m.merchantId, m.mode],
  );
}

// ───────────────────────────── Payment links ─────────────────────────────

export const paymentLinkSchema = z.object({
  amount: z.number(),
  currency: z.string().default("INR"),
  description: z.string().min(1).max(200),
  reference_id: z.string().max(40).optional(),
  expire_by: z.number().int().optional(), // unix seconds
  customer: z
    .object({
      name: z.string().max(80).optional(),
      email: z.string().email().optional(),
      contact: z.string().max(20).optional(),
    })
    .optional(),
});

export async function createPaymentLink(m: MerchantCtx, raw: unknown) {
  const input = parse(paymentLinkSchema, raw);
  assertMinorUnits(input.amount);
  assertCurrency(input.currency);
  if (input.expire_by !== undefined && input.expire_by * 1000 <= Date.now() + 15 * 60 * 1000) {
    throw badRequest("expire_by must be at least 15 minutes in the future", "expire_by");
  }
  const row = await one(
    pool,
    `INSERT INTO payment_links (id, merchant_id, mode, amount, currency, description, reference_id, expire_by,
                                customer_name, customer_email, customer_contact)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [
      newId("pl"),
      m.merchantId,
      m.mode,
      input.amount,
      input.currency,
      input.description,
      input.reference_id ?? null,
      input.expire_by ? new Date(input.expire_by * 1000) : null,
      input.customer?.name ?? null,
      input.customer?.email ?? null,
      input.customer?.contact ?? null,
    ],
  );
  return serializePaymentLink(row, config.publicUrl);
}

export async function cancelPaymentLink(m: MerchantCtx, id: string) {
  const row = await one(
    pool,
    `UPDATE payment_links SET status = 'cancelled' WHERE id = $1 AND merchant_id = $2 AND mode = $3 AND status = 'created' RETURNING *`,
    [id, m.merchantId, m.mode],
  );
  if (!row) throw badRequest("Only unpaid links can be cancelled", "id");
  return serializePaymentLink(row, config.publicUrl);
}

/** Hosted link page → a fresh order for this link, plus the public key that checkout needs. */
export async function orderForPaymentLink(linkId: string) {
  return withTx(async (tx) => {
    const link = await one(tx.client, "SELECT * FROM payment_links WHERE id = $1 FOR UPDATE", [linkId]);
    if (!link) throw notFound("Payment link");
    if (link.status !== "created") throw badRequest(`This payment link is ${link.status}`);
    if (link.expire_by && new Date(link.expire_by) <= new Date()) throw badRequest("This payment link has expired");
    const key = await one(
      tx.client,
      "SELECT id FROM api_keys WHERE merchant_id = $1 AND mode = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 1",
      [link.merchant_id, link.mode],
    );
    if (!key) throw badRequest("The merchant has not finished setting up payments (no active API key)");
    const order = await createOrder(
      tx.client,
      { merchantId: link.merchant_id, mode: link.mode },
      { amount: link.amount, currency: link.currency.trim(), notes: { payment_link_id: link.id } },
      link.id,
    );
    return { order, key_id: key.id as string };
  });
}

export type { Mode };
