/** Money is minor units (paise/cents) end to end; only formatting divides, via integer math. */
export function money(minor: number | null | undefined, currency = "INR") {
  if (minor == null) return "—";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const major = Math.floor(abs / 100).toLocaleString(currency === "INR" ? "en-IN" : "en-US");
  const cents = String(abs % 100).padStart(2, "0");
  const sym = currency === "INR" ? "₹" : currency === "USD" ? "$" : `${currency} `;
  return `${sign}${sym}${major}.${cents}`;
}

/** Compact axis labels: ₹1.2L, ₹3.4Cr, ₹950 */
export function moneyShort(minor: number) {
  const rupees = minor / 100;
  if (rupees >= 1e7) return `₹${(rupees / 1e7).toFixed(1)}Cr`;
  if (rupees >= 1e5) return `₹${(rupees / 1e5).toFixed(1)}L`;
  if (rupees >= 1e3) return `₹${(rupees / 1e3).toFixed(1)}K`;
  return `₹${Math.round(rupees)}`;
}

/** Parses "499.50" → 49950 without floating-point arithmetic. */
export function parseMajorToMinor(input: string): number | null {
  const m = input.trim().replace(/,/g, "").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function dateTime(unix: number | null | undefined) {
  if (!unix) return "—";
  return new Date(unix * 1000).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function timeAgo(unix: number) {
  const s = Math.floor(Date.now() / 1000) - unix;
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
