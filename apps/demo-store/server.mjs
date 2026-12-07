// OpenPay demo merchant ("Chai & Co."): a reference integration with zero dependencies.
//   1. Server creates an order with key_id:key_secret (+ Idempotency-Key)
//   2. Browser opens checkout.js with the publishable key_id
//   3. Server verifies HMAC_SHA256(order_id|payment_id, key_secret) and re-fetches the payment
//   4. Server verifies webhooks: HMAC_SHA256(timestamp.body, webhook_secret), 5-minute tolerance
import { createServer } from "node:http";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";

const PORT = Number(process.env.PORT ?? 4000);
const API = (process.env.OPENPAY_API_URL ?? "http://localhost:3000").replace(/\/$/, ""); // server → API
const PUBLIC_API = (process.env.OPENPAY_PUBLIC_URL ?? API).replace(/\/$/, ""); // browser → API
const KEYS_FILE = process.env.OPENPAY_KEYS_FILE ?? "/shared/demo-keys.json";

function creds() {
  if (process.env.OPENPAY_KEY_ID && process.env.OPENPAY_KEY_SECRET) {
    return { key_id: process.env.OPENPAY_KEY_ID, key_secret: process.env.OPENPAY_KEY_SECRET, webhook_secret: process.env.OPENPAY_WEBHOOK_SECRET ?? "" };
  }
  if (existsSync(KEYS_FILE)) return JSON.parse(readFileSync(KEYS_FILE, "utf8"));
  return null;
}

const PRODUCTS = {
  masala: { name: "Masala Chai Tin (250g)", amount: 34900, emoji: "🫖" },
  kettle: { name: "Copper Tea Kettle", amount: 189900, emoji: "🍵" },
  subscription: { name: "3-month Tea Subscription", amount: 99900, emoji: "📦" },
};

const webhookLog = [];
const hmac = (key, data) => createHmac("sha256", key).update(data).digest("hex");
const safeEq = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const rupees = (p) => `₹${Math.floor(p / 100).toLocaleString("en-IN")}.${String(p % 100).padStart(2, "0")}`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function openpay(path, body, c) {
  const res = await fetch(API + path, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: "Basic " + Buffer.from(`${c.key_id}:${c.key_secret}`).toString("base64"),
      "content-type": "application/json",
      ...(body ? { "idempotency-key": randomUUID() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  // Every API response is signed with our key secret — verify before trusting it.
  if (res.headers.get("x-openpay-signature") !== hmac(c.key_secret, text)) throw new Error("OpenPay response signature mismatch");
  const json = JSON.parse(text);
  if (!res.ok) throw new Error(json.error?.description ?? `OpenPay error ${res.status}`);
  return json;
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });

const send = (res, code, type, body) => res.writeHead(code, { "content-type": type }).end(body);
const json = (res, code, obj) => send(res, code, "application/json", JSON.stringify(obj));

function layout(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:ui-sans-serif,system-ui,sans-serif;background:#fffbf5;color:#1c1917}
header{display:flex;justify-content:space-between;align-items:center;padding:18px 28px;border-bottom:1px solid #f0e6d8;background:#fff}
header b{font-size:18px}header a{color:#9a3412;font-size:14px;margin-left:16px}
main{max-width:980px;margin:0 auto;padding:28px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:18px}
.p{background:#fff;border:1px solid #f0e6d8;border-radius:16px;padding:22px}
.e{font-size:54px}.n{font-weight:600;margin:10px 0 4px}.a{font-size:20px;font-weight:700;color:#9a3412}
button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:10px;background:#9a3412;color:#fff;font-weight:600;font-size:15px;cursor:pointer}
button:disabled{opacity:.6}
.note{background:#fef3c7;border-radius:12px;padding:14px 18px;margin-bottom:22px;font-size:14px;line-height:1.5}
.ok{background:#dcfce7;border-radius:12px;padding:18px}.bad{background:#fee2e2;border-radius:12px;padding:18px}
code,pre{font-family:ui-monospace,Menlo,monospace;font-size:12px}pre{background:#1c1917;color:#fafaf9;padding:12px;border-radius:10px;overflow:auto}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{text-align:left;padding:8px;border-bottom:1px solid #f0e6d8}
</style></head><body>
<header><b>🫖 Chai &amp; Co. <small style="font-weight:400;color:#78716c">· OpenPay demo merchant</small></b><nav><a href="/">Shop</a><a href="/webhooks">Webhook log</a></nav></header>
<main>${body}</main></body></html>`;
}

function shop(c) {
  if (!c) {
    return layout("Setup needed", `<div class="note"><b>No API keys configured.</b><br>
      Run the seed (<code>docker compose run --rm seed</code>) or set <code>OPENPAY_KEY_ID</code>, <code>OPENPAY_KEY_SECRET</code> and <code>OPENPAY_WEBHOOK_SECRET</code>.</div>`);
  }
  const cards = Object.entries(PRODUCTS)
    .map(([id, p]) => `<div class="p"><div class="e">${p.emoji}</div><div class="n">${esc(p.name)}</div><div class="a">${rupees(p.amount)}</div><button data-id="${id}">Buy now</button></div>`)
    .join("");
  return layout(
    "Chai & Co.",
    `<div class="note">Test mode. Pay with card <code>4111 1111 1111 1111</code> (OTP <code>123456</code>), the UPI simulator, or a simulated bank. No real money moves.</div>
<div class="grid">${cards}</div>
<div id="result" style="margin-top:24px"></div>
<script src="${PUBLIC_API}/v1/checkout.js"></script>
<script>
document.querySelectorAll("button[data-id]").forEach(function (btn) {
  btn.onclick = async function () {
    btn.disabled = true;
    var out = document.getElementById("result");
    try {
      var r = await fetch("/api/order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ product: btn.dataset.id }) });
      var o = await r.json();
      if (!r.ok) throw new Error(o.error);
      var op = new OpenPay({
        key: o.key_id, order_id: o.order_id, amount: o.amount, currency: "INR",
        name: "Chai & Co.", description: o.name, theme: { color: "#9a3412" },
        prefill: { email: "priya@example.com", contact: "9876543210" },
        handler: async function (resp) {
          var v = await fetch("/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(resp) });
          var vr = await v.json();
          out.innerHTML = vr.verified
            ? '<div class="ok"><b>✅ Payment verified on our server.</b><br>Payment <code>' + vr.payment.id + '</code> · ' + vr.payment.status + ' · method ' + vr.payment.method + '</div>'
            : '<div class="bad"><b>Signature verification failed.</b> ' + (vr.error || "") + '</div>';
        },
        modal: { ondismiss: function () { btn.disabled = false; } }
      });
      op.on("payment.failed", function (resp) { out.innerHTML = '<div class="bad"><b>Payment failed:</b> ' + resp.error.description + '</div>'; });
      op.open();
    } catch (e) { out.innerHTML = '<div class="bad">' + e.message + '</div>'; }
    btn.disabled = false;
  };
});
</script>`,
  );
}

function webhooksPage() {
  const rows = webhookLog
    .map((w) => `<tr><td>${esc(w.at)}</td><td><code>${esc(w.event)}</code></td><td>${w.valid ? "✅ valid" : "❌ " + esc(w.reason)}</td><td><code>${esc(w.entity)}</code></td></tr>`)
    .join("");
  return layout(
    "Webhook log",
    `<h2>Webhooks received</h2><p style="color:#78716c;font-size:14px">Each request is verified with HMAC-SHA256 over <code>timestamp.body</code>. This page refreshes every 3s.</p>
     <table><tr><th>Received</th><th>Event</th><th>Signature</th><th>Entity</th></tr>${rows || '<tr><td colspan="4">None yet — make a purchase.</td></tr>'}</table>
     <script>setTimeout(function(){location.reload()},3000)</script>`,
  );
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const c = creds();
  try {
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, "text/html; charset=utf-8", shop(c));
    if (req.method === "GET" && url.pathname === "/webhooks") return send(res, 200, "text/html; charset=utf-8", webhooksPage());
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });

    if (req.method === "POST" && url.pathname === "/api/order") {
      if (!c) return json(res, 503, { error: "Store has no API keys configured" });
      const { product } = JSON.parse((await readBody(req)) || "{}");
      const p = PRODUCTS[product];
      if (!p) return json(res, 400, { error: "Unknown product" });
      // The amount always comes from the server's catalogue, never from the browser.
      const order = await openpay("/v1/orders", { amount: p.amount, currency: "INR", receipt: `cc_${randomUUID().slice(0, 12)}`, notes: { product } }, c);
      return json(res, 200, { order_id: order.id, amount: order.amount, key_id: c.key_id, name: p.name });
    }

    if (req.method === "POST" && url.pathname === "/api/verify") {
      const { payment_id, order_id, signature } = JSON.parse((await readBody(req)) || "{}");
      if (![payment_id, order_id, signature].every((v) => typeof v === "string")) return json(res, 400, { verified: false, error: "missing fields" });
      const expected = hmac(c.key_secret, `${order_id}|${payment_id}`);
      if (!safeEq(expected, signature)) return json(res, 400, { verified: false, error: "bad signature" });
      const payment = await openpay(`/v1/payments/${encodeURIComponent(payment_id)}`, null, c);
      const ok = payment.order_id === order_id && ["captured", "authorized"].includes(payment.status);
      return json(res, ok ? 200 : 400, { verified: ok, payment });
    }

    if (req.method === "POST" && url.pathname === "/webhooks") {
      const raw = await readBody(req);
      const ts = String(req.headers["x-webhook-timestamp"] ?? "");
      const sig = String(req.headers["x-webhook-signature"] ?? "");
      let valid = false;
      let reason = "";
      if (!c?.webhook_secret) reason = "no webhook secret configured";
      else if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) reason = "timestamp outside tolerance";
      else if (!safeEq(hmac(c.webhook_secret, `${ts}.${raw}`), sig)) reason = "signature mismatch";
      else valid = true;
      const body = JSON.parse(raw || "{}");
      const ent = body.payload && Object.values(body.payload)[0]?.entity;
      webhookLog.unshift({ at: new Date().toLocaleTimeString("en-IN"), event: body.event, valid, reason, entity: ent?.id ?? "" });
      webhookLog.length = Math.min(webhookLog.length, 100);
      // Respond 2xx only for authentic events; OpenPay retries anything else.
      return send(res, valid ? 200 : 400, "text/plain", valid ? "ok" : reason);
    }
    send(res, 404, "text/plain", "Not found");
  } catch (err) {
    console.error(err);
    json(res, 500, { error: String(err.message ?? err) });
  }
});

server.listen(PORT, () => console.log(`demo store on http://localhost:${PORT} (API ${API})`));
