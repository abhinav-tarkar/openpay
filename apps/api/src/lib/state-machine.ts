import { badRequest } from "./errors.js";

export type PaymentStatus = "created" | "authorized" | "captured" | "partially_refunded" | "refunded" | "failed";

/**
 * The only legal payment transitions. Mirrored by the `payments_state_machine`
 * trigger in Postgres, so an illegal transition fails even if code here is bypassed.
 *
 *   created ─► authorized ─► captured ─► partially_refunded ─► refunded
 *      │                         └──────────────────────────────►┘
 *      └─► failed
 */
export const TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ["authorized", "failed"],
  authorized: ["captured"],
  captured: ["partially_refunded", "refunded"],
  partially_refunded: ["partially_refunded", "refunded"],
  refunded: [],
  failed: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (!canTransition(from, to)) {
    throw badRequest(`Payment cannot move from '${from}' to '${to}'`, "status", "invalid_state_transition");
  }
}
