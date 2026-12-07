import Fastify from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import rateLimit from "@fastify/rate-limit";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { ApiError } from "./lib/errors.js";
import { redis } from "./lib/redis.js";
import { checkoutRoutes } from "./routes/checkout.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { simRoutes } from "./routes/sim.js";
import { v1Routes } from "./routes/v1.js";

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      // Never log credentials or card data.
      redact: ["req.headers.authorization", "req.headers.cookie", "req.body.card", "req.body.password"],
    },
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });

  await app.register(cookie);
  await app.register(formbody);
  await app.register(cors, { origin: config.corsOrigins, credentials: true });
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimitPerMin,
    timeWindow: "1 minute",
    redis,
    nameSpace: "op-rl:",
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      if (auth?.startsWith("Basic ")) return `key:${Buffer.from(auth.slice(6), "base64").toString().split(":")[0]}`;
      return `ip:${req.ip}`;
    },
    errorResponseBuilder: (_req, ctx) =>
      new ApiError("RATE_LIMIT_ERROR", `Too many requests, retry after ${Math.ceil(ctx.ttl / 1000)}s`),
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "strict-origin-when-cross-origin");
    // Simulator pages and the checkout frame are embedded in iframes; nothing else should be.
    if (!req.url.startsWith("/checkout/frame") && !req.url.startsWith("/sim/") && !req.url.startsWith("/v1/gateway/")) {
      reply.header("x-frame-options", "DENY");
    }
    return payload;
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ApiError) return reply.code(err.statusCode).send(err.toJSON());
    if (err.statusCode === 429) return reply.code(429).send(new ApiError("RATE_LIMIT_ERROR", err.message).toJSON());
    if (err.validation || (err.statusCode && err.statusCode < 500)) {
      return reply.code(err.statusCode ?? 400).send(new ApiError("BAD_REQUEST_ERROR", err.message).toJSON());
    }
    if (err.code === "23514") {
      // check_violation raised by a DB invariant (state machine, balanced ledger, …)
      req.log.warn({ err }, "database invariant rejected a write");
      return reply.code(400).send(new ApiError("BAD_REQUEST_ERROR", "Request violates a financial invariant", undefined, "invariant_violation").toJSON());
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send(new ApiError("SERVER_ERROR", "Something went wrong on our side").toJSON());
  });

  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send(new ApiError("NOT_FOUND_ERROR", `Route ${req.method} ${req.url.split("?")[0]} not found`).toJSON()),
  );

  app.get("/", async () => ({
    name: "OpenPay API",
    docs: "https://github.com/your-org/openpay#api",
    checkout_js: `${config.publicUrl}/v1/checkout.js`,
  }));

  app.get("/favicon.ico", { config: { rateLimit: false } }, async (_req, reply) => reply.code(204).send());

  app.get("/health", { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await pool.query("SELECT 1");
      await redis.ping();
      return { status: "ok" };
    } catch (err) {
      return reply.code(503).send({ status: "degraded", error: String(err) });
    }
  });

  await app.register(v1Routes);
  await app.register(checkoutRoutes);
  await app.register(simRoutes);
  await app.register(dashboardRoutes);
  return app;
}
