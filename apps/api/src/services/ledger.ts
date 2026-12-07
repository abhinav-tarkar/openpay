import type { PoolClient } from "pg";
import type { Mode } from "../config.js";
import { one, q } from "../db/pool.js";
import { newId } from "../lib/crypto.js";

/**
 * Chart of accounts.
 *
 *  Platform (one per mode × currency)
 *    nodal_escrow        asset      Cash the gateway holds in its nodal/escrow bank account
 *    fee_revenue         revenue    Platform fees earned
 *    gst_payable         liability  GST collected on fees, owed to the tax authority
 *  Per merchant
 *    merchant_unsettled  liability  "Unsettled Merchant Pool": money owed to the merchant
 *
 * Invariant (checked by tests): nodal_escrow = Σ merchant_unsettled + fee_revenue + gst_payable
 */
export const ACCOUNTS = {
  nodal_escrow: { name: "Nodal / Escrow Account", type: "asset", scope: "platform" },
  fee_revenue: { name: "Platform Fee Revenue", type: "revenue", scope: "platform" },
  gst_payable: { name: "GST Payable", type: "liability", scope: "platform" },
  merchant_unsettled: { name: "Unsettled Merchant Pool", type: "liability", scope: "merchant" },
} as const;
export type AccountCode = keyof typeof ACCOUNTS;

export type Direction = "DEBIT" | "CREDIT";

export async function ensureAccount(
  client: PoolClient,
  code: AccountCode,
  mode: Mode,
  currency: string,
  merchantId: string | null,
): Promise<number> {
  const def = ACCOUNTS[code];
  const owner = def.scope === "platform" ? null : merchantId;
  if (def.scope === "merchant" && !owner) throw new Error(`account ${code} requires a merchant`);
  const existing = await one<{ id: number }>(
    client,
    "SELECT id FROM ledger_accounts WHERE merchant_id IS NOT DISTINCT FROM $1 AND mode = $2 AND code = $3 AND currency = $4",
    [owner, mode, code, currency],
  );
  if (existing) return existing.id;
  await client.query(
    `INSERT INTO ledger_accounts (merchant_id, mode, code, name, type, currency)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [owner, mode, code, def.name, def.type, currency],
  );
  const row = await one<{ id: number }>(
    client,
    "SELECT id FROM ledger_accounts WHERE merchant_id IS NOT DISTINCT FROM $1 AND mode = $2 AND code = $3 AND currency = $4",
    [owner, mode, code, currency],
  );
  return row!.id;
}

/**
 * Locks the account row (SELECT … FOR UPDATE) so concurrent debits against the same
 * balance are serialized, then derives the balance from the journal.
 */
export async function lockedBalance(client: PoolClient, accountId: number): Promise<number> {
  await client.query("SELECT id FROM ledger_accounts WHERE id = $1 FOR UPDATE", [accountId]);
  const row = await one<{ balance: number }>(client, "SELECT balance FROM ledger_balances WHERE account_id = $1", [
    accountId,
  ]);
  return row?.balance ?? 0;
}

export interface Leg {
  account: AccountCode;
  direction: Direction;
  amount: number;
}

export interface PostInput {
  mode: Mode;
  kind: "payment_capture" | "refund" | "settlement";
  referenceId: string;
  merchantId: string;
  currency: string;
  description: string;
  legs: Leg[];
}

/**
 * Writes one balanced journal transaction. Validated here, and again by the deferred
 * `ledger_entries_balanced` constraint trigger at COMMIT. (kind, reference_id) is unique,
 * so the same business event can never be posted twice.
 */
export async function postTransaction(client: PoolClient, input: PostInput): Promise<string> {
  const legs = input.legs.filter((l) => l.amount !== 0);
  if (legs.length < 2) throw new Error("a journal transaction needs at least two legs");
  let debits = 0;
  let credits = 0;
  for (const l of legs) {
    if (!Number.isSafeInteger(l.amount) || l.amount <= 0) throw new Error(`invalid leg amount ${l.amount}`);
    if (l.direction === "DEBIT") debits += l.amount;
    else credits += l.amount;
  }
  if (debits !== credits) throw new Error(`unbalanced journal: debits ${debits} ≠ credits ${credits}`);

  const id = newId("ltx");
  await client.query(
    `INSERT INTO ledger_transactions (id, mode, kind, reference_id, merchant_id, description)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, input.mode, input.kind, input.referenceId, input.merchantId, input.description],
  );
  for (const leg of legs) {
    const accountId = await ensureAccount(client, leg.account, input.mode, input.currency, input.merchantId);
    await client.query(
      "INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, currency) VALUES ($1, $2, $3, $4, $5)",
      [id, accountId, leg.direction, leg.amount, input.currency],
    );
  }
  return id;
}

export async function merchantBalances(db: PoolClient | import("pg").Pool, merchantId: string, mode: Mode) {
  return q(
    db,
    `SELECT account_id, code, name, type, currency, total_debits, total_credits, balance
       FROM ledger_balances WHERE merchant_id = $1 AND mode = $2 ORDER BY code, currency`,
    [merchantId, mode],
  );
}
