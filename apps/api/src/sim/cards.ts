import { badRequest } from "../lib/errors.js";

export type CardNetwork = "Visa" | "MasterCard" | "RuPay";

export function luhnValid(pan: string): boolean {
  if (!/^\d{12,19}$/.test(pan)) return false;
  let sum = 0;
  let double = false;
  for (let i = pan.length - 1; i >= 0; i--) {
    let d = pan.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** IIN-range network detection. RuPay is checked first because some of its ranges overlap Discover/Maestro. */
export function detectNetwork(pan: string): CardNetwork | null {
  if (/^(508[5-9]|60(69|7[0-9]|8[0-4]|8[5-9])|6521|6522|81[89]|82[0-2])/.test(pan)) return "RuPay";
  if (/^4/.test(pan)) return "Visa";
  const p2 = Number(pan.slice(0, 2));
  const p4 = Number(pan.slice(0, 4));
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return "MasterCard";
  return null;
}

/**
 * Test cards understood by the simulated issuer. Any other Luhn-valid Visa/MasterCard/RuPay
 * number behaves like a normal successful card (OTP 123456 approves, 000000 declines).
 */
export const TEST_CARDS: Record<string, { label: string; outcome: "success" | "declined" | "insufficient_funds" }> = {
  "4111111111111111": { label: "Visa · success", outcome: "success" },
  "5267318187975449": { label: "MasterCard · success", outcome: "success" },
  "6080320000000002": { label: "RuPay · success", outcome: "success" },
  "4000000000000002": { label: "Visa · declined by issuer (no 3DS)", outcome: "declined" },
  "4000000000009995": { label: "Visa · insufficient funds after OTP", outcome: "insufficient_funds" },
};

export interface CardInput {
  number: string;
  expiry_month: number;
  expiry_year: number;
  cvv: string;
  name?: string;
}

/**
 * Validates card data and returns ONLY non-sensitive details for storage.
 * The PAN and CVV are discarded after this function — they are never persisted or logged.
 * (A real deployment handling cards needs PCI-DSS scope: a vault/tokenizer and HSMs.)
 */
export function validateCard(card: CardInput) {
  const pan = String(card.number ?? "").replace(/[\s-]/g, "");
  if (!luhnValid(pan)) throw badRequest("Your card number is invalid (failed Luhn check)", "card[number]", "invalid_card_number");
  const network = detectNetwork(pan);
  if (!network) throw badRequest("Only Visa, MasterCard and RuPay cards are supported", "card[number]", "unsupported_network");
  if (!/^\d{3}$/.test(String(card.cvv ?? ""))) throw badRequest("CVV must be 3 digits", "card[cvv]", "invalid_cvv");

  const month = Number(card.expiry_month);
  let year = Number(card.expiry_year);
  if (year < 100) year += 2000;
  if (!Number.isInteger(month) || month < 1 || month > 12) throw badRequest("Invalid expiry month", "card[expiry_month]");
  const now = new Date();
  const endOfExpiryMonth = new Date(Date.UTC(year, month, 1));
  if (!Number.isInteger(year) || endOfExpiryMonth <= now) throw badRequest("Your card has expired", "card[expiry_year]", "card_expired");

  const test = TEST_CARDS[pan];
  return {
    details: {
      last4: pan.slice(-4),
      network,
      iin: pan.slice(0, 6),
      type: pan.startsWith("5") ? "credit" : "debit",
      issuer: "OPSIM",
      name: card.name?.slice(0, 64) ?? null,
      expiry: `${String(month).padStart(2, "0")}/${year}`,
    },
    issuerOutcome: test?.outcome ?? "success",
  };
}
