import type { FastifyInstance, FastifyReply } from "fastify";
import { one, pool } from "../db/pool.js";
import { bankCallbackSignature, randomDigits, safeEqual, simToken } from "../lib/crypto.js";
import { formatMinor } from "../lib/money.js";
import { redis } from "../lib/redis.js";
import { findBank } from "../sim/banks.js";
import { applyBankResult } from "../services/payments.js";
import { page, simBanner } from "./layout.js";
import { esc, jsonForScript } from "./util.js";

/**
 * The "acquirer / bank network" side. These pages stand in for the customer's UPI app, the card
 * issuer's 3-D Secure ACS, and a bank's NetBanking portal. When the customer decides, the
 * simulated bank signs its response with BANK_SIM_SECRET and sends the browser to the gateway's
 * callback, which verifies that signature before changing any payment state.
 */
export async function simRoutes(app: FastifyInstance) {
  async function loadForSim(id: string, t: unknown, reply: FastifyReply) {
    if (typeof t !== "string" || !safeEqual(t, simToken(id))) {
      reply.code(403).type("text/html").send(page("Forbidden", `<div class="wrap"><div class="card">Invalid simulator link.</div></div>`));
      return null;
    }
    const p = await one(
      pool,
      `SELECT p.*, m.name AS merchant_name FROM payments p JOIN merchants m ON m.id = p.merchant_id WHERE p.id = $1`,
      [id],
    );
    if (!p) {
      reply.code(404).type("text/html").send(page("Not found", `<div class="wrap"><div class="card">Payment not found.</div></div>`));
      return null;
    }
    if (p.status !== "created") {
      reply.type("text/html").send(donePage(p.id, p.status === "failed" ? "failed" : "success", "This payment has already been processed."));
      return null;
    }
    return p;
  }

  // ── UPI: the customer's phone
  app.get<{ Params: { id: string }; Querystring: { t?: string } }>("/sim/upi/:id", async (req, reply) => {
    const p = await loadForSim(req.params.id, req.query.t, reply);
    if (!p) return;
    const vpa = p.method_details?.vpa;
    reply.type("text/html").send(
      page(
        "OPSIM UPI",
        `${simBanner("UPI app")}
<div class="phone">
  <div class="notch"></div>
  <div class="app-head"><span class="logo">◎</span> OPSIM UPI</div>
  <div class="screen">
    <div class="muted">${vpa ? `Collect request to <b>${esc(vpa)}</b>` : "Paying"}</div>
    <div class="payee">${esc(p.merchant_name)}</div>
    <div class="amount">${formatMinor(p.amount, p.currency.trim())}</div>
    <div class="muted">Txn <code>${esc(p.id)}</code></div>
    <form method="post" action="/sim/${esc(p.id)}/decide">
      <input type="hidden" name="t" value="${esc(req.query.t)}">
      <label for="pin">Enter UPI PIN</label>
      <input id="pin" name="pin" type="password" inputmode="numeric" pattern="\\d{4,6}" maxlength="6" placeholder="••••" required autofocus>
      <button class="btn btn-primary" name="scenario" value="approve">Approve · Pay</button>
    </form>
    <form method="post" action="/sim/${esc(p.id)}/decide">
      <input type="hidden" name="t" value="${esc(req.query.t)}">
      <button class="btn btn-danger" name="scenario" value="insufficient_funds">Decline · Insufficient funds</button>
      <button class="btn btn-ghost" name="scenario" value="timeout">Simulate timeout</button>
    </form>
    <div class="hint">Any 4–6 digit PIN approves.</div>
  </div>
</div>`,
        {
          head: `.phone{max-width:340px;margin:20px auto;background:#0f172a;border-radius:36px;padding:14px;box-shadow:0 20px 40px rgba(0,0,0,.25)}
                 .notch{width:90px;height:18px;background:#000;border-radius:0 0 12px 12px;margin:-14px auto 8px}
                 .app-head{color:#fff;font-weight:700;padding:6px 10px 12px;font-size:15px}.logo{color:#22d3ee}
                 .screen{background:#fff;border-radius:24px;padding:20px}.payee{font-weight:700;font-size:17px;margin-top:4px}`,
        },
      ),
    );
  });

  // ── Card: issuer ACS 3-D Secure challenge
  app.get<{ Params: { id: string }; Querystring: { t?: string; e?: string } }>("/sim/acs/:id", async (req, reply) => {
    const p = await loadForSim(req.params.id, req.query.t, reply);
    if (!p) return;
    const d = p.method_details ?? {};
    reply.type("text/html").send(
      page(
        "3-D Secure verification",
        `${simBanner("Card issuer ACS · 3-D Secure 2")}
<div class="wrap"><div class="card">
  <div style="display:flex;justify-content:space-between;align-items:center">
    <h1>Verify your payment</h1><span class="net">${esc(d.network)}</span>
  </div>
  <p class="muted">A one-time password was "sent" to the mobile number registered with card ending <b>${esc(d.last4)}</b>.</p>
  <div class="row"><span>Merchant</span><b>${esc(p.merchant_name)}</b></div>
  <div class="row"><span>Amount</span><b>${formatMinor(p.amount, p.currency.trim())}</b></div>
  <div class="row"><span>Card</span><b>${esc(d.network)} •••• ${esc(d.last4)}</b></div>
  ${req.query.e ? `<div class="err">${esc(req.query.e)}</div>` : ""}
  <form method="post" action="/sim/${esc(p.id)}/decide">
    <input type="hidden" name="t" value="${esc(req.query.t)}">
    <input type="hidden" name="scenario" value="otp">
    <label for="otp">One-time password</label>
    <input id="otp" name="otp" inputmode="numeric" maxlength="6" pattern="\\d{6}" placeholder="6-digit OTP" required autofocus autocomplete="one-time-code">
    <button class="btn btn-primary">Submit OTP</button>
  </form>
  <form method="post" action="/sim/${esc(p.id)}/decide">
    <input type="hidden" name="t" value="${esc(req.query.t)}">
    <button class="btn btn-ghost" name="scenario" value="cancel">Cancel payment</button>
  </form>
  <div class="hint"><b>123456</b> → success · <b>000000</b> → authentication failure · anything else → wrong OTP (3 tries)</div>
</div></div>`,
        { head: `.net{font-size:12px;font-weight:700;background:#0f172a;color:#fff;border-radius:6px;padding:3px 8px}` },
      ),
    );
  });

  // ── NetBanking: fictional bank login
  app.get<{ Params: { id: string }; Querystring: { t?: string } }>("/sim/netbanking/:id", async (req, reply) => {
    const p = await loadForSim(req.params.id, req.query.t, reply);
    if (!p) return;
    const bank = findBank(p.method_details?.bank) ?? { code: "SNBK", name: "Sandbox Bank", color: "#1d4ed8" };
    reply.type("text/html").send(
      page(
        `${bank.name} (simulated)`,
        `${simBanner(`${bank.name} NetBanking`)}
<div class="bank-head" style="background:${esc(bank.color)}">${esc(bank.name)} <small>· simulated NetBanking</small></div>
<div class="wrap"><div class="card">
  <h1>Authorize payment</h1>
  <div class="row"><span>Pay to</span><b>${esc(p.merchant_name)}</b></div>
  <div class="row"><span>Amount</span><b>${formatMinor(p.amount, p.currency.trim())}</b></div>
  <div class="row"><span>Reference</span><code>${esc(p.id)}</code></div>
  <form method="post" action="/sim/${esc(p.id)}/decide">
    <input type="hidden" name="t" value="${esc(req.query.t)}">
    <label>Simulator user ID</label>
    <input name="user" value="sim_customer" readonly>
    <p class="muted">No password is needed or collected: this is a simulator, not a bank.</p>
    <button class="btn btn-primary" name="scenario" value="approve" style="background:${esc(bank.color)}">Authorize payment</button>
    <button class="btn btn-danger" name="scenario" value="bank_failure">Simulate bank failure</button>
    <button class="btn btn-ghost" name="scenario" value="cancel">Cancel and return</button>
  </form>
</div></div>`,
        { head: `.bank-head{color:#fff;font-weight:700;padding:16px 20px;font-size:17px}.bank-head small{font-weight:400;opacity:.8}` },
      ),
    );
  });

  // ── The bank decides, signs its response and hands the browser back to the gateway.
  app.post<{ Params: { id: string }; Body: Record<string, string> }>("/sim/:id/decide", async (req, reply) => {
    const body = req.body ?? {};
    const p = await loadForSim(req.params.id, body.t, reply);
    if (!p) return;
    const scenario = String(body.scenario ?? "");
    let outcome: { status: "success" | "failure"; reason?: string; description?: string };

    if (p.method === "card") {
      if (scenario === "cancel") outcome = { status: "failure", reason: "payment_cancelled", description: "Payment was cancelled by the customer" };
      else {
        const otp = String(body.otp ?? "");
        if (otp === "123456") {
          outcome =
            p.method_details?.sim_outcome === "insufficient_funds"
              ? { status: "failure", reason: "insufficient_funds", description: "Payment declined: insufficient funds" }
              : { status: "success" };
        } else if (otp === "000000") {
          outcome = { status: "failure", reason: "authentication_failed", description: "3-D Secure authentication failed" };
        } else {
          const tries = await redis.incr(`acs:tries:${p.id}`);
          await redis.expire(`acs:tries:${p.id}`, 3600);
          if (tries < 3) {
            const e = encodeURIComponent(`Incorrect OTP. ${3 - tries} attempt${3 - tries === 1 ? "" : "s"} left.`);
            return reply.redirect(`/sim/acs/${p.id}?t=${encodeURIComponent(body.t)}&e=${e}`, 303);
          }
          outcome = { status: "failure", reason: "otp_attempts_exceeded", description: "Too many incorrect OTP attempts" };
        }
      }
    } else if (p.method === "upi") {
      if (scenario === "approve") {
        if (!/^\d{4,6}$/.test(String(body.pin ?? ""))) {
          return reply.redirect(`/sim/upi/${p.id}?t=${encodeURIComponent(body.t)}`, 303);
        }
        outcome = { status: "success" };
      } else if (scenario === "insufficient_funds") {
        outcome = { status: "failure", reason: "insufficient_funds", description: "UPI payment declined: insufficient funds in account" };
      } else {
        outcome = { status: "failure", reason: "payment_timed_out", description: "UPI request expired before the customer approved it" };
      }
    } else {
      if (scenario === "approve") outcome = { status: "success" };
      else if (scenario === "bank_failure") outcome = { status: "failure", reason: "bank_technical_error", description: "The bank could not process the payment" };
      else outcome = { status: "failure", reason: "payment_cancelled", description: "Payment was cancelled by the customer at the bank" };
    }

    const fields: Record<string, string> = {
      payment_id: p.id,
      status: outcome.status,
      rrn: outcome.status === "success" ? randomDigits(12) : "",
      bank_ref: `${p.method === "netbanking" ? p.method_details?.bank ?? "BANK" : "OPSIM"}${randomDigits(10)}`,
      reason: outcome.reason ?? "",
      description: outcome.description ?? "",
      ts: String(Math.floor(Date.now() / 1000)),
    };
    const qs = new URLSearchParams({ ...fields, sig: bankCallbackSignature(fields) });
    return reply.redirect(`/v1/gateway/callback?${qs}`, 303);
  });

  // ── Gateway: verify the bank's signed response, then move the payment through the state machine.
  app.get<{ Querystring: Record<string, string> }>("/v1/gateway/callback", async (req, reply) => {
    const { sig, ...fields } = req.query;
    const keys = ["payment_id", "status", "rrn", "bank_ref", "reason", "description", "ts"];
    const clean: Record<string, string> = {};
    for (const k of keys) clean[k] = String(fields[k] ?? "");
    const fresh = Math.abs(Date.now() / 1000 - Number(clean.ts)) < 300;
    if (!sig || !safeEqual(sig, bankCallbackSignature(clean)) || !fresh) {
      return reply.code(400).type("text/html").send(page("Invalid callback", `<div class="wrap"><div class="card">Bank response signature is invalid or expired.</div></div>`));
    }
    const result = await applyBankResult(clean.payment_id, {
      status: clean.status === "success" ? "success" : "failure",
      rrn: clean.rrn || undefined,
      bank_reference: clean.bank_ref || undefined,
      error_code: "BAD_REQUEST_ERROR",
      error_reason: clean.reason || undefined,
      error_description: clean.description || undefined,
    });
    const ok = result.status !== "failed";
    reply
      .type("text/html")
      .send(donePage(result.id, ok ? "success" : "failed", ok ? "Payment approved. You can return to the merchant." : result.error_description));
  });
}

function donePage(paymentId: string, status: "success" | "failed", message: string) {
  const ok = status === "success";
  return page(
    ok ? "Payment approved" : "Payment failed",
    `<div class="wrap"><div class="card" style="text-align:center">
  <div style="font-size:44px">${ok ? "✅" : "❌"}</div>
  <h1>${ok ? "Approved" : "Payment failed"}</h1>
  <p class="muted">${esc(message)}</p>
  <p class="muted"><code>${esc(paymentId)}</code></p>
</div></div>
<script>
  // Tell the checkout frame (parent of the challenge iframe, or the opener of a popup) we are done.
  (function () {
    var msg = { type: "openpay:sim-complete", payment_id: ${jsonForScript(paymentId)}, status: ${jsonForScript(status)} };
    try { if (window.parent !== window) window.parent.postMessage(msg, location.origin); } catch (e) {}
    try { if (window.opener) window.opener.postMessage(msg, location.origin); } catch (e) {}
  })();
</script>`,
  );
}
