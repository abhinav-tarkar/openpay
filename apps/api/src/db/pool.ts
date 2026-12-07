import pg from "pg";
import { config } from "../config.js";

// BIGINT (int8) columns hold money in minor units. Parse to JS numbers, but refuse
// anything outside the safe-integer range rather than silently losing precision.
pg.types.setTypeParser(20, (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`int8 value ${v} exceeds safe integer range`);
  return n;
});
// NUMERIC (from SUM over bigint) — same rule.
pg.types.setTypeParser(1700, (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`numeric value ${v} is not a safe integer`);
  return n;
});

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });

export type Db = pg.PoolClient | pg.Pool;

export async function q<T extends pg.QueryResultRow = any>(db: Db, text: string, params: unknown[] = []) {
  return (await db.query<T>(text, params)).rows;
}

export async function one<T extends pg.QueryResultRow = any>(db: Db, text: string, params: unknown[] = []) {
  const rows = await q<T>(db, text, params);
  return rows[0] as T | undefined;
}

export interface TxContext {
  client: pg.PoolClient;
  /** Side effects (queue jobs, cache writes) that must only run once the transaction has committed. */
  afterCommit(fn: () => Promise<void> | void): void;
}

type Isolation = "read committed" | "repeatable read" | "serializable";

/**
 * Runs `fn` inside a transaction. Serialization failures (40001) and deadlocks (40P01)
 * are retried with jittered backoff, so callers can safely use SERIALIZABLE isolation
 * for every ledger posting.
 */
export async function withTx<T>(
  fn: (tx: TxContext) => Promise<T>,
  opts: { isolation?: Isolation; retries?: number } = {},
): Promise<T> {
  const isolation = opts.isolation ?? "serializable";
  const retries = opts.retries ?? 5;
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    const hooks: Array<() => Promise<void> | void> = [];
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation.toUpperCase()}`);
      const result = await fn({ client, afterCommit: (h) => hooks.push(h) });
      await client.query("COMMIT");
      client.release();
      for (const h of hooks) {
        try {
          await h();
        } catch (err) {
          // Post-commit hooks are best-effort; the outbox sweeper recovers anything lost here.
          console.error("afterCommit hook failed", err);
        }
      }
      return result;
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      const retryable = err?.code === "40001" || err?.code === "40P01";
      if (retryable && attempt < retries) {
        await new Promise((r) => setTimeout(r, 20 * 2 ** attempt + Math.random() * 30));
        continue;
      }
      throw err;
    }
  }
}
