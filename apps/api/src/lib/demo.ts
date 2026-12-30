/**
 * The demo login is printed in the README, so it may only work on a copy that nobody else can reach.
 * A copy counts as local when both of its public addresses point at this machine.
 */
export const DEMO_EMAIL = "demo@openpay.dev";
export const DEMO_PASSWORD = "demo12345";
const MIN_LENGTH = 12;

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
  } catch {
    return false; // an address we cannot read is treated as public
  }
}

export const isLocalInstall = (...urls: string[]): boolean => urls.every(isLocalUrl);

/** The published password never opens an account on a public copy, even one seeded while it was local. */
export const isBlockedDemoLogin = (password: string, local: boolean): boolean => !local && password === DEMO_PASSWORD;

/** Returns the password for the demo account, or throws when a public copy would get the published one. */
export function demoPassword(fromEnv: string | undefined, local: boolean): string {
  const password = fromEnv || DEMO_PASSWORD;
  if (!local && (password === DEMO_PASSWORD || password.length < MIN_LENGTH)) {
    throw new Error(
      `This copy has a public address, so the demo account needs its own password. Set DEMO_PASSWORD to at least ${MIN_LENGTH} characters, or do not run the seed job.`,
    );
  }
  return password;
}
