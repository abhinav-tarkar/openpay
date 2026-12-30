import { isBlockedDemoLogin, isLocalInstall } from "../lib/demo.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import { one, pool, q } from "../db/pool.js";
import { issueSession, SESSION_COOKIE, sessionAuth } from "../lib/auth.js";
import { verifyPassword } from "../lib/crypto.js";
import { badRequest, notFound, unauthorized } from "../lib/errors.js";
import { enqueueWebhookDelivery } from "../lib/redis.js";
import { merchantBalances } from "../services/ledger.js";
import {
  cancelPaymentLink,
  createApiKey,
  createMerchant,
  createPaymentLink,
  createWebhook,
  listApiKeys,
  listWebhooks,
  revokeApiKey,
  rotateWebhookSecret,
  updateWebhook,
} from "../services/merchants.js";
import { capturePayment, createOrder, parse, refundPayment } from "../services/payments.js";
import {
  serializeOrder,
  serializePayment,
  serializePaymentLink,
  serializeRefund,
  serializeSettlement,
  toUnix,
} from "../services/serialize.js";
import { runScheduledSettlements, settleMerchant } from "../services/settlements.js";
import { paginate } from "./util.js";

/** Session-authenticated API used by the merchant dashboard. */
export async function dashboardRoutes(app: FastifyInstance) {
  // ── Auth (no session required)
  app.post("/dashboard/auth/signup", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await createMerchant(req.body);
    await issueSession(reply, m.id);
    return { merchant: m };
  });

  app.post("/dashboard/auth/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = parse(z.object({ email: z.string(), password: z.string() }), req.body);
    const m = await one(pool, "SELECT id, name, email, password_hash FROM merchants WHERE email = $1", [body.email.toLowerCase()]);
    const blocked = isBlockedDemoLogin(body.password, isLocalInstall(config.publicUrl, config.dashboardUrl));
    if (!m || !(await verifyPassword(body.password, m.password_hash)) || blocked) throw unauthorized("Incorrect email or password");
    await issueSession(reply, m.id);
    return { merchant: { id: m.id, name: m.name, email: m.email } };
  });

  app.post("/dashboard/auth/logout", async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  // ── Everything below requires a session
  await app.register(async (r) => {
    r.addHook("onRequest", sessionAuth);
    const ctx = (req: any) => req.merchant as { merchantId: string; mode: "test" | "live" };

    r.get("/dashboard/me", async (req) => {
      const { merchantId, mode } = ctx(req);
      const m = await one(pool, "SELECT id, name, email, bank_account_number, bank_ifsc, created_at FROM merchants WHERE id = $1", [merchantId]);
      if (!m) throw unauthorized("Account not found");
      const keys = await one(pool, "SELECT COUNT(*)::int AS n FROM api_keys WHERE merchant_id = $1 AND mode = $2 AND status = 'active'", [merchantId, mode]);
      return {
        ...m,
        bank_account: `XXXX${m.bank_account_number.slice(-4)}`,
        bank_account_number: undefined,
        created_at: toUnix(m.created_at),
        mode,
        has_active_key: keys.n > 0,
        api_base_url: config.publicUrl,
        fee_bps: config.feeBps,
        gst_bps: config.gstBps,
      };
    });

    // ── Overview analytics
    r.get<{ Querystring: { days?: string } }>("/dashboard/overview", async (req) => {
      const { merchantId, mode } = ctx(req);
      const days = Math.min(Math.max(Number(req.query.days ?? 30) || 30, 1), 365);
      const params = [merchantId, mode, days];
      const range = "merchant_id = $1 AND mode = $2 AND created_at >= now() - make_interval(days => $3)";
      const SUCCESS = "('captured','partially_refunded','refunded')";

      const totals = await one(
        pool,
        `SELECT COALESCE(SUM(amount) FILTER (WHERE status IN ${SUCCESS}), 0) AS gpv,
                COUNT(*) FILTER (WHERE status IN ${SUCCESS}) AS successful,
                COUNT(*) FILTER (WHERE status = 'failed') AS failed,
                COUNT(*) FILTER (WHERE status IN ('created','authorized')) AS pending,
                COALESCE(SUM(fee + tax) FILTER (WHERE status IN ${SUCCESS}), 0) AS fees,
                COALESCE(SUM(amount_refunded), 0) AS refunded
           FROM payments WHERE ${range}`,
        params,
      );
      const byMethod = await q(
        pool,
        `SELECT method, COUNT(*) FILTER (WHERE status IN ${SUCCESS}) AS count,
                COALESCE(SUM(amount) FILTER (WHERE status IN ${SUCCESS}), 0) AS volume,
                COUNT(*) FILTER (WHERE status = 'failed') AS failed
           FROM payments WHERE ${range} GROUP BY method ORDER BY method`,
        params,
      );
      const series = await q(
        pool,
        `WITH d AS (
           SELECT generate_series(
             (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') - make_interval(days => $3 - 1))::date,
             (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day')::date AS day)
         SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                COALESCE(SUM(p.amount) FILTER (WHERE p.status IN ${SUCCESS}), 0) AS gpv,
                COUNT(p.id) FILTER (WHERE p.status IN ${SUCCESS}) AS successful,
                COUNT(p.id) FILTER (WHERE p.status = 'failed') AS failed
           FROM d LEFT JOIN payments p ON (p.created_at AT TIME ZONE 'Asia/Kolkata')::date = d.day
                AND p.merchant_id = $1 AND p.mode = $2
          GROUP BY d.day ORDER BY d.day`,
        params,
      );
      const balances = await merchantBalances(pool, merchantId, mode);
      const settled = await one(pool, "SELECT COALESCE(SUM(amount), 0) AS total FROM settlements WHERE merchant_id = $1 AND mode = $2", [merchantId, mode]);
      const attempted = totals.successful + totals.failed;
      return {
        days,
        currency: "INR",
        gpv: totals.gpv,
        successful: totals.successful,
        failed: totals.failed,
        pending: totals.pending,
        fees: totals.fees,
        refunded: totals.refunded,
        success_rate: attempted ? Math.round((totals.successful / attempted) * 1000) / 10 : null,
        by_method: byMethod,
        series,
        unsettled_balance: balances.find((b: any) => b.code === "merchant_unsettled" && b.currency.trim() === "INR")?.balance ?? 0,
        settled_total: settled.total,
      };
    });

    // ── Payments explorer
    r.get<{ Querystring: Record<string, string> }>("/dashboard/payments", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { limit, skip } = paginate(req.query);
      const where = ["merchant_id = $1", "mode = $2"];
      const params: unknown[] = [merchantId, mode];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace("?", `$${params.length}`));
      };
      if (req.query.status) add("status = ?", req.query.status);
      if (req.query.method) add("method = ?", req.query.method);
      if (req.query.from) add("created_at >= to_timestamp(?)", Number(req.query.from));
      if (req.query.to) add("created_at < to_timestamp(?)", Number(req.query.to));
      if (req.query.q) {
        params.push(req.query.q.trim());
        const i = `$${params.length}`;
        where.push(
          `(id = ${i} OR order_id = ${i} OR rrn = ${i} OR email ILIKE ${i} OR contact = ${i} OR method_details->>'last4' = ${i} OR method_details->>'vpa' = ${i})`,
        );
      }
      const whereSql = where.join(" AND ");
      const rows = await q(pool, `SELECT * FROM payments WHERE ${whereSql} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${skip}`, params);
      const total = await one(pool, `SELECT COUNT(*)::int AS n FROM payments WHERE ${whereSql}`, params);
      return { total: total.n, items: rows.map(serializePayment) };
    });

    r.get<{ Params: { id: string } }>("/dashboard/payments/:id", async (req) => {
      const { merchantId, mode } = ctx(req);
      const p = await one(pool, "SELECT * FROM payments WHERE id = $1 AND merchant_id = $2 AND mode = $3", [req.params.id, merchantId, mode]);
      if (!p) throw notFound("Payment");
      const [order, events, refunds, journal, webhooks] = await Promise.all([
        one(pool, "SELECT * FROM orders WHERE id = $1", [p.order_id]),
        q(pool, "SELECT from_status, to_status, note, meta, created_at FROM payment_events WHERE payment_id = $1 ORDER BY id", [p.id]),
        q(pool, "SELECT * FROM refunds WHERE payment_id = $1 ORDER BY created_at", [p.id]),
        journalFor(merchantId, mode, `(t.reference_id = $3 OR t.reference_id IN (SELECT id FROM refunds WHERE payment_id = $3))`, [p.id]),
        q(
          pool,
          `SELECT d.id, d.status, d.attempts, d.last_response_code, e.event, d.created_at
             FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.event_id
            WHERE d.merchant_id = $1 AND d.mode = $2 AND e.payload->'payload'->'payment'->'entity'->>'id' = $3
            ORDER BY d.created_at`,
          [merchantId, mode, p.id],
        ),
      ]);
      return {
        payment: serializePayment(p),
        order: serializeOrder(order),
        timeline: events.map((e: any) => ({ ...e, created_at: toUnix(e.created_at) })),
        refunds: refunds.map(serializeRefund),
        journal,
        webhooks: webhooks.map((w: any) => ({ ...w, created_at: toUnix(w.created_at) })),
        fee_breakup: { fee_bps: config.feeBps, gst_bps: config.gstBps },
      };
    });

    r.post<{ Params: { id: string } }>("/dashboard/payments/:id/refund", async (req) => refundPayment(ctx(req), req.params.id, req.body));
    r.post<{ Params: { id: string } }>("/dashboard/payments/:id/capture", async (req) => {
      const p = await one(pool, "SELECT amount, currency FROM payments WHERE id = $1", [req.params.id]);
      if (!p) throw notFound("Payment");
      return capturePayment(ctx(req), req.params.id, { amount: p.amount, currency: p.currency.trim() });
    });

    // "Try checkout": create an order for this merchant and hand back the publishable key.
    r.post("/dashboard/test-checkout", async (req) => {
      const { merchantId, mode } = ctx(req);
      const body = parse(z.object({ amount: z.number(), description: z.string().max(80).optional() }), req.body);
      const key = await one(pool, "SELECT id FROM api_keys WHERE merchant_id = $1 AND mode = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 1", [merchantId, mode]);
      if (!key) throw badRequest(`Generate a ${mode} API key in Developers first`);
      const order = await createOrder(pool, { merchantId, mode }, { amount: body.amount, currency: "INR", notes: { source: "dashboard_try_checkout" } });
      return { order, key_id: key.id, checkout_js: `${config.publicUrl}/v1/checkout.js` };
    });

    // ── Orders & refunds
    r.get<{ Querystring: Record<string, string> }>("/dashboard/orders", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { limit, skip } = paginate(req.query);
      const params: unknown[] = [merchantId, mode];
      let filter = "";
      if (req.query.status) {
        params.push(req.query.status);
        filter += ` AND status = $${params.length}`;
      }
      if (req.query.q) {
        params.push(req.query.q.trim());
        filter += ` AND (id = $${params.length} OR receipt = $${params.length})`;
      }
      const rows = await q(pool, `SELECT * FROM orders WHERE merchant_id = $1 AND mode = $2${filter} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${skip}`, params);
      const total = await one(pool, `SELECT COUNT(*)::int AS n FROM orders WHERE merchant_id = $1 AND mode = $2${filter}`, params);
      return { total: total.n, items: rows.map(serializeOrder) };
    });

    r.get<{ Params: { id: string } }>("/dashboard/orders/:id", async (req) => {
      const { merchantId, mode } = ctx(req);
      const o = await one(pool, "SELECT * FROM orders WHERE id = $1 AND merchant_id = $2 AND mode = $3", [req.params.id, merchantId, mode]);
      if (!o) throw notFound("Order");
      const payments = await q(pool, "SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC", [o.id]);
      return { order: serializeOrder(o), payments: payments.map(serializePayment) };
    });

    r.get<{ Querystring: Record<string, string> }>("/dashboard/refunds", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { limit, skip } = paginate(req.query);
      const rows = await q(pool, `SELECT * FROM refunds WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC LIMIT ${limit} OFFSET ${skip}`, [merchantId, mode]);
      const total = await one(pool, "SELECT COUNT(*)::int AS n FROM refunds WHERE merchant_id = $1 AND mode = $2", [merchantId, mode]);
      return { total: total.n, items: rows.map(serializeRefund) };
    });

    // ── Payment links
    r.get<{ Querystring: Record<string, string> }>("/dashboard/payment-links", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { limit, skip } = paginate(req.query);
      const rows = await q(pool, `SELECT * FROM payment_links WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC LIMIT ${limit} OFFSET ${skip}`, [merchantId, mode]);
      const total = await one(pool, "SELECT COUNT(*)::int AS n FROM payment_links WHERE merchant_id = $1 AND mode = $2", [merchantId, mode]);
      return { total: total.n, items: rows.map((l: any) => serializePaymentLink(l, config.publicUrl)) };
    });
    r.post("/dashboard/payment-links", async (req) => createPaymentLink(ctx(req), req.body));
    r.post<{ Params: { id: string } }>("/dashboard/payment-links/:id/cancel", async (req) => cancelPaymentLink(ctx(req), req.params.id));

    // ── Developers: API keys
    r.get("/dashboard/keys", async (req) =>
      (await listApiKeys(ctx(req))).map((k: any) => ({ ...k, created_at: toUnix(k.created_at), revoked_at: toUnix(k.revoked_at) })),
    );
    r.post("/dashboard/keys", async (req) => createApiKey(ctx(req)));
    r.post<{ Params: { id: string } }>("/dashboard/keys/:id/revoke", async (req) => revokeApiKey(ctx(req), req.params.id));

    // ── Developers: webhooks
    r.get("/dashboard/webhooks", async (req) =>
      (await listWebhooks(ctx(req))).map((w: any) => ({ ...w, created_at: toUnix(w.created_at), secret_rotated_at: toUnix(w.secret_rotated_at) })),
    );
    r.post("/dashboard/webhooks", async (req) => createWebhook(ctx(req), req.body));
    r.patch<{ Params: { id: string } }>("/dashboard/webhooks/:id", async (req) => updateWebhook(ctx(req), req.params.id, req.body));
    r.post<{ Params: { id: string } }>("/dashboard/webhooks/:id/rotate-secret", async (req) => rotateWebhookSecret(ctx(req), req.params.id));

    r.get<{ Querystring: Record<string, string> }>("/dashboard/webhook-deliveries", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { limit, skip } = paginate(req.query);
      const params: unknown[] = [merchantId, mode];
      let filter = "";
      if (req.query.status) {
        params.push(req.query.status);
        filter += ` AND d.status = $${params.length}`;
      }
      if (req.query.endpoint_id) {
        params.push(req.query.endpoint_id);
        filter += ` AND d.endpoint_id = $${params.length}`;
      }
      const rows = await q(
        pool,
        `SELECT d.id, d.status, d.attempts, d.last_response_code, d.last_error, d.next_retry_at, d.delivered_at, d.created_at,
                e.event, e.id AS event_id, w.url
           FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.event_id JOIN webhook_endpoints w ON w.id = d.endpoint_id
          WHERE d.merchant_id = $1 AND d.mode = $2${filter}
          ORDER BY d.created_at DESC LIMIT ${limit} OFFSET ${skip}`,
        params,
      );
      const total = await one(pool, `SELECT COUNT(*)::int AS n FROM webhook_deliveries d WHERE d.merchant_id = $1 AND d.mode = $2${filter}`, params);
      return {
        total: total.n,
        items: rows.map((d: any) => ({ ...d, created_at: toUnix(d.created_at), delivered_at: toUnix(d.delivered_at), next_retry_at: toUnix(d.next_retry_at) })),
      };
    });

    r.get<{ Params: { id: string } }>("/dashboard/webhook-deliveries/:id", async (req) => {
      const { merchantId, mode } = ctx(req);
      const d = await one(
        pool,
        `SELECT d.*, e.event, e.payload, w.url FROM webhook_deliveries d
           JOIN webhook_events e ON e.id = d.event_id JOIN webhook_endpoints w ON w.id = d.endpoint_id
          WHERE d.id = $1 AND d.merchant_id = $2 AND d.mode = $3`,
        [req.params.id, merchantId, mode],
      );
      if (!d) throw notFound("Webhook delivery");
      const attempts = await q(pool, "SELECT * FROM webhook_attempts WHERE delivery_id = $1 ORDER BY id", [d.id]);
      return {
        ...d,
        created_at: toUnix(d.created_at),
        delivered_at: toUnix(d.delivered_at),
        next_retry_at: toUnix(d.next_retry_at),
        updated_at: toUnix(d.updated_at),
        attempts_log: attempts.map((a: any) => ({ ...a, created_at: toUnix(a.created_at) })),
      };
    });

    r.post<{ Params: { id: string } }>("/dashboard/webhook-deliveries/:id/retry", async (req) => {
      const { merchantId, mode } = ctx(req);
      const d = await one(pool, "SELECT id FROM webhook_deliveries WHERE id = $1 AND merchant_id = $2 AND mode = $3", [req.params.id, merchantId, mode]);
      if (!d) throw notFound("Webhook delivery");
      await enqueueWebhookDelivery(d.id, { manual: true });
      return { id: d.id, queued: true };
    });

    // ── Settlements
    r.get("/dashboard/settlements", async (req) => {
      const { merchantId, mode } = ctx(req);
      const rows = await q(pool, "SELECT * FROM settlements WHERE merchant_id = $1 AND mode = $2 ORDER BY created_at DESC LIMIT 200", [merchantId, mode]);
      const balances = await merchantBalances(pool, merchantId, mode);
      const merchant = await one(pool, "SELECT bank_account_number, bank_ifsc FROM merchants WHERE id = $1", [merchantId]);
      return {
        items: rows.map(serializeSettlement),
        unsettled: balances.filter((b: any) => b.code === "merchant_unsettled").map((b: any) => ({ currency: b.currency.trim(), balance: b.balance })),
        settled_total: rows.reduce((s: number, x: any) => s + x.amount, 0),
        bank_account: `XXXX${merchant.bank_account_number.slice(-4)}`,
        ifsc: merchant.bank_ifsc,
        schedule: { type: "T+1", cron_utc: config.settlementCron },
      };
    });

    r.post("/dashboard/settlements/on-demand", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { currency } = parse(z.object({ currency: z.string().default("INR") }), req.body ?? {});
      const s = await settleMerchant(merchantId, mode, currency, "on_demand");
      if (!s) throw badRequest("No unsettled balance available to settle");
      return s;
    });

    // Test mode only: run the T+1 batch now, treating today's captures as eligible.
    r.post("/dashboard/settlements/simulate-batch", async (req) => {
      const { merchantId, mode } = ctx(req);
      if (mode !== "test") throw badRequest("Batch simulation is only available in test mode");
      const balances = await merchantBalances(pool, merchantId, mode);
      const results = [];
      for (const b of balances.filter((x: any) => x.code === "merchant_unsettled")) {
        const s = await settleMerchant(merchantId, mode, b.currency.trim(), "scheduled", { simulateNextDay: true });
        if (s) results.push(s);
      }
      return { settled: results };
    });

    // ── Ledger
    r.get("/dashboard/ledger/accounts", async (req) => {
      const { merchantId, mode } = ctx(req);
      return merchantBalances(pool, merchantId, mode);
    });

    r.get<{ Querystring: Record<string, string> }>("/dashboard/ledger/journal", async (req) => {
      const { merchantId, mode } = ctx(req);
      const { limit, skip } = paginate(req.query, 200);
      return journalFor(merchantId, mode, "TRUE", [], limit, skip);
    });

    r.get<{ Querystring: { format?: string; from?: string; to?: string; currency?: string } }>("/dashboard/ledger/statement", async (req, reply) => {
      const { merchantId, mode } = ctx(req);
      const currency = req.query.currency ?? "INR";
      const from = req.query.from ? Number(req.query.from) : 0;
      const to = req.query.to ? Number(req.query.to) : Math.floor(Date.now() / 1000) + 1;
      const opening = await one(
        pool,
        `SELECT COALESCE(SUM(CASE e.direction WHEN 'CREDIT' THEN e.amount ELSE -e.amount END), 0) AS bal
           FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
          WHERE a.merchant_id = $1 AND a.mode = $2 AND a.code = 'merchant_unsettled' AND a.currency = $3 AND e.created_at < to_timestamp($4)`,
        [merchantId, mode, currency, from],
      );
      const rows = await q(
        pool,
        `SELECT e.id AS entry_id, e.created_at, t.id AS transaction_id, t.kind, t.reference_id, t.description, e.direction, e.amount
           FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id JOIN ledger_transactions t ON t.id = e.transaction_id
          WHERE a.merchant_id = $1 AND a.mode = $2 AND a.code = 'merchant_unsettled' AND a.currency = $3
            AND e.created_at >= to_timestamp($4) AND e.created_at < to_timestamp($5)
          ORDER BY e.id`,
        [merchantId, mode, currency, from, to],
      );
      let running = opening.bal as number;
      const lines = rows.map((r: any) => {
        running += r.direction === "CREDIT" ? r.amount : -r.amount;
        return {
          date: new Date(r.created_at).toISOString(),
          transaction_id: r.transaction_id,
          kind: r.kind,
          reference_id: r.reference_id,
          description: r.description,
          debit: r.direction === "DEBIT" ? r.amount : 0,
          credit: r.direction === "CREDIT" ? r.amount : 0,
          balance: running,
        };
      });
      const statement = { account: "Unsettled Merchant Pool", currency, mode, opening_balance: opening.bal, closing_balance: running, lines };
      if (req.query.format === "csv") {
        const header = "date,transaction_id,kind,reference_id,description,debit_minor,credit_minor,balance_minor";
        const csvEsc = (v: unknown) => {
          const s = String(v);
          return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s;
        };
        const body = [header, ...lines.map((l) => [l.date, l.transaction_id, l.kind, l.reference_id, l.description, l.debit, l.credit, l.balance].map(csvEsc).join(","))].join("\n");
        reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="openpay-statement-${mode}-${currency}.csv"`);
        return body + "\n";
      }
      if (req.query.format === "json") {
        reply.header("content-disposition", `attachment; filename="openpay-statement-${mode}-${currency}.json"`);
      }
      return statement;
    });
  });
}

/** Journal transactions (with every leg, including platform fee/GST legs) relevant to a merchant. */
async function journalFor(merchantId: string, mode: string, filter: string, extra: unknown[], limit = 100, skip = 0) {
  const txs = await q(
    pool,
    `SELECT t.id, t.kind, t.reference_id, t.description, t.created_at
       FROM ledger_transactions t WHERE t.merchant_id = $1 AND t.mode = $2 AND ${filter}
      ORDER BY t.created_at DESC LIMIT ${limit} OFFSET ${skip}`,
    [merchantId, mode, ...extra],
  );
  if (!txs.length) return [];
  const entries = await q(
    pool,
    `SELECT e.transaction_id, e.direction, e.amount, e.currency, a.code, a.name, a.type
       FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
      WHERE e.transaction_id = ANY($1) ORDER BY e.id`,
    [txs.map((t: any) => t.id)],
  );
  return txs.map((t: any) => ({
    ...t,
    created_at: toUnix(t.created_at),
    entries: entries.filter((e: any) => e.transaction_id === t.id).map(({ transaction_id, ...e }: any) => ({ ...e, currency: e.currency.trim() })),
  }));
}
