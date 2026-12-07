import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { sha256 } from "./crypto.js";
import { ApiError, badRequest } from "./errors.js";
import { redis } from "./redis.js";

declare module "fastify" {
  interface FastifyRequest {
    idemKey?: string;
  }
  interface FastifyContextConfig {
    idempotent?: boolean;
  }
}

interface Stored {
  state: "in_progress" | "done";
  fingerprint: string;
  statusCode?: number;
  body?: string;
}

/**
 * `Idempotency-Key` support for every mutating POST.
 *
 *  1. First request: SET NX a lock (`in_progress`) and run the handler.
 *  2. On a non-5xx response, store status + body for IDEMPOTENCY_TTL_SEC (24h).
 *  3. Retries with the same key and same body replay the stored response verbatim
 *     (`Idempotent-Replayed: true`). A different body → 422. Still running → 409.
 *  4. A 5xx releases the key so the client can retry safely.
 */
export function registerIdempotency(app: FastifyInstance) {
  app.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.method !== "POST" || !req.routeOptions.config?.idempotent) return;
    const header = req.headers["idempotency-key"];
    if (header === undefined) return;
    const key = Array.isArray(header) ? header[0] : header;
    if (!/^[\w\-:.]{8,128}$/.test(key)) throw badRequest("Idempotency-Key must be 8–128 chars of [A-Za-z0-9_-:.]", "Idempotency-Key");

    const scope = req.merchant
      ? `${req.merchant.merchantId}:${req.merchant.mode}`
      : `pk:${(req.body as any)?.key_id ?? req.ip}`;
    const redisKey = `idem:${scope}:${req.routeOptions.url}:${key}`;
    const fingerprint = sha256(`${req.method} ${req.url}\n${JSON.stringify(req.body ?? null)}`);

    const fresh: Stored = { state: "in_progress", fingerprint };
    const acquired = await redis.set(redisKey, JSON.stringify(fresh), "EX", 60, "NX");
    if (acquired) {
      req.idemKey = redisKey;
      return;
    }
    const existing = JSON.parse((await redis.get(redisKey)) ?? "null") as Stored | null;
    if (!existing) {
      throw new ApiError("IDEMPOTENCY_ERROR", "Idempotency key expired mid-request; retry", "Idempotency-Key");
    }
    if (existing.fingerprint !== fingerprint) {
      throw new ApiError(
        "IDEMPOTENCY_ERROR",
        "This Idempotency-Key was already used with a different request body",
        "Idempotency-Key",
        "idempotency_key_reused",
        422,
      );
    }
    if (existing.state === "in_progress") {
      throw new ApiError("IDEMPOTENCY_ERROR", "A request with this Idempotency-Key is still being processed", "Idempotency-Key", "request_in_progress");
    }
    reply
      .code(existing.statusCode!)
      .header("content-type", "application/json; charset=utf-8")
      .header("idempotent-replayed", "true");
    return reply.send(existing.body);
  });

  app.addHook("onSend", async (req, reply, payload) => {
    if (!req.idemKey) return payload;
    const key = req.idemKey;
    req.idemKey = undefined;
    if (reply.statusCode >= 500) {
      await redis.del(key);
    } else {
      const current = JSON.parse((await redis.get(key)) ?? "null") as Stored | null;
      const done: Stored = {
        state: "done",
        fingerprint: current?.fingerprint ?? "",
        statusCode: reply.statusCode,
        body: typeof payload === "string" ? payload : JSON.stringify(payload),
      };
      await redis.set(key, JSON.stringify(done), "EX", config.idempotencyTtlSec);
    }
    return payload;
  });
}
