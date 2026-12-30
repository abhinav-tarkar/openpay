# OpenPay

> **Archived.** This project is finished and no longer developed or updated for security. The code stays here to read and reuse. It never handled real money. My current work is at [abhinav-tarkar.github.io](https://abhinav-tarkar.github.io/).

An open-source payment gateway and financial-infrastructure platform that runs on **simulated bank rails**: the software is real and works end to end, but no real bank, card network or UPI is connected, so no real money moves. It includes a double-entry ledger, a drop-in `checkout.js`, UPI, card 3-D Secure and NetBanking simulators, signed webhooks, settlements and a merchant dashboard.

**100% free and open-source.** It uses Node.js, TypeScript, Fastify, PostgreSQL, Valkey (Redis), BullMQ, Next.js, Tailwind, Radix and Recharts. There are no SaaS dependencies, no API keys to buy and no telemetry.

> **Early stage.** OpenPay stopped at its first build. The core flows (checkout, bank simulators, refunds, ledger, webhooks, settlements) run end to end and are covered by tests, but expect features, APIs and the database schema to change. Not production-ready.

![Merchant dashboard](docs/dashboard.jpg)

> ⚠️ **No real money moves.** OpenPay routes every payment, in test mode *and* live mode, through a built-in **bank-network simulator**, and its checkout says so. Use it to learn, prototype, run hackathons or build on top of. Don't point real cards at it. See [Regulatory scope](#regulatory-scope) for what running it with real money would take.

## What's real and what's simulated

| Real, working software | Simulated |
|---|---|
| The API that merchant sites call, and the drop-in `checkout.js` | The banks, card networks (Visa, MasterCard, RuPay) and UPI (NPCI) that a real gateway connects to |
| Orders, payments, refunds and settlements stored in PostgreSQL | The customer's UPI app, the card issuer's 3-D Secure page and NetBanking logins: built-in simulator pages with fictional banks |
| The double-entry ledger, with database rules that refuse unbalanced or edited entries | Approvals and declines, which the simulator decides from the test card, PIN or button the customer uses |
| Signed webhooks with retries, idempotency keys, the payment state machine and rate limits | Settlements: they are ledger entries with a generated reference number, not bank transfers |
| The merchant dashboard, API keys, payment links and CSV/JSON statements | "Live" mode: separate keys and data, but the same simulator as test mode |
| 16 end-to-end tests against real PostgreSQL and Redis | Any money: no rupee leaves or reaches a real account |

In short, it's a working gateway with no connection to the banking system. Connecting one needs the RBI authorisation and PCI-DSS certification described in [Regulatory scope](#regulatory-scope).

---

## Quick start

```bash
./scripts/setup.sh          # Windows: powershell -File scripts/setup.ps1
docker compose up --build
```

`setup.sh` creates `.env` with freshly generated random secrets: `MASTER_KEY`, `SESSION_SECRET`, `BANK_SIM_SECRET` and `POSTGRES_PASSWORD`. Compose refuses to start without them, and the API refuses placeholder or short secrets in production, so no default secret ships in this repo.

Everything then runs on your own machine:

| Service | Port | Notes |
|---|---|---|
| Merchant dashboard | `3001` | sign in as `demo@openpay.dev` / `demo12345` (works on a local copy only) |
| API + `checkout.js` | `3000` | the SDK is served at `/v1/checkout.js` |
| Demo merchant store | `4000` | a full reference integration |

To serve it on your own domain, set `PUBLIC_API_URL`, `DASHBOARD_URL` and `CORS_ORIGINS` in `.env` and put any reverse proxy in front. The examples below use `https://pay.example.com` as the API address; swap in yours.

The ports answer only on your own machine; set `OPENPAY_BIND=0.0.0.0` to open them to your network. Once a public address is set, the demo password above stops working and the `seed` job asks for a private `DEMO_PASSWORD` of at least 12 characters.

The `seed` job creates the demo merchant, a test API key, a webhook pointing at the demo store and 40 sample payments. It is idempotent.

![Drop-in checkout on the demo store](docs/checkout.jpg)

**Test credentials**

| Method | How |
|---|---|
| Card | `4111 1111 1111 1111` (Visa), `5267 3181 8797 5449` (MasterCard), `6080 3200 0000 0002` (RuPay). Any future expiry and any CVV. OTP `123456` succeeds and `000000` fails. Any other OTP counts as a wrong attempt; you get 3 tries. |
| Card failures | `4000 0000 0000 0002` is declined by the issuer with no 3DS. `4000 0000 0000 9995` fails with insufficient funds after the OTP. |
| UPI | Show the QR and press **Open simulated UPI app**. Any 4–6 digit PIN approves. You can also **Decline (insufficient funds)** or **Simulate timeout**. |
| NetBanking | Fictional banks (Sandbox National, Testers Co-op, …). Choose **Authorize**, **Simulate bank failure** or **Cancel**. |

---

## Architecture

```
 Merchant site ──(key_id)──► checkout.js ──iframe──► /checkout/frame ──► POST /v1/payments
       │                                                    │
       │ server: Basic key_id:key_secret                    ▼ 3DS / UPI / NetBanking
       ▼                                         Bank-network simulator (/sim/*)
 POST /v1/orders ─► Fastify API ◄── signed callback ───────┘  (HMAC, BANK_SIM_SECRET)
                      │  state machine + SERIALIZABLE txns
                      ├─► PostgreSQL: orders, payments, append-only ledger, outbox
                      └─► Valkey: idempotency keys, rate limits, BullMQ
                                   │
                          Worker ◄─┘ webhooks (exponential backoff), T+1 settlements,
                                     stale-payment expiry, outbox sweeper
 Next.js dashboard ──/api/* rewrite──► /dashboard/* (httpOnly session cookie)
```

```
apps/
  api/            Fastify API, worker, migrations, seed, e2e tests
  checkout-sdk/   checkout.js (3.8 KB) + iframe UI (13.5 KB), vanilla TypeScript, esbuild
  dashboard/      Next.js App Router, Tailwind v4, shadcn-style components, Recharts
  demo-store/     Zero-dependency sample merchant (orders, signature checks, webhooks)
```

### Financial invariants, and where they are enforced

| Invariant | Implementation |
|---|---|
| **Double-entry, immutable ledger** | `ledger_entries` / `ledger_transactions` have triggers that reject `UPDATE`, `DELETE` and `TRUNCATE`. A **deferred constraint trigger** rejects any transaction whose debits ≠ credits at `COMMIT`. Balances come from the `ledger_balances` view; there is no balance column. `(kind, reference_id)` is unique, so the same capture or refund can never be posted twice. |
| **Concurrency** | Every money movement runs in `SERIALIZABLE` isolation with automatic retry on `40001`/`40P01`. Payments and ledger accounts are locked with `SELECT … FOR UPDATE`. The tests fire 6 parallel refunds at one payment and exactly the right number succeed. |
| **Idempotency** | An `Idempotency-Key` header works on every mutating POST (`/v1/orders`, `/v1/payments`, `/v1/refunds`, …). The key is held as a Redis lock while the request runs, then the response is cached for 24 h. The same key with the same body replays the response (`Idempotent-Replayed: true`). The same key with a different body returns **422**, and a key still in flight returns **409**. |
| **Strict state machine** | `created → authorized → captured → partially_refunded → refunded`, plus `created → failed`. This is enforced in code *and* by a Postgres trigger, so even manual SQL can't make an illegal move. Amount and currency are immutable. |
| **Integer-only money** | All amounts are `BIGINT` minor units (paise or cents). Fees use integer basis-point maths with half-up rounding. `int8` is parsed with a safe-integer guard, and the API rejects non-integer amounts. |
| **Cryptographic verification** | Checkout signature: `HMAC_SHA256(order_id + "\|" + payment_id, key_secret)`. Every `/v1` response carries `X-OpenPay-Signature`. Webhooks are signed with `X-Webhook-Signature = HMAC_SHA256(timestamp + "." + body, webhook_secret)` and come with `X-Webhook-Timestamp` to prevent replays. The bank simulator's callbacks are HMAC-signed too, and forged callbacks are rejected. |

### Chart of accounts

| Account | Type | Capture ₹500 | Refund ₹200 | Settlement |
|---|---|---|---|---|
| Nodal / Escrow Account | asset | **DR 50,000** | CR 20,000 | CR net |
| Unsettled Merchant Pool | liability (per merchant) | CR 48,820 | **DR 20,000** | **DR net** |
| Platform Fee Revenue (2%) | revenue | CR 1,000 | – | – |
| GST Payable (18% of fee) | liability | CR 180 | – | – |

The tests check this invariant: `Nodal Escrow = Σ Unsettled + Fee Revenue + GST Payable`. As in common Indian gateway practice, platform fees are not reversed on refunds.

### Security notes
- **API key secrets** are shown once. They are stored as a SHA-256 hash (used for auth, compared in constant time) *and* AES-256-GCM-encrypted under `MASTER_KEY`, because computing HMAC signatures needs the secret itself. A production system would keep these in an HSM or KMS.
- **Card data**: the PAN and CVV are validated (Luhn, network, expiry) and then discarded. Only the last 4 digits, IIN, network and expiry are stored, and logs redact `card` and `authorization`.
- **Dashboard**: the httpOnly session cookie sits behind a same-origin rewrite. The required `X-OP-Mode` header doubles as CSRF protection, and login and sign-up are rate-limited.
- **Webhooks**: redirects are not followed and there is a 10 s timeout. Outside development, private and loopback IPs are blocked (`WEBHOOK_ALLOW_PRIVATE_IPS`).
- **Test vs live**: keys (`op_test_…` vs `op_live_…`) and *every* row are scoped by `mode`, so the dashboard toggle switches between fully isolated data.

---

## Integrating (the demo store is the full reference)

```bash
# 1. Server: create an order
curl -u op_test_KEY:SECRET https://pay.example.com/v1/orders \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"amount": 50000, "currency": "INR", "receipt": "rcpt_1"}'
```

```html
<!-- 2. Browser: open checkout -->
<script src="https://pay.example.com/v1/checkout.js"></script>
<script>
  const op = new OpenPay({
    key: "op_test_xxxxxxxx",
    amount: 50000,            // ₹500.00
    currency: "INR",
    order_id: "order_9A33XWu170gUtm",
    name: "Acme", prefill: { email: "a@b.com", contact: "9999999999" },
    handler: (r) => { /* r.payment_id, r.order_id, r.signature → send to your server */ },
  });
  op.on("payment.failed", (r) => console.log(r.error.description));
  op.open();
</script>
```

```js
// 3. Server: verify
const expected = crypto.createHmac("sha256", KEY_SECRET).update(`${order_id}|${payment_id}`).digest("hex");
```

### API reference

| Method | Path | Auth |
|---|---|---|
| POST | `/v1/orders` · GET `/v1/orders`, `/v1/orders/:id`, `/v1/orders/:id/payments` | Basic |
| GET | `/v1/payments`, `/v1/payments/:id` | Basic |
| POST | `/v1/payments/:id/capture` (manual capture when `payment_capture: false`) | Basic |
| POST | `/v1/payments/:id/refund`, `/v1/refunds` · GET `/v1/refunds/:id` | Basic |
| POST | `/v1/payment_links` · GET `/v1/payment_links/:id` → hosted page `/pay/pl_…` | Basic |
| GET | `/v1/settlements` | Basic |
| POST | `/v1/payments` (used by the checkout iframe) | publishable `key_id` |

Errors use the shape `{"error":{"code":"BAD_REQUEST_ERROR","description":"…","field":"amount","reason":"refund_amount_exceeded"}}`.

**Webhook events:** `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `payment_link.paid`, `settlement.processed`. Delivery uses a transactional outbox (written in the same DB transaction as the state change) and BullMQ with exponential backoff (8 attempts by default). Every attempt is logged, and the dashboard has a manual **Retry**.

**Settlements:** a BullMQ job scheduler runs the **T+1** batch on `SETTLEMENT_CRON` (default 10:00 IST). Only funds captured before today (IST) are eligible, capped by the live balance. **On-demand** settlement pays out the full balance. In test mode, **Simulate tomorrow's T+1 batch** runs it immediately. Statements download as CSV or JSON with running balances.

---

## Local development (without Docker)

Needs Node 22+, PostgreSQL 14+ and Redis or Valkey 7+.

```bash
npm install
cp .env.example .env              # and export it, or set the vars in your shell
npm run build -w @openpay/checkout-sdk
npm run dev:api                   # :3000, runs migrations on start
npm run dev:worker
npm run dev:dashboard             # :3001
npm run seed                      # prints demo credentials as JSON
OPENPAY_KEY_ID=… OPENPAY_KEY_SECRET=… OPENPAY_WEBHOOK_SECRET=… npm run dev:store   # :4000
npm run test:e2e                  # 16 end-to-end tests against the running API + worker
```

The e2e suite covers the following against real Postgres and Redis:

- the card, UPI and NetBanking flows through the simulators
- idempotent replay and conflicts
- concurrent refunds
- append-only, balanced-journal and state-machine triggers
- settlement maths, payment links
- webhook signatures, retries and manual retry
- dashboard analytics
- test/live isolation

## Configuration

See `.env.example`. Secrets come from `scripts/setup.sh`. It never overwrites an existing `.env`, because changing `MASTER_KEY` later makes stored API-key and webhook secrets unreadable. Set `COOKIE_SECURE=true` when serving over HTTPS.

## Regulatory scope

OpenPay is software that simulates a payment gateway. Running and publishing it needs no license, because no real money moves.

Its money model copies a **payment aggregator (PA)**: customers' payments land in a nodal/escrow account, a fee is taken, and the rest is settled to merchants on T+1 (see the [chart of accounts](#chart-of-accounts)). Doing that with real money in India means:

- **RBI authorisation as a Payment Aggregator** under the Payment and Settlement Systems Act, 2007 and the RBI Master Direction on Regulation of Payment Aggregators (September 2025, as amended), including its net-worth, escrow-account, governance and merchant due-diligence rules.
- **PCI-DSS compliance** for any system that receives card numbers, with a vault or tokenizer and HSM-backed keys.

Plugging a licensed acquirer's API into the simulator's place does **not** remove the license requirement if funds still pass through an account you control and you settle them to merchants. That is still aggregation.

### The license-free path: orchestration

To run OpenPay with real payments without a PA license, change the money flow rather than the rails:

| | Gateway / aggregator (today's model) | Orchestration layer |
|---|---|---|
| Who collects the money | OpenPay's escrow account | The merchant's own account with a licensed PA (Razorpay, Cashfree, PayU, …) |
| Who settles to the merchant | OpenPay | The licensed PA, directly |
| What OpenPay does | Everything | Checkout, routing, idempotency, webhooks, dashboard, reconciliation |
| RBI authorisation | Needed | Not needed for OpenPay; the PA holds it |
| Card data | OpenPay in PCI-DSS scope | Handled by the PA's hosted fields or tokens |

In that model `apps/api/src/sim/*` becomes a set of adapters to each merchant's own PA account, and `settlements.ts` turns from paying out into **reconciling** the PA's settlement reports against the ledger.

This section describes the rules as I understand them and is not legal advice. Check the current RBI directions, and take legal advice, before handling real funds.

## Going further

- **Real money:** see [Regulatory scope](#regulatory-scope). In short, build PA adapters and reconciliation so funds never touch OpenPay, or obtain the licenses above.
- Ideas: multi-currency settlement, disputes and chargebacks, auto-refund of uncaptured authorizations, team members and RBAC, OpenAPI spec generation.

MIT licensed.
