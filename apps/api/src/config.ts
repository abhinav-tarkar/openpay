import { createHash } from "node:crypto";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing required env var ${name}`);
  return v;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`Env var ${name} must be a non-negative integer`);
  return n;
}

const isProd = process.env.NODE_ENV === "production";
const devDefault = (v: string) => (isProd ? undefined : v);

/**
 * In production, refuse to start with placeholder or short secrets. Generate real ones with
 * ./scripts/setup.sh (or `openssl rand -hex 32`).
 */
function secret(name: string, devFallback: string): string {
  const v = env(name, devDefault(devFallback));
  if (isProd && (v.length < 32 || /change-me|changeme|dev-/i.test(v))) {
    throw new Error(`${name} is a placeholder or shorter than 32 characters. Run ./scripts/setup.sh to generate secrets.`);
  }
  return v;
}

// 32-byte keys are derived from whatever string is supplied, so any length works.
const derive = (s: string) => createHash("sha256").update(s).digest();

export const config = {
  isProd,
  port: int("PORT", 3000),
  host: env("HOST", "0.0.0.0"),
  databaseUrl: env("DATABASE_URL", devDefault("postgres://openpay:openpay@localhost:5432/openpay")),
  redisUrl: env("REDIS_URL", devDefault("redis://localhost:6379")),
  /** Public base URL of this API, used to build checkout, simulator and payment-link URLs. */
  publicUrl: env("PUBLIC_API_URL", "http://localhost:3000").replace(/\/$/, ""),
  dashboardUrl: env("DASHBOARD_URL", "http://localhost:3001").replace(/\/$/, ""),
  corsOrigins: env("CORS_ORIGINS", "http://localhost:3001,http://localhost:4000").split(",").map((s) => s.trim()),
  /** Encrypts API-key and webhook secrets at rest (AES-256-GCM). */
  masterKey: derive(secret("MASTER_KEY", "dev-master-key-change-me")),
  sessionSecret: derive(secret("SESSION_SECRET", "dev-session-secret-change-me")),
  /** Shared secret between the simulated bank network and the gateway (signs bank callbacks). */
  bankSimSecret: derive(secret("BANK_SIM_SECRET", "dev-bank-sim-secret-change-me")),
  cookieSecure: process.env.COOKIE_SECURE === "true",
  /** Platform fee in basis points (200 = 2.00%) and GST on the fee (1800 = 18%). */
  feeBps: int("FEE_BPS", 200),
  gstBps: int("GST_BPS", 1800),
  /** Payments left in `created` longer than this are failed with a timeout. */
  paymentTimeoutSec: int("PAYMENT_TIMEOUT_SEC", 900),
  idempotencyTtlSec: int("IDEMPOTENCY_TTL_SEC", 86400),
  webhookMaxAttempts: int("WEBHOOK_MAX_ATTEMPTS", 8),
  webhookBackoffMs: int("WEBHOOK_BACKOFF_MS", 10000),
  /** Cron (UTC) for the T+1 settlement batch. Default 04:30 UTC = 10:00 IST. */
  settlementCron: env("SETTLEMENT_CRON", "30 4 * * *"),
  rateLimitPerMin: int("RATE_LIMIT_PER_MIN", 600),
  maxAmount: int("MAX_AMOUNT", 1_000_000_000_00),
};

export type Mode = "test" | "live";
export const CURRENCIES = ["INR", "USD"] as const;
export type Currency = (typeof CURRENCIES)[number];
