import { z } from "zod";
import QRCode from "qrcode";
import { config, type Mode } from "../config.js";
import { one, pool, withTx, type Db, type TxContext } from "../db/pool.js";
import { badRequest, notFound } from "../lib/errors.js";
import { decrypt, newId, paymentSignature, randomDigits, randomId, sha256, simToken } from "../lib/crypto.js";
import { assertCurrency, assertMinorUnits, computeFees, minorToDecimalString } from "../lib/money.js";
import { assertTransition, type PaymentStatus } from "../lib/state-machine.js";
import { validateCard } from "../sim/cards.js";
import { findBank } from "../sim/banks.js";
import { emitEvent } from "./events.js";
import { lockedBalance, ensureAccount, postTransaction } from "./ledger.js";
import { serializeOrder, serializePayment, serializeRefund } from "./serialize.js";

export interface MerchantCtx {
  merchantId: string;
  mode: Mode;
}

// ───────────────────────────── Orders ─────────────────────────────

const notesSchema = z
  .record(z.string(), z.union([z.string().max(256), z.number(), z.boolean()]))
  .refine((n) => Object.keys(n).length <= 15, "notes can have at most 15 keys")
  .optional();

export const createOrderSchema = z.object({
  amount: z.number(),
  currency: z.string().default("INR"),
  receipt: z.string().max(40).optional(),
  notes: notesSchema,
  payment_capture: z.boolean().default(true),
});

export async function createOrder(db: Db, m: MerchantCtx, raw: unknown, paymentLinkId: string | null = null) {
  const input = parse(createOrderSchema, raw);
  assertMinorUnits(input.amount);
  assertCurrency(input.currency);
  const id = newId("order");
  try {
    const row = await one(
      db,
      `INSERT INTO orders (id, merchant_id, mode, amount, currency, receipt, notes, payment_capture, payment_link_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [id, m.merchantId, m.mode, input.amount, input.currency, input.receipt ?? null, input.notes ?? {}, input.payment_capture, paymentLinkId],
    );
    return serializeOrder(row);
  } catch (err: any) {
    if (err?.code === "23505") throw badRequest("An order with this receipt already exists", "receipt", "duplicate_receipt");
    throw err;
  }
}

// ───────────────────────────── Checkout: create payment ─────────────────────────────

export const createPaymentSchema = z.object({
  key_id: z.string(),
  order_id: z.string(),
  method: z.enum(["upi", "card", "netbanking"]),
  email: z.string().email().max(120).optional(),
  contact: z.string().regex(/^\+?\d{8,15}$/, "contact must be a phone number").optional(),
  card: z
    .object({
      number: z.string(),
      expiry_month: z.coerce.number(),
      expiry_year: z.coerce.number(),
      cvv: z.string(),
      name: z.string().optional(),
    })
    .optional(),
  upi: z.object({ flow: z.enum(["intent", "qr", "collect"]).default("qr"), vpa: z.string().optional() }).optional(),
  bank: z.string().optional(),
});

export async function createCheckoutPayment(key: MerchantCtx, raw: unknown) {
  const input = parse(createPaymentSchema, raw);

  // Validate method details before touching the database. Card PAN/CVV go no further than here.
  let methodDetails: Record<string, unknown> = {};
  let issuerOutcome: "success" | "declined" | "insufficient_funds" = "success";
  if (input.method === "card") {
    if (!input.card) throw badRequest("card details are required", "card");
    const v = validateCard(input.card);
    issuerOutcome = v.issuerOutcome;
    // sim_outcome tells the simulated issuer how to behave; it is never serialized to API responses.
    methodDetails = { ...v.details, sim_outcome: issuerOutcome };
  } else if (input.method === "upi") {
    const flow = input.upi?.flow ?? "qr";
    const vpa = input.upi?.vpa;
    if (flow === "collect") {
      if (!vpa || !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(vpa)) throw badRequest("Enter a valid UPI ID, e.g. name@okbank", "upi[vpa]", "invalid_vpa");
    }
    methodDetails = { flow, vpa: flow === "collect" ? vpa : null };
  } else {
    const bank = input.bank ? findBank(input.bank) : undefined;
    if (!bank) throw badRequest("Select a valid bank", "bank");
    methodDetails = { bank: bank.code, bank_name: bank.name };
  }

  const checkoutToken = randomId(32);

  const result = await withTx(async (tx) => {
    const order = await one(tx.client, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [input.order_id]);
    if (!order || order.merchant_id !== key.merchantId || order.mode !== key.mode) throw notFound("Order");
    if (order.status === "paid") throw badRequest("This order has already been paid", "order_id", "order_already_paid");

    const merchant = await one(tx.client, "SELECT id, name FROM merchants WHERE id = $1", [key.merchantId]);
    const paymentId = newId("pay");
    const payment = await one(
      tx.client,
      `INSERT INTO payments (id, order_id, merchant_id, mode, amount, currency, method, method_details, email, contact, checkout_token_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [paymentId, order.id, key.merchantId, key.mode, order.amount, order.currency, input.method, methodDetails, input.email ?? null, input.contact ?? null, sha256(checkoutToken)],
    );
    await logEvent(tx, paymentId, null, "created", `Payment initiated via ${input.method}`);
    await tx.client.query("UPDATE orders SET status = 'attempted', attempts = attempts + 1 WHERE id = $1 AND status <> 'paid'", [order.id]);
    return { payment, order, merchant };
  });

  const { payment, merchant } = result;

  // Issuer declines some test cards outright, before any 3DS challenge.
  if (input.method === "card" && issuerOutcome === "declined") {
    await applyBankResult(payment.id, {
      status: "failure",
      error_code: "BAD_REQUEST_ERROR",
      error_reason: "card_declined",
      error_description: "Your card was declined by the issuing bank",
    });
    const failed = await one(pool, "SELECT * FROM payments WHERE id = $1", [payment.id]);
    return { payment: serializePayment(failed), checkout_token: checkoutToken, next_action: null };
  }

  const t = simToken(payment.id);
  const base = config.publicUrl;
  let next_action: Record<string, unknown>;
  if (input.method === "card") {
    next_action = { type: "3ds_challenge", url: `${base}/sim/acs/${payment.id}?t=${t}` };
  } else if (input.method === "netbanking") {
    next_action = { type: "redirect", url: `${base}/sim/netbanking/${payment.id}?t=${t}` };
  } else {
    const intent =
      `upi://pay?pa=openpay.${merchant.id.slice(4).toLowerCase()}@opsim` +
      `&pn=${encodeURIComponent(merchant.name)}&tr=${payment.id}&am=${minorToDecimalString(payment.amount)}` +
      `&cu=${payment.currency.trim()}&tn=${encodeURIComponent(`Order ${payment.order_id}`)}`;
    next_action = {
      type: "upi",
      flow: methodDetails.flow,
      intent_url: intent,
      qr_data_url: await QRCode.toDataURL(intent, { margin: 1, width: 240 }),
      // The "customer's phone": a simulated UPI app where the customer approves or declines.
      simulator_url: `${base}/sim/upi/${payment.id}?t=${t}`,
      expires_in: config.paymentTimeoutSec,
    };
  }
  return { payment: serializePayment(payment), checkout_token: checkoutToken, next_action };
}

// ───────────────────────────── Bank result → authorize / fail / capture ─────────────────────────────

export interface BankResult {
  status: "success" | "failure";
  rrn?: string;
  bank_reference?: string;
  error_code?: string;
  error_reason?: string;
  error_description?: string;
}

/**
 * Applies the acquirer/bank response to a payment. Idempotent: a payment that is no longer
 * `created` is returned unchanged, so duplicate bank callbacks are harmless.
 */
export async function applyBankResult(paymentId: string, result: BankResult) {
  return withTx(async (tx) => {
    const p = await one(tx.client, "SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
    if (!p) throw notFound("Payment");
    if (p.status !== "created") return p;

    if (result.status === "failure") {
      assertTransition(p.status, "failed");
      const failed = await one(
        tx.client,
        `UPDATE payments SET status = 'failed', failed_at = now(), error_code = $2, error_reason = $3, error_description = $4,
                bank_reference = COALESCE($5, bank_reference)
          WHERE id = $1 RETURNING *`,
        [p.id, result.error_code ?? "BAD_REQUEST_ERROR", result.error_reason ?? "payment_failed", result.error_description ?? "Payment failed", result.bank_reference ?? null],
      );
      await logEvent(tx, p.id, "created", "failed", failed.error_description, { reason: failed.error_reason });
      await emitEvent(tx, p.merchant_id, p.mode, "payment.failed", { payment: { entity: serializePayment(failed) } });
      return failed;
    }

    assertTransition(p.status, "authorized");
    const authorized = await one(
      tx.client,
      `UPDATE payments SET status = 'authorized', authorized_at = now(), rrn = $2, bank_reference = $3 WHERE id = $1 RETURNING *`,
      [p.id, result.rrn ?? randomDigits(12), result.bank_reference ?? null],
    );
    await logEvent(tx, p.id, "created", "authorized", "Authorized by issuer", { rrn: authorized.rrn });
    await emitEvent(tx, p.merchant_id, p.mode, "payment.authorized", { payment: { entity: serializePayment(authorized) } });

    const order = await one(tx.client, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [p.order_id]);
    if (order.payment_capture && order.status !== "paid") {
      return capture(tx, authorized, order);
    }
    if (order.status === "paid") {
      await logEvent(tx, p.id, "authorized", "authorized", "Order already paid by another payment; left uncaptured for manual review");
    }
    return authorized;
  });
}

/** authorized → captured, with the fee split posted to the ledger in the same transaction. */
async function capture(tx: TxContext, p: any, order: any) {
  assertTransition(p.status, "captured");
  const { fee, tax, net } = computeFees(p.amount);
  const currency = p.currency.trim();
  const captured = await one(
    tx.client,
    "UPDATE payments SET status = 'captured', captured_at = now(), fee = $2, tax = $3 WHERE id = $1 RETURNING *",
    [p.id, fee, tax],
  );
  await postTransaction(tx.client, {
    mode: p.mode,
    kind: "payment_capture",
    referenceId: p.id,
    merchantId: p.merchant_id,
    currency,
    description: `Capture ${p.id} (order ${p.order_id})`,
    legs: [
      { account: "nodal_escrow", direction: "DEBIT", amount: p.amount },
      { account: "merchant_unsettled", direction: "CREDIT", amount: net },
      { account: "fee_revenue", direction: "CREDIT", amount: fee },
      { account: "gst_payable", direction: "CREDIT", amount: tax },
    ],
  });
  await logEvent(tx, p.id, "authorized", "captured", "Captured", { fee, tax, net });

  const updatedOrder = await one(
    tx.client,
    `UPDATE orders SET amount_paid = amount_paid + $2, status = CASE WHEN amount_paid + $2 >= amount THEN 'paid' ELSE status END
      WHERE id = $1 RETURNING *`,
    [order.id, p.amount],
  );
  const paymentJson = serializePayment(captured);
  await emitEvent(tx, p.merchant_id, p.mode, "payment.captured", { payment: { entity: paymentJson } });
  if (updatedOrder.status === "paid") {
    await emitEvent(tx, p.merchant_id, p.mode, "order.paid", {
      order: { entity: serializeOrder(updatedOrder) },
      payment: { entity: paymentJson },
    });
    if (updatedOrder.payment_link_id) {
      const link = await one(
        tx.client,
        `UPDATE payment_links SET status = 'paid', paid_at = now(), payment_id = $2
          WHERE id = $1 AND status = 'created' RETURNING *`,
        [updatedOrder.payment_link_id, p.id],
      );
      if (link) {
        await emitEvent(tx, p.merchant_id, p.mode, "payment_link.paid", {
          payment_link: { entity: { id: link.id, status: "paid", amount: link.amount } },
          payment: { entity: paymentJson },
        });
      }
    }
  }
  return captured;
}

export async function capturePayment(m: MerchantCtx, paymentId: string, raw: unknown) {
  const body = parse(z.object({ amount: z.number(), currency: z.string().default("INR") }), raw);
  return withTx(async (tx) => {
    const p = await one(tx.client, "SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
    if (!p || p.merchant_id !== m.merchantId || p.mode !== m.mode) throw notFound("Payment");
    if (body.amount !== p.amount) throw badRequest("Capture amount must equal the authorized amount", "amount");
    if (body.currency !== p.currency.trim()) throw badRequest("Currency does not match the payment", "currency");
    if (p.status !== "authorized") assertTransition(p.status, "captured");
    const order = await one(tx.client, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [p.order_id]);
    return serializePayment(await capture(tx, p, order));
  });
}

// ───────────────────────────── Refunds ─────────────────────────────

export const refundSchema = z.object({
  amount: z.number().optional(),
  notes: notesSchema,
  speed: z.enum(["normal", "optimum"]).default("normal"),
});

export async function refundPayment(m: MerchantCtx, paymentId: string, raw: unknown) {
  const input = parse(refundSchema, raw ?? {});
  return withTx(async (tx) => {
    const p = await one(tx.client, "SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
    if (!p || p.merchant_id !== m.merchantId || p.mode !== m.mode) throw notFound("Payment");
    if (!["captured", "partially_refunded"].includes(p.status)) {
      throw badRequest(`Only captured payments can be refunded (status is '${p.status}')`, "payment_id", "payment_not_captured");
    }
    const refundable = p.amount - p.amount_refunded;
    const amount = input.amount ?? refundable;
    if (!Number.isSafeInteger(amount) || amount <= 0) throw badRequest("Refund amount must be a positive integer in minor units", "amount");
    if (amount > refundable) {
      throw badRequest(`Refund amount exceeds the refundable balance of ${refundable}`, "amount", "refund_amount_exceeded");
    }
    const currency = p.currency.trim();

    // Refunds are paid from the merchant's unsettled balance. Lock it so two concurrent refunds
    // cannot both pass the balance check.
    const accountId = await ensureAccount(tx.client, "merchant_unsettled", p.mode, currency, p.merchant_id);
    const balance = await lockedBalance(tx.client, accountId);
    if (balance < amount) {
      throw badRequest(
        `Insufficient unsettled balance (${balance}) to process a refund of ${amount}`,
        "amount",
        "insufficient_balance",
      );
    }

    const refundId = newId("rfnd");
    const refund = await one(
      tx.client,
      `INSERT INTO refunds (id, payment_id, merchant_id, mode, amount, currency, notes, arn)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [refundId, p.id, p.merchant_id, p.mode, amount, currency, input.notes ?? {}, randomDigits(23)],
    );
    await postTransaction(tx.client, {
      mode: p.mode,
      kind: "refund",
      referenceId: refundId,
      merchantId: p.merchant_id,
      currency,
      description: `Refund ${refundId} for ${p.id}`,
      legs: [
        { account: "merchant_unsettled", direction: "DEBIT", amount },
        { account: "nodal_escrow", direction: "CREDIT", amount },
      ],
    });
    const newRefunded = p.amount_refunded + amount;
    const to: PaymentStatus = newRefunded === p.amount ? "refunded" : "partially_refunded";
    assertTransition(p.status, to);
    const updated = await one(tx.client, "UPDATE payments SET status = $2, amount_refunded = $3 WHERE id = $1 RETURNING *", [
      p.id,
      to,
      newRefunded,
    ]);
    await logEvent(tx, p.id, p.status, to, `Refund ${refundId} processed`, { refund_id: refundId, amount });
    const refundJson = serializeRefund(refund);
    await emitEvent(tx, p.merchant_id, p.mode, "refund.processed", {
      refund: { entity: refundJson },
      payment: { entity: serializePayment(updated) },
    });
    return refundJson;
  });
}

// ───────────────────────────── Checkout status & helpers ─────────────────────────────

export async function checkoutStatus(db: Db, paymentId: string, token: string) {
  const p = await one(db, "SELECT * FROM payments WHERE id = $1", [paymentId]);
  if (!p || p.checkout_token_hash !== sha256(token)) throw notFound("Payment");
  const success = ["authorized", "captured", "partially_refunded", "refunded"].includes(p.status);
  let signature: string | null = null;
  if (success) {
    const key = await one(
      db,
      "SELECT secret_enc FROM api_keys WHERE merchant_id = $1 AND mode = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 1",
      [p.merchant_id, p.mode],
    );
    if (key) signature = paymentSignature(p.order_id, p.id, decrypt(key.secret_enc));
  }
  return {
    payment_id: p.id,
    order_id: p.order_id,
    status: p.status,
    signature,
    error: p.status === "failed" ? { code: p.error_code, reason: p.error_reason, description: p.error_description } : null,
  };
}

/** Fails payments that never received a bank response (customer abandoned UPI/OTP). */
export async function expireStalePayments(): Promise<number> {
  const stale = await pool.query<{ id: string }>(
    `SELECT id FROM payments WHERE status = 'created' AND created_at < now() - make_interval(secs => $1) LIMIT 500`,
    [config.paymentTimeoutSec],
  );
  for (const { id } of stale.rows) {
    await applyBankResult(id, {
      status: "failure",
      error_code: "BAD_REQUEST_ERROR",
      error_reason: "payment_timed_out",
      error_description: "Payment was not completed in time",
    });
  }
  return stale.rows.length;
}

async function logEvent(tx: TxContext, paymentId: string, from: string | null, to: string, note: string, meta: object = {}) {
  await tx.client.query(
    "INSERT INTO payment_events (payment_id, from_status, to_status, note, meta) VALUES ($1, $2, $3, $4, $5)",
    [paymentId, from, to, note, meta],
  );
}

export function parse<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) {
    const issue = r.error.issues[0];
    const field = issue.path.map(String).reduce((acc, k, i) => (i === 0 ? k : `${acc}[${k}]`), "");
    throw badRequest(issue.message, field || undefined);
  }
  return r.data;
}

