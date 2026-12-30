/**
 * Idempotent demo seed: a merchant you can sign in as, a test API key, a webhook pointing at the
 * demo store, and (optionally) sample payments pushed through the real payment flow.
 *
 *   node dist/scripts/seed.js [--payments 40] [--out /shared/demo-keys.json]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { migrate } from "../db/migrate.js";
import { one, pool } from "../db/pool.js";
import { decrypt, encrypt, hashPassword, newId, randomDigits, randomId, sha256 } from "../lib/crypto.js";
import { config } from "../config.js";
import { DEMO_EMAIL, demoPassword, isLocalInstall } from "../lib/demo.js";
import { redis } from "../lib/redis.js";
import { applyBankResult, createCheckoutPayment, createOrder, refundPayment } from "../services/payments.js";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const EMAIL = process.env.DEMO_EMAIL || DEMO_EMAIL;
const LOCAL = isLocalInstall(config.publicUrl, config.dashboardUrl);
const PASSWORD = demoPassword(process.env.DEMO_PASSWORD, LOCAL);
const WEBHOOK_URL = process.env.DEMO_WEBHOOK_URL ?? "http://localhost:4000/webhooks";

async function main() {
  await migrate(() => {});
  let m = await one(pool, "SELECT id FROM merchants WHERE email = $1", [EMAIL]);
  if (!m) {
    m = await one(
      pool,
      `INSERT INTO merchants (id, name, email, password_hash, bank_account_number, bank_ifsc) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [newId("acc"), "Demo Store", EMAIL, await hashPassword(PASSWORD), randomDigits(14), "OPSM0000001"],
    );
  }
  const merchantId: string = m.id;
  // Seeded earlier with another password: use the one that is set now.
  if (process.env.DEMO_PASSWORD) await pool.query("UPDATE merchants SET password_hash = $2 WHERE id = $1", [merchantId, await hashPassword(PASSWORD)]);

  let key = await one(pool, "SELECT id, secret_enc FROM api_keys WHERE merchant_id = $1 AND mode = 'test' AND status = 'active' ORDER BY created_at LIMIT 1", [merchantId]);
  if (!key) {
    const id = `op_test_${randomId(14)}`;
    const secret = randomId(24);
    await pool.query("INSERT INTO api_keys (id, merchant_id, mode, secret_hash, secret_enc, secret_last4) VALUES ($1, $2, 'test', $3, $4, $5)", [
      id, merchantId, sha256(secret), encrypt(secret), secret.slice(-4),
    ]);
    key = { id, secret_enc: encrypt(secret) };
  }

  let hook = await one(pool, "SELECT id, secret_enc FROM webhook_endpoints WHERE merchant_id = $1 AND mode = 'test' AND url = $2", [merchantId, WEBHOOK_URL]);
  if (!hook) {
    const secret = `whsec_${randomId(32)}`;
    hook = await one(pool, "INSERT INTO webhook_endpoints (id, merchant_id, mode, url, secret_enc) VALUES ($1, $2, 'test', $3, $4) RETURNING id, secret_enc", [
      newId("wh"), merchantId, WEBHOOK_URL, encrypt(secret),
    ]);
  }

  const creds = {
    merchant_id: merchantId,
    dashboard_login: { email: EMAIL, password: PASSWORD },
    key_id: key.id as string,
    key_secret: decrypt(key.secret_enc),
    webhook_secret: decrypt(hook.secret_enc),
  };

  const n = Number(arg("payments") ?? 0);
  const existing = await one(pool, "SELECT COUNT(*)::int AS n FROM payments WHERE merchant_id = $1", [merchantId]);
  if (n > 0 && existing.n === 0) {
    const ctx = { merchantId, mode: "test" as const };
    for (let i = 0; i < n; i++) {
      const amount = (Math.floor(Math.random() * 4900) + 100) * 100;
      const order = await createOrder(pool, ctx, { amount, currency: "INR", receipt: `seed-${i}` });
      const r = Math.random();
      const method = r < 0.55 ? "upi" : r < 0.85 ? "card" : "netbanking";
      const body: any = { key_id: creds.key_id, order_id: order.id, method, email: `customer${i}@example.com`, contact: `98${randomDigits(8)}` };
      if (method === "card") body.card = { number: Math.random() < 0.5 ? "4111111111111111" : "5267318187975449", expiry_month: 12, expiry_year: 2030, cvv: "123", name: "Seed Customer" };
      if (method === "upi") body.upi = { flow: "qr" };
      if (method === "netbanking") body.bank = ["SNBK", "TCBK", "MMBK", "DMBK"][i % 4];
      const { payment } = await createCheckoutPayment(ctx, body);
      const fail = Math.random() < 0.14;
      await applyBankResult(payment.id, fail
        ? { status: "failure", error_reason: method === "upi" ? "insufficient_funds" : "authentication_failed", error_description: "Simulated failure (seed data)" }
        : { status: "success" });
      if (!fail && Math.random() < 0.12) await refundPayment(ctx, payment.id, { amount: Math.floor(amount / 2) });
    }
    console.error(`seeded ${n} payments`);
  }

  const out = arg("out");
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(creds, null, 2), { mode: 0o600 });
    console.error(`demo credentials written to ${out}`);
  } else {
    console.log(JSON.stringify(creds, null, 2));
  }
}

main()
  .then(async () => {
    await pool.end();
    redis.disconnect();
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
