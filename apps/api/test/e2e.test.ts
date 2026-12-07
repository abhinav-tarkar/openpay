/**
 * End-to-end test against a running API + worker (real Postgres and Redis).
 *   API_URL=http://localhost:3000 npx tsx --test test/e2e.test.ts
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import pg from "pg";

const API = process.env.API_URL ?? "http://localhost:3000";
const HOOK_PORT = Number(process.env.HOOK_PORT ?? 4555);
const HOOK_HOST = process.env.HOOK_HOST ?? "localhost";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://openpay:openpay@localhost:5432/openpay" });

let cookie = "";
let keyId = "";
let keySecret = "";
let webhookSecret = "";
const received: Array<{ event: string; body: any; valid: boolean }> = [];
let failNextHooks = 0;
let hookServer: Server;

const hmac = (k: string, d: string) => createHmac("sha256", k).update(d).digest("hex");
const basic = () => "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");

async function dash(path: string, init: RequestInit = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { "content-type": "application/json", "x-op-mode": "test", cookie, ...(init.headers ?? {}) },
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function v1(path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: basic(), "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text, headers: res.headers };
}

async function checkoutPay(orderId: string, details: Record<string, unknown>) {
  const res = await fetch(`${API}/v1/payments`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ key_id: keyId, order_id: orderId, email: "buyer@example.com", contact: "9999999999", ...details }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** Plays the customer: submits a simulator form and follows redirects back through the gateway. */
async function simDecide(simUrl: string, form: Record<string, string>) {
  const u = new URL(simUrl);
  const t = u.searchParams.get("t")!;
  const pid = u.pathname.split("/").pop()!;
  let res = await fetch(`${API}/sim/${pid}/decide`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ t, ...form }).toString(),
  });
  let hops = 0;
  while (res.status === 303 && res.headers.get("location")?.startsWith("/v1/gateway/") && hops++ < 3) {
    res = await fetch(new URL(res.headers.get("location")!, API), { redirect: "manual" });
  }
  return { status: res.status, html: await res.text(), location: res.headers.get("location") };
}

async function status(pid: string, token: string) {
  return (await fetch(`${API}/v1/checkout/payments/${pid}/status?token=${token}`)).json() as Promise<any>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean | Promise<boolean>, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(200);
  }
  throw new Error("timed out waiting");
}

async function newOrder(amount = 50000, extra: object = {}) {
  const r = await v1("/v1/orders", { amount, currency: "INR", ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

async function cardPayment(amount = 50000, pan = "4111111111111111") {
  const order = await newOrder(amount);
  const p = await checkoutPay(order.id, { method: "card", card: { number: pan, expiry_month: 12, expiry_year: 2030, cvv: "123" } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  await simDecide(p.body.next_action.url, { scenario: "otp", otp: "123456" });
  return { order, payment: p.body.payment, token: p.body.checkout_token };
}

before(async () => {
  hookServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (failNextHooks > 0) {
        failNextHooks--;
        res.writeHead(500).end("boom");
        return;
      }
      const ts = String(req.headers["x-webhook-timestamp"]);
      const valid = hmac(webhookSecret, `${ts}.${raw}`) === req.headers["x-webhook-signature"];
      received.push({ event: String(req.headers["x-webhook-event"]), body: JSON.parse(raw), valid });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => hookServer.listen(HOOK_PORT, r));

  const email = `e2e-${Date.now()}@example.com`;
  const s = await dash("/dashboard/auth/signup", { method: "POST", body: JSON.stringify({ name: "E2E Store", email, password: "correct-horse-battery" }) });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const k = await dash("/dashboard/keys", { method: "POST", body: "{}" });
  keyId = k.body.key_id;
  keySecret = k.body.key_secret;
  assert.match(keyId, /^op_test_[0-9A-Za-z]{14}$/);
  const w = await dash("/dashboard/webhooks", { method: "POST", body: JSON.stringify({ url: `http://${HOOK_HOST}:${HOOK_PORT}/hooks`, events: ["*"] }) });
  webhookSecret = w.body.secret;
  assert.ok(webhookSecret.startsWith("whsec_"));
});

after(async () => {
  hookServer.close();
  await db.end();
});

test("API key secret is stored hashed + encrypted, never in plaintext", async () => {
  const row = (await db.query("SELECT * FROM api_keys WHERE id = $1", [keyId])).rows[0];
  assert.notEqual(row.secret_hash, keySecret);
  assert.ok(!row.secret_enc.includes(keySecret));
  assert.equal(row.secret_hash.length, 64);
  const bad = await fetch(`${API}/v1/orders`, { headers: { authorization: "Basic " + Buffer.from(`${keyId}:wrong`).toString("base64") } });
  assert.equal(bad.status, 401);
});

test("orders: idempotency key replays, rejects a different body, and responses are signed", async () => {
  const key = randomUUID();
  const a = await v1("/v1/orders", { amount: 50000, currency: "INR", receipt: `rcpt-${key.slice(0, 8)}` }, { "idempotency-key": key });
  const b = await v1("/v1/orders", { amount: 50000, currency: "INR", receipt: `rcpt-${key.slice(0, 8)}` }, { "idempotency-key": key });
  assert.equal(a.status, 200);
  assert.equal(b.body.id, a.body.id);
  assert.equal(b.headers.get("idempotent-replayed"), "true");
  const c = await v1("/v1/orders", { amount: 99900, currency: "INR" }, { "idempotency-key": key });
  assert.equal(c.status, 422);
  assert.equal(a.headers.get("x-openpay-signature"), hmac(keySecret, a.text));
});

test("orders: integer-only amounts are enforced", async () => {
  assert.equal((await v1("/v1/orders", { amount: 500.5, currency: "INR" })).status, 400);
  assert.equal((await v1("/v1/orders", { amount: "50000", currency: "INR" })).status, 400);
  assert.equal((await v1("/v1/orders", { amount: 50, currency: "INR" })).status, 400);
});

test("card + 3DS: wrong OTP retries, then success → captured with 2% fee + 18% GST and a valid signature", async () => {
  const order = await newOrder(50000);
  const p = await checkoutPay(order.id, { method: "card", card: { number: "4111 1111 1111 1111", expiry_month: 12, expiry_year: 30, cvv: "123" } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.payment.status, "created");
  assert.equal(p.body.payment.card.network, "Visa");
  assert.equal(p.body.payment.card.last4, "1111");
  assert.equal(p.body.next_action.type, "3ds_challenge");

  const wrong = await simDecide(p.body.next_action.url, { scenario: "otp", otp: "111111" });
  assert.match(wrong.location ?? "", /Incorrect%20OTP/);
  const ok = await simDecide(p.body.next_action.url, { scenario: "otp", otp: "123456" });
  assert.equal(ok.status, 200);

  const s = await status(p.body.payment.id, p.body.checkout_token);
  assert.equal(s.status, "captured");
  assert.equal(s.signature, hmac(keySecret, `${order.id}|${p.body.payment.id}`));

  const pay = (await v1(`/v1/payments/${p.body.payment.id}`)).body;
  assert.equal(pay.fee, 1000);
  assert.equal(pay.tax, 180);
  assert.equal(pay.net_amount, 48820);
  assert.ok(/^\d{12}$/.test(pay.acquirer_data.rrn));
  assert.equal((await v1(`/v1/orders/${order.id}`)).body.status, "paid");

  // PAN and CVV are never stored.
  const raw = JSON.stringify((await db.query("SELECT * FROM payments WHERE id = $1", [pay.id])).rows[0]);
  assert.ok(!raw.includes("4111111111111111") && !raw.includes('"123"'));
});

test("card: OTP 000000 fails; issuer-declined card fails without 3DS; bad Luhn is rejected", async () => {
  const o1 = await newOrder(10000);
  const p1 = await checkoutPay(o1.id, { method: "card", card: { number: "5267318187975449", expiry_month: 1, expiry_year: 2031, cvv: "321" } });
  assert.equal(p1.body.payment.card.network, "MasterCard");
  await simDecide(p1.body.next_action.url, { scenario: "otp", otp: "000000" });
  assert.equal((await status(p1.body.payment.id, p1.body.checkout_token)).error.reason, "authentication_failed");

  const o2 = await newOrder(10000);
  const p2 = await checkoutPay(o2.id, { method: "card", card: { number: "4000000000000002", expiry_month: 1, expiry_year: 2031, cvv: "321" } });
  assert.equal(p2.body.payment.status, "failed");
  assert.equal(p2.body.payment.error_reason, "card_declined");

  const p3 = await checkoutPay(o2.id, { method: "card", card: { number: "4111111111111112", expiry_month: 1, expiry_year: 2031, cvv: "321" } });
  assert.equal(p3.status, 400);
  assert.equal(p3.body.error.reason, "invalid_card_number");

  const p4 = await checkoutPay(o2.id, { method: "card", card: { number: "6080320000000002", expiry_month: 1, expiry_year: 2020, cvv: "321" } });
  assert.equal(p4.body.error.reason, "card_expired");
});

test("UPI: QR intent is generated; approve → captured; insufficient funds → failed", async () => {
  const o = await newOrder(25000);
  const p = await checkoutPay(o.id, { method: "upi", upi: { flow: "qr" } });
  assert.equal(p.body.next_action.type, "upi");
  assert.match(p.body.next_action.intent_url, /^upi:\/\/pay\?pa=.*@opsim&pn=E2E%20Store&tr=pay_\w+&am=250\.00&cu=INR/);
  assert.ok(p.body.next_action.qr_data_url.startsWith("data:image/png;base64,"));
  await simDecide(p.body.next_action.simulator_url, { scenario: "approve", pin: "1234" });
  assert.equal((await status(p.body.payment.id, p.body.checkout_token)).status, "captured");

  const o2 = await newOrder(25000);
  const p2 = await checkoutPay(o2.id, { method: "upi", upi: { flow: "collect", vpa: "buyer@okbank" } });
  await simDecide(p2.body.next_action.simulator_url, { scenario: "insufficient_funds" });
  const s2 = await status(p2.body.payment.id, p2.body.checkout_token);
  assert.equal(s2.status, "failed");
  assert.equal(s2.error.reason, "insufficient_funds");
  // The order is still payable after a failed attempt.
  const retry = await checkoutPay(o2.id, { method: "upi", upi: { flow: "qr" } });
  await simDecide(retry.body.next_action.simulator_url, { scenario: "timeout" });
  assert.equal((await status(retry.body.payment.id, retry.body.checkout_token)).error.reason, "payment_timed_out");
});

test("NetBanking: signed bank response → captured; forged callback is rejected", async () => {
  const o = await newOrder(75000);
  const p = await checkoutPay(o.id, { method: "netbanking", bank: "SNBK" });
  const forged = await fetch(`${API}/v1/gateway/callback?payment_id=${p.body.payment.id}&status=success&rrn=1&bank_ref=x&reason=&description=&ts=${Math.floor(Date.now() / 1000)}&sig=deadbeef`);
  assert.equal(forged.status, 400);
  assert.equal((await status(p.body.payment.id, p.body.checkout_token)).status, "created");
  await simDecide(p.body.next_action.url, { scenario: "approve" });
  const pay = (await v1(`/v1/payments/${p.body.payment.id}`)).body;
  assert.equal(pay.status, "captured");
  assert.match(pay.acquirer_data.bank_transaction_id, /^SNBK\d{10}$/);
  // A paid order cannot be paid again.
  const again = await checkoutPay(o.id, { method: "netbanking", bank: "SNBK" });
  assert.equal(again.body.error.reason, "order_already_paid");
});

test("refunds: partial → partially_refunded, over-refund rejected, remainder → refunded", async () => {
  const { payment } = await cardPayment(50000);
  const r1 = await v1(`/v1/payments/${payment.id}/refund`, { amount: 20000 }, { "idempotency-key": randomUUID() });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal((await v1(`/v1/payments/${payment.id}`)).body.status, "partially_refunded");
  const over = await v1(`/v1/refunds`, { payment_id: payment.id, amount: 30001 });
  assert.equal(over.body.error.reason, "refund_amount_exceeded");
  const r2 = await v1(`/v1/refunds`, { payment_id: payment.id });
  assert.equal(r2.body.amount, 30000);
  const after = (await v1(`/v1/payments/${payment.id}`)).body;
  assert.equal(after.status, "refunded");
  assert.equal(after.amount_refunded, 50000);
  assert.equal(after.refund_status, "full");
  assert.equal((await v1(`/v1/refunds`, { payment_id: payment.id, amount: 100 })).status, 400);
});

test("refunds: 6 concurrent refunds of 15000 on a 50000 payment → exactly 3 succeed", async () => {
  const { payment } = await cardPayment(50000);
  const results = await Promise.all(Array.from({ length: 6 }, () => v1(`/v1/payments/${payment.id}/refund`, { amount: 15000 })));
  assert.equal(results.filter((r) => r.status === 200).length, 3, JSON.stringify(results.map((r) => r.body)));
  const p = (await v1(`/v1/payments/${payment.id}`)).body;
  assert.equal(p.amount_refunded, 45000);
  assert.equal(p.status, "partially_refunded");
});

test("refunds: idempotent retry of the same refund does not refund twice", async () => {
  const { payment } = await cardPayment(30000);
  const key = randomUUID();
  const [a, b] = await Promise.all([
    v1(`/v1/payments/${payment.id}/refund`, { amount: 10000 }, { "idempotency-key": key }),
    v1(`/v1/payments/${payment.id}/refund`, { amount: 10000 }, { "idempotency-key": key }),
  ]);
  const ok = [a, b].filter((r) => r.status === 200);
  assert.equal(ok.length, 1, "one request runs, the concurrent duplicate gets 409");
  const c = await v1(`/v1/payments/${payment.id}/refund`, { amount: 10000 }, { "idempotency-key": key });
  assert.equal(c.body.id, ok[0].body.id);
  assert.equal((await v1(`/v1/payments/${payment.id}`)).body.amount_refunded, 10000);
});

test("ledger: append-only, every transaction balanced, escrow equals liabilities + revenue", async () => {
  await assert.rejects(db.query("UPDATE ledger_entries SET amount = amount + 1 WHERE id = (SELECT min(id) FROM ledger_entries)"), /append-only/);
  await assert.rejects(db.query("DELETE FROM ledger_entries"), /append-only/);
  await assert.rejects(db.query("TRUNCATE ledger_entries CASCADE"), /append-only/);

  // An unbalanced journal is rejected at COMMIT by the deferred constraint trigger.
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const acct = (await c.query("SELECT id FROM ledger_accounts WHERE code = 'nodal_escrow' AND mode = 'test' LIMIT 1")).rows[0];
    await c.query("INSERT INTO ledger_transactions (id, mode, kind, reference_id, description) VALUES ('ltx_bad', 'test', 'refund', 'bad', 'x')");
    await c.query("INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, currency) VALUES ('ltx_bad', $1, 'DEBIT', 100, 'INR')", [acct.id]);
    await assert.rejects(c.query("COMMIT"), /unbalanced ledger transaction/);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }

  const unbalanced = await db.query(`
    SELECT transaction_id FROM ledger_entries GROUP BY transaction_id
    HAVING SUM(CASE direction WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0`);
  assert.equal(unbalanced.rowCount, 0);

  const b = await db.query(`
    SELECT mode, currency,
      SUM(balance) FILTER (WHERE code = 'nodal_escrow') AS escrow,
      SUM(balance) FILTER (WHERE code IN ('merchant_unsettled', 'fee_revenue', 'gst_payable')) AS claims
    FROM ledger_balances GROUP BY mode, currency`);
  for (const row of b.rows) assert.equal(Number(row.escrow), Number(row.claims), `${row.mode}/${row.currency}`);
});

test("state machine: illegal transitions are refused by the database itself", async () => {
  const { payment } = await cardPayment(10000);
  await assert.rejects(db.query("UPDATE payments SET status = 'created' WHERE id = $1", [payment.id]), /illegal payment transition/);
  await assert.rejects(db.query("UPDATE payments SET status = 'failed' WHERE id = $1", [payment.id]), /illegal payment transition/);
  await assert.rejects(db.query("UPDATE payments SET amount = 1 WHERE id = $1", [payment.id]), /immutable/);
});

test("settlements: on-demand settlement empties the unsettled pool and keeps the books balanced", async () => {
  const before = (await dash("/dashboard/settlements")).body;
  const unsettled = before.unsettled.find((u: any) => u.currency === "INR").balance;
  assert.ok(unsettled > 0);
  const s = await dash("/dashboard/settlements/on-demand", { method: "POST", body: "{}" });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.amount, unsettled);
  assert.match(s.body.utr, /^OPSM\d{18}$/);
  const afterS = (await dash("/dashboard/settlements")).body;
  assert.equal(afterS.unsettled.find((u: any) => u.currency === "INR").balance, 0);
  const again = await dash("/dashboard/settlements/on-demand", { method: "POST", body: "{}" });
  assert.equal(again.status, 400);

  // T+1 batch only settles funds captured before today (unless simulating the next day).
  await cardPayment(20000);
  const t1 = await dash("/dashboard/settlements/simulate-batch", { method: "POST", body: "{}" });
  assert.equal(t1.body.settled[0].amount, 20000 - 400 - 72);

  const csv = await fetch(`${API}/dashboard/ledger/statement?format=csv`, { headers: { cookie, "x-op-mode": "test" } });
  const text = await csv.text();
  assert.match(text.split("\n")[0], /^date,transaction_id,kind/);
  assert.ok(text.includes("settlement"));
});

test("payment links: hosted page → order → paid; link becomes paid", async () => {
  const l = await v1("/v1/payment_links", { amount: 49900, currency: "INR", description: "Consulting session", customer: { name: "Asha" } });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.match(l.body.short_url, /\/pay\/pl_\w{14}$/);
  const pageRes = await fetch(l.body.short_url);
  assert.match(await pageRes.text(), /Consulting session/);
  const o = (await (await fetch(`${API}/pay/${l.body.id}/order`, { method: "POST" })).json()) as any;
  assert.equal(o.key_id, keyId);
  const p = await checkoutPay(o.order.id, { method: "card", card: { number: "4111111111111111", expiry_month: 12, expiry_year: 2030, cvv: "123" } });
  await simDecide(p.body.next_action.url, { scenario: "otp", otp: "123456" });
  const link = (await v1(`/v1/payment_links/${l.body.id}`)).body;
  assert.equal(link.status, "paid");
  assert.equal(link.payment_id, p.body.payment.id);
});

test("webhooks: signed, delivered, and retried with backoff after failures", async () => {
  const expected = ["payment.authorized", "payment.captured", "payment.failed", "order.paid", "refund.processed", "payment_link.paid", "settlement.processed"];
  await waitFor(() => expected.every((e) => received.some((r) => r.event === e)));
  assert.ok(received.every((r) => r.valid), "every webhook signature verifies");
  const events = new Set(received.map((r) => r.event));
  for (const e of expected) assert.ok(events.has(e), `received ${e}`);

  failNextHooks = 2;
  const { payment } = await cardPayment(10000);
  await waitFor(() => received.some((r) => r.event === "payment.captured" && r.body.payload.payment.entity.id === payment.id), 30000);
  let retried: any;
  await waitFor(async () => {
    const deliveries = (await dash("/dashboard/webhook-deliveries?count=100")).body.items;
    retried = deliveries.find((d: any) => d.attempts >= 2 && d.status === "delivered");
    return !!retried;
  });
  const detail = (await dash(`/dashboard/webhook-deliveries/${retried.id}`)).body;
  assert.equal(detail.attempts_log[0].response_code, 500);

  // Manual retry from the dashboard.
  const before = received.length;
  await dash(`/dashboard/webhook-deliveries/${retried.id}/retry`, { method: "POST", body: "{}" });
  await waitFor(() => received.length > before);
});

test("dashboard: overview analytics and payment detail drawer data", async () => {
  const o = (await dash("/dashboard/overview?days=30")).body;
  assert.ok(o.gpv > 0);
  assert.ok(o.success_rate > 0 && o.success_rate < 100);
  assert.deepEqual(o.by_method.map((m: any) => m.method).sort(), ["card", "netbanking", "upi"]);
  assert.equal(o.series.length, 30);

  const list = (await dash("/dashboard/payments?status=refunded")).body;
  assert.ok(list.total >= 1);
  const d = (await dash(`/dashboard/payments/${list.items[0].id}`)).body;
  assert.ok(d.timeline.length >= 4);
  assert.ok(d.journal.some((t: any) => t.kind === "payment_capture" && t.entries.length === 4));
  assert.ok(d.journal.some((t: any) => t.kind === "refund"));

  // Live mode is fully isolated from test data.
  const live = await fetch(`${API}/dashboard/payments`, { headers: { cookie, "x-op-mode": "live" } });
  assert.equal(((await live.json()) as any).total, 0);
});
