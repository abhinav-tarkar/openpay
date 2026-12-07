import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { config } from "../config.js";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Unbiased random base62 string. */
export function randomId(len = 14): string {
  let out = "";
  for (let i = 0; i < len; i++) out += ALPHABET[randomInt(62)];
  return out;
}

export const newId = (prefix: string, len = 14) => `${prefix}_${randomId(len)}`;

export function randomDigits(len: number): string {
  let out = String(randomInt(1, 10));
  while (out.length < len) out += randomInt(10);
  return out;
}

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

export const hmacHex = (key: string | Buffer, data: string | Buffer) =>
  createHmac("sha256", key).update(data).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** AES-256-GCM envelope: base64(iv | tag | ciphertext). */
export function encrypt(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.masterKey, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

export function decrypt(envelope: string): string {
  const buf = Buffer.from(envelope, "base64");
  const decipher = createDecipheriv("aes-256-gcm", config.masterKey, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}

const SCRYPT = { N: 16384, r: 8, p: 1 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(password, Buffer.from(salt, "base64"), expected.length, { N: +N, r: +r, p: +p });
  return timingSafeEqual(key, expected);
}

/**
 * Checkout payment signature the merchant verifies server-side:
 *   HMAC_SHA256(order_id + "|" + payment_id, key_secret)
 */
export const paymentSignature = (orderId: string, paymentId: string, keySecret: string) =>
  hmacHex(keySecret, `${orderId}|${paymentId}`);

/** Webhook signature: HMAC_SHA256(timestamp + "." + raw_body, webhook_secret). */
export const webhookSignature = (secret: string, timestamp: string, body: string) =>
  hmacHex(secret, `${timestamp}.${body}`);

/** Capability token that lets a browser open the simulator pages for one payment. */
export const simToken = (paymentId: string) => hmacHex(config.bankSimSecret, `sim:${paymentId}`).slice(0, 32);

/** Signature the simulated bank network puts on its callback; the gateway verifies it. */
export const bankCallbackSignature = (fields: Record<string, string>) =>
  hmacHex(
    config.bankSimSecret,
    Object.keys(fields)
      .sort()
      .map((k) => `${k}=${fields[k]}`)
      .join("&"),
  );
