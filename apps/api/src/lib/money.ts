import { config, CURRENCIES, type Currency } from "../config.js";
import { badRequest } from "./errors.js";

/** Integer division rounding half away from zero — for non-negative integers only. */
function mulDivRound(amount: number, bps: number): number {
  const product = amount * bps;
  if (!Number.isSafeInteger(product)) throw new Error("fee computation overflow");
  return Math.floor((product + 5000) / 10000);
}

/**
 * Fee breakup for a captured amount:
 *   fee = round(amount × FEE_BPS / 10 000)    (default 2%)
 *   tax = round(fee × GST_BPS / 10 000)       (default 18% GST on the fee)
 *   net = amount − fee − tax                 (credited to the merchant)
 */
export function computeFees(amount: number) {
  assertMinorUnits(amount);
  const fee = mulDivRound(amount, config.feeBps);
  const tax = mulDivRound(fee, config.gstBps);
  return { fee, tax, net: amount - fee - tax };
}

export function assertMinorUnits(amount: unknown, field = "amount"): asserts amount is number {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
    throw badRequest(`${field} must be an integer in the smallest currency unit (e.g. paise)`, field);
  }
  if (amount < 100) throw badRequest(`${field} must be at least 100 (₹1.00)`, field);
  if (amount > config.maxAmount) throw badRequest(`${field} exceeds the maximum of ${config.maxAmount}`, field);
}

export function assertCurrency(c: unknown): asserts c is Currency {
  if (typeof c !== "string" || !(CURRENCIES as readonly string[]).includes(c)) {
    throw badRequest(`currency must be one of ${CURRENCIES.join(", ")}`, "currency");
  }
}

/** Display helper only — amounts are never converted to floats for arithmetic. */
export function formatMinor(amount: number, currency: string): string {
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const major = Math.floor(abs / 100).toLocaleString(currency === "INR" ? "en-IN" : "en-US");
  const minor = String(abs % 100).padStart(2, "0");
  const symbol = currency === "INR" ? "₹" : currency === "USD" ? "$" : `${currency} `;
  return `${sign}${symbol}${major}.${minor}`;
}

/** Minor units → "500.00" string for UPI intent `am=` parameter (no float math). */
export const minorToDecimalString = (amount: number) => `${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, "0")}`;
