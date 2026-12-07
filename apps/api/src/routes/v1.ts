import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { one, pool, q } from "../db/pool.js";
import { basicAuth } from "../lib/auth.js";
import { hmacHex } from "../lib/crypto.js";
import { badRequest, notFound } from "../lib/errors.js";
import { registerIdempotency } from "../lib/idempotency.js";
import { createPaymentLink } from "../services/merchants.js";
import { capturePayment, createOrder, refundPayment } from "../services/payments.js";
import {
  serializeOrder,
  serializePayment,
  serializePaymentLink,
  serializeRefund,
  serializeSettlement,
} from "../services/serialize.js";
import { paginate } from "./util.js";

/** Server-to-server API, authenticated with key_id:key_secret. */
export async function v1Routes(app: FastifyInstance) {
  app.addHook("onRequest", basicAuth);
  registerIdempotency(app);

  // Every response is signed with the caller's key secret, so the merchant can verify it came from us.
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.merchant?.keySecret && typeof payload === "string") {
      reply.header("x-openpay-signature", hmacHex(req.merchant.keySecret, payload));
    }
    return payload;
  });

  const idem = { config: { idempotent: true } };

  // ── Orders
  app.post("/v1/orders", idem, async (req, reply) => {
    reply.code(200);
    return createOrder(pool, req.merchant!, req.body);
  });

  app.get("/v1/orders", async (req) => {
    const { limit, skip } = paginate(req.query);
    const rows = await q(pool, "SELECT * FROM orders WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC LIMIT $3 OFFSET $4", [
      req.merchant!.merchantId,
      req.merchant!.mode,
      limit,
      skip,
    ]);
    return { entity: "collection", count: rows.length, items: rows.map(serializeOrder) };
  });

  app.get<{ Params: { id: string } }>("/v1/orders/:id", async (req) => {
    const o = await one(pool, "SELECT * FROM orders WHERE id = $1 AND merchant_id = $2 AND mode = $3", [
      req.params.id,
      req.merchant!.merchantId,
      req.merchant!.mode,
    ]);
    if (!o) throw notFound("Order");
    return serializeOrder(o);
  });

  app.get<{ Params: { id: string } }>("/v1/orders/:id/payments", async (req) => {
    const rows = await q(pool, "SELECT * FROM payments WHERE order_id = $1 AND merchant_id = $2 AND mode = $3 ORDER BY created_at DESC", [
      req.params.id,
      req.merchant!.merchantId,
      req.merchant!.mode,
    ]);
    return { entity: "collection", count: rows.length, items: rows.map(serializePayment) };
  });

  // ── Payments
  app.get("/v1/payments", async (req) => {
    const { limit, skip } = paginate(req.query);
    const rows = await q(pool, "SELECT * FROM payments WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC LIMIT $3 OFFSET $4", [
      req.merchant!.merchantId,
      req.merchant!.mode,
      limit,
      skip,
    ]);
    return { entity: "collection", count: rows.length, items: rows.map(serializePayment) };
  });

  app.get<{ Params: { id: string } }>("/v1/payments/:id", async (req) => {
    const p = await one(pool, "SELECT * FROM payments WHERE id = $1 AND merchant_id = $2 AND mode = $3", [
      req.params.id,
      req.merchant!.merchantId,
      req.merchant!.mode,
    ]);
    if (!p) throw notFound("Payment");
    return serializePayment(p);
  });

  app.post<{ Params: { id: string } }>("/v1/payments/:id/capture", idem, async (req) =>
    capturePayment(req.merchant!, req.params.id, req.body),
  );

  app.post<{ Params: { id: string } }>("/v1/payments/:id/refund", idem, async (req) =>
    refundPayment(req.merchant!, req.params.id, req.body),
  );

  app.get<{ Params: { id: string } }>("/v1/payments/:id/refunds", async (req) => {
    const rows = await q(pool, "SELECT * FROM refunds WHERE payment_id = $1 AND merchant_id = $2 AND mode = $3 ORDER BY created_at DESC", [
      req.params.id,
      req.merchant!.merchantId,
      req.merchant!.mode,
    ]);
    return { entity: "collection", count: rows.length, items: rows.map(serializeRefund) };
  });

  // ── Refunds
  app.post("/v1/refunds", idem, async (req) => {
    const body = (req.body ?? {}) as { payment_id?: string };
    if (typeof body.payment_id !== "string") throw badRequest("payment_id is required", "payment_id");
    const { payment_id, ...rest } = body;
    return refundPayment(req.merchant!, payment_id, rest);
  });

  app.get<{ Params: { id: string } }>("/v1/refunds/:id", async (req) => {
    const r = await one(pool, "SELECT * FROM refunds WHERE id = $1 AND merchant_id = $2 AND mode = $3", [
      req.params.id,
      req.merchant!.merchantId,
      req.merchant!.mode,
    ]);
    if (!r) throw notFound("Refund");
    return serializeRefund(r);
  });

  // ── Payment links
  app.post("/v1/payment_links", idem, async (req) => createPaymentLink(req.merchant!, req.body));

  app.get<{ Params: { id: string } }>("/v1/payment_links/:id", async (req) => {
    const l = await one(pool, "SELECT * FROM payment_links WHERE id = $1 AND merchant_id = $2 AND mode = $3", [
      req.params.id,
      req.merchant!.merchantId,
      req.merchant!.mode,
    ]);
    if (!l) throw notFound("Payment link");
    return serializePaymentLink(l, config.publicUrl);
  });

  // ── Settlements
  app.get("/v1/settlements", async (req) => {
    const { limit, skip } = paginate(req.query);
    const rows = await q(pool, "SELECT * FROM settlements WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC LIMIT $3 OFFSET $4", [
      req.merchant!.merchantId,
      req.merchant!.mode,
      limit,
      skip,
    ]);
    return { entity: "collection", count: rows.length, items: rows.map(serializeSettlement) };
  });
}
