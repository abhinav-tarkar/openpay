import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { one, pool } from "../db/pool.js";
import { publicKeyAuth } from "../lib/auth.js";
import { notFound } from "../lib/errors.js";
import { registerIdempotency } from "../lib/idempotency.js";
import { formatMinor } from "../lib/money.js";
import { SIM_BANKS } from "../sim/banks.js";
import { TEST_CARDS } from "../sim/cards.js";
import { orderForPaymentLink } from "../services/merchants.js";
import { checkoutStatus, createCheckoutPayment } from "../services/payments.js";
import { serializePaymentLink } from "../services/serialize.js";
import { page } from "./layout.js";
import { esc, jsonForScript } from "./util.js";

const SDK_DIST = process.env.CHECKOUT_DIST ?? fileURLToPath(new URL("../../../checkout-sdk/dist/", import.meta.url));
const assetCache = new Map<string, string>();
async function asset(name: string) {
  if (config.isProd && assetCache.has(name)) return assetCache.get(name)!;
  const body = await readFile(SDK_DIST.replace(/\/?$/, "/") + name, "utf8");
  assetCache.set(name, body);
  return body;
}

/** Public, browser-facing endpoints: the SDK, the checkout iframe and hosted payment links. */
export async function checkoutRoutes(app: FastifyInstance) {
  registerIdempotency(app);

  // ── Static SDK bundles
  for (const [route, file] of [
    ["/v1/checkout.js", "checkout.js"],
    ["/checkout/frame.js", "frame.js"],
  ] as const) {
    app.get(route, async (_req, reply) => {
      reply
        .type("application/javascript; charset=utf-8")
        .header("cache-control", config.isProd ? "public, max-age=300" : "no-cache")
        .header("access-control-allow-origin", "*");
      return asset(file);
    });
  }

  // ── The checkout iframe document
  app.get("/checkout/frame", async (_req, reply) => {
    reply.type("text/html").header("cache-control", "no-store");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenPay Checkout</title></head>
<body><div id="op-root"></div><script src="/checkout/frame.js"></script></body></html>`;
  });

  app.get<{ Querystring: { key_id?: string; order_id?: string } }>("/v1/checkout/preferences", async (req) => {
    const key = await publicKeyAuth(req.query.key_id);
    const order = await one(pool, "SELECT * FROM orders WHERE id = $1 AND merchant_id = $2 AND mode = $3", [
      req.query.order_id,
      key.merchantId,
      key.mode,
    ]);
    if (!order) throw notFound("Order");
    const merchant = await one(pool, "SELECT name FROM merchants WHERE id = $1", [key.merchantId]);
    return {
      merchant: { name: merchant.name },
      mode: key.mode,
      order: { id: order.id, amount: order.amount, currency: order.currency.trim(), status: order.status, formatted: formatMinor(order.amount, order.currency.trim()) },
      methods: { upi: order.currency.trim() === "INR", card: true, netbanking: order.currency.trim() === "INR" },
      banks: SIM_BANKS.map(({ code, name }) => ({ code, name })),
      test_cards: Object.entries(TEST_CARDS).map(([number, v]) => ({ number, label: v.label })),
    };
  });

  // Create a payment attempt for an order (called by the checkout iframe with the public key_id).
  app.post("/v1/payments", { config: { idempotent: true } }, async (req) => {
    const key = await publicKeyAuth((req.body as any)?.key_id);
    return createCheckoutPayment(key, req.body);
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>("/v1/checkout/payments/:id/status", async (req, reply) => {
    reply.header("cache-control", "no-store");
    return checkoutStatus(pool, req.params.id, String(req.query.token ?? ""));
  });

  // ── Hosted payment link page: /pay/pl_xxx
  app.get<{ Params: { id: string } }>("/pay/:id", async (req, reply) => {
    const link = await one(
      pool,
      "SELECT l.*, m.name AS merchant_name FROM payment_links l JOIN merchants m ON m.id = l.merchant_id WHERE l.id = $1",
      [req.params.id],
    );
    reply.type("text/html");
    if (!link) return reply.code(404).send(page("Link not found", `<div class="wrap"><div class="card">This payment link does not exist.</div></div>`));
    const pl = serializePaymentLink(link, config.publicUrl);
    const amount = formatMinor(pl.amount, pl.currency);
    const status =
      pl.status === "paid"
        ? `<div class="paid">✓ Paid${pl.paid_at ? ` on ${new Date(pl.paid_at * 1000).toLocaleString("en-IN")}` : ""}</div>`
        : pl.status !== "created"
          ? `<div class="err">This link is ${esc(pl.status)}.</div>`
          : `<button id="pay" class="btn btn-primary">Pay ${amount}</button><div id="msg"></div>`;
    return page(
      `Pay ${link.merchant_name}`,
      `<div class="sim-banner">${link.mode === "test" ? "TEST MODE · use test cards / simulator" : "SIMULATED PAYMENT · do not enter real card details"} · No real money moves</div>
<div class="wrap"><div class="card">
  <div class="muted">Payment request from</div>
  <h1>${esc(link.merchant_name)}</h1>
  <div class="amount">${amount}</div>
  <p>${esc(pl.description)}</p>
  ${pl.customer.name ? `<div class="row"><span>Billed to</span><b>${esc(pl.customer.name)}</b></div>` : ""}
  ${pl.reference_id ? `<div class="row"><span>Reference</span><b>${esc(pl.reference_id)}</b></div>` : ""}
  ${pl.expire_by ? `<div class="row"><span>Expires</span><b>${new Date(pl.expire_by * 1000).toLocaleString("en-IN")}</b></div>` : ""}
  ${status}
  <p class="muted" style="margin-top:16px;text-align:center">Secured by OpenPay</p>
</div></div>
<script src="/v1/checkout.js"></script>
<script>
(function () {
  var btn = document.getElementById("pay"); if (!btn) return;
  var msg = document.getElementById("msg");
  var link = ${jsonForScript({ id: pl.id, description: pl.description, customer: pl.customer, merchant: link.merchant_name })};
  btn.onclick = function () {
    btn.disabled = true; msg.textContent = "";
    fetch("/pay/" + link.id + "/order", { method: "POST" }).then(function (r) { return r.json(); }).then(function (d) {
      btn.disabled = false;
      if (d.error) { msg.className = "err"; msg.textContent = d.error.description; return; }
      var op = new OpenPay({
        key: d.key_id, order_id: d.order.id, amount: d.order.amount, currency: d.order.currency,
        name: link.merchant, description: link.description,
        prefill: { email: link.customer.email || "", contact: link.customer.contact || "" },
        handler: function () { location.reload(); }
      });
      op.on("payment.failed", function (r) { msg.className = "err"; msg.textContent = r.error.description; });
      op.open();
    }).catch(function () { btn.disabled = false; msg.className = "err"; msg.textContent = "Network error"; });
  };
})();
</script>`,
      { head: `.paid{background:#dcfce7;color:#166534;border-radius:10px;padding:12px;font-weight:600;text-align:center;margin-top:12px}` },
    );
  });

  app.post<{ Params: { id: string } }>("/pay/:id/order", async (req) => orderForPaymentLink(req.params.id));
}
