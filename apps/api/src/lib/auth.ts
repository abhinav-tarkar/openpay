import type { FastifyReply, FastifyRequest } from "fastify";
import { SignJWT, jwtVerify } from "jose";
import { config, type Mode } from "../config.js";
import { one, pool } from "../db/pool.js";
import { safeEqual, sha256 } from "./crypto.js";
import { badRequest, unauthorized } from "./errors.js";

export interface AuthedMerchant {
  merchantId: string;
  mode: Mode;
  /** Set for API-key (Basic) auth: used to sign the response body. */
  keyId?: string;
  keySecret?: string;
  via: "api_key" | "public_key" | "session";
}

declare module "fastify" {
  interface FastifyRequest {
    merchant?: AuthedMerchant;
  }
}

const KEY_RE = /^op_(test|live)_[0-9A-Za-z]{14}$/;

/** Server-to-server auth: `Authorization: Basic base64(key_id:key_secret)`. */
export async function basicAuth(req: FastifyRequest) {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Basic ")) throw unauthorized("Use HTTP Basic auth with your key_id and key_secret");
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  const keyId = decoded.slice(0, sep);
  const secret = decoded.slice(sep + 1);
  if (sep < 0 || !KEY_RE.test(keyId) || !secret) throw unauthorized("The API key provided is invalid");
  const row = await one(pool, "SELECT merchant_id, mode, secret_hash, status FROM api_keys WHERE id = $1", [keyId]);
  // Compare hashes in constant time even when the key is unknown, to avoid a timing oracle.
  const ok = safeEqual(sha256(secret), row?.secret_hash ?? "0".repeat(64)) && row?.status === "active";
  if (!row || !ok) throw unauthorized("The API key provided is invalid");
  req.merchant = { merchantId: row.merchant_id, mode: row.mode, keyId, keySecret: secret, via: "api_key" };
}

/** Browser-side auth with the publishable key_id only (checkout). */
export async function publicKeyAuth(keyId: unknown): Promise<AuthedMerchant> {
  if (typeof keyId !== "string" || !KEY_RE.test(keyId)) throw badRequest("key_id is invalid", "key_id");
  const row = await one(pool, "SELECT merchant_id, mode FROM api_keys WHERE id = $1 AND status = 'active'", [keyId]);
  if (!row) throw unauthorized("The key_id provided is invalid or revoked");
  return { merchantId: row.merchant_id, mode: row.mode, keyId, via: "public_key" };
}

// ───────────────────────────── Dashboard sessions ─────────────────────────────

export const SESSION_COOKIE = "op_session";

export async function issueSession(reply: FastifyReply, merchantId: string) {
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(merchantId)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(config.sessionSecret);
  reply.setCookie(SESSION_COOKIE, jwt, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    path: "/",
    maxAge: 7 * 24 * 3600,
  });
}

/**
 * Dashboard auth: JWT in an httpOnly cookie. Every request must also send `X-OP-Mode`, a custom
 * header that a cross-site form cannot set — this doubles as CSRF protection.
 */
export async function sessionAuth(req: FastifyRequest) {
  const mode = req.headers["x-op-mode"];
  if (mode !== "test" && mode !== "live") throw badRequest("X-OP-Mode header must be 'test' or 'live'");
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) throw unauthorized("Not signed in");
  try {
    const { payload } = await jwtVerify(token, config.sessionSecret, { algorithms: ["HS256"] });
    if (!payload.sub) throw new Error("no subject");
    req.merchant = { merchantId: payload.sub, mode, via: "session" };
  } catch {
    throw unauthorized("Session expired, please sign in again");
  }
}
