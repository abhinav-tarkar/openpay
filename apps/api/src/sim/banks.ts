/**
 * Simulated NetBanking issuers. These are fictional banks: the simulator deliberately does not
 * imitate any real bank's login portal or branding.
 */
export const SIM_BANKS = [
  { code: "SNBK", name: "Sandbox National Bank", color: "#1d4ed8" },
  { code: "TCBK", name: "Testers Co-operative Bank", color: "#047857" },
  { code: "MMBK", name: "Mock Mercantile Bank", color: "#b45309" },
  { code: "DMBK", name: "Demo Merchant Bank", color: "#7c3aed" },
] as const;

export type SimBankCode = (typeof SIM_BANKS)[number]["code"];

export const findBank = (code: string) => SIM_BANKS.find((b) => b.code === code);
