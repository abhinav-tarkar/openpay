import type { Mode } from "../config.js";
import { one, pool, q, withTx } from "../db/pool.js";
import { newId, randomDigits } from "../lib/crypto.js";
import { emitEvent } from "./events.js";
import { ensureAccount, lockedBalance, postTransaction } from "./ledger.js";
import { serializeSettlement } from "./serialize.js";

/**
 * Moves funds out of the merchant's Unsettled Merchant Pool to their bank account.
 *
 *   DEBIT  merchant_unsettled   (we owe the merchant less)
 *   CREDIT nodal_escrow         (cash leaves the escrow account via NEFT/IMPS, simulated)
 *
 * `scheduled` (T+1): only funds captured before the start of today (IST) are eligible, minus
 *   anything already settled, capped by the live balance (refunds may have reduced it).
 *   With `simulateNextDay`, the cutoff is "now" — handy for demos in test mode.
 * `on_demand`: the full current balance.
 */
export async function settleMerchant(
  merchantId: string,
  mode: Mode,
  currency: string,
  type: "scheduled" | "on_demand",
  opts: { simulateNextDay?: boolean } = {},
) {
  return withTx(async (tx) => {
    const merchant = await one(tx.client, "SELECT * FROM merchants WHERE id = $1", [merchantId]);
    if (!merchant) return null;
    const accountId = await ensureAccount(tx.client, "merchant_unsettled", mode, currency, merchantId);
    const balance = await lockedBalance(tx.client, accountId);
    if (balance <= 0) return null;

    let eligible = balance;
    if (type === "scheduled") {
      const cutoffSql = opts.simulateNextDay
        ? "now()"
        : "(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";
      const row = await one<{ pre_cutoff_net: number; settled: number }>(
        tx.client,
        `SELECT
           COALESCE(SUM(CASE e.direction WHEN 'CREDIT' THEN e.amount ELSE -e.amount END)
                    FILTER (WHERE t.kind <> 'settlement' AND e.created_at < ${cutoffSql}), 0) AS pre_cutoff_net,
           COALESCE(SUM(e.amount) FILTER (WHERE t.kind = 'settlement' AND e.direction = 'DEBIT'), 0) AS settled
         FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
         WHERE e.account_id = $1`,
        [accountId],
      );
      eligible = Math.min(balance, row!.pre_cutoff_net - row!.settled);
    }
    if (eligible <= 0) return null;

    const settlementId = newId("setl");
    const ltx = await postTransaction(tx.client, {
      mode,
      kind: "settlement",
      referenceId: settlementId,
      merchantId,
      currency,
      description: `${type === "scheduled" ? "T+1" : "On-demand"} settlement ${settlementId} to A/c XXXX${merchant.bank_account_number.slice(-4)}`,
      legs: [
        { account: "merchant_unsettled", direction: "DEBIT", amount: eligible },
        { account: "nodal_escrow", direction: "CREDIT", amount: eligible },
      ],
    });
    const s = await one(
      tx.client,
      `INSERT INTO settlements (id, merchant_id, mode, amount, currency, type, utr, bank_account_number, ledger_transaction_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [settlementId, merchantId, mode, eligible, currency, type, `OPSM${randomDigits(18)}`, merchant.bank_account_number, ltx],
    );
    const json = serializeSettlement(s);
    await emitEvent(tx, merchantId, mode, "settlement.processed", { settlement: { entity: json } });
    return json;
  });
}

/** The batch the worker runs on SETTLEMENT_CRON: every merchant, every mode and currency. */
export async function runScheduledSettlements(opts: { simulateNextDay?: boolean; mode?: Mode } = {}) {
  const accounts = await q<{ merchant_id: string; mode: Mode; currency: string }>(
    pool,
    `SELECT merchant_id, mode, currency FROM ledger_accounts
      WHERE code = 'merchant_unsettled' AND ($1::op_mode IS NULL OR mode = $1)`,
    [opts.mode ?? null],
  );
  const done = [];
  for (const a of accounts) {
    try {
      const s = await settleMerchant(a.merchant_id, a.mode, a.currency.trim(), "scheduled", opts);
      if (s) done.push(s);
    } catch (err) {
      console.error(`settlement failed for ${a.merchant_id}/${a.mode}/${a.currency}`, err);
    }
  }
  return done;
}
