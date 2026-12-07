const ts = (d: Date | string | null | undefined) => (d ? Math.floor(new Date(d).getTime() / 1000) : null);

export function serializeOrder(o: any) {
  return {
    id: o.id,
    entity: "order",
    amount: o.amount,
    amount_paid: o.amount_paid,
    amount_due: Math.max(0, o.amount - o.amount_paid),
    currency: o.currency.trim(),
    receipt: o.receipt,
    status: o.status,
    attempts: o.attempts,
    payment_capture: o.payment_capture,
    payment_link_id: o.payment_link_id,
    notes: o.notes,
    created_at: ts(o.created_at),
  };
}

export function serializePayment(p: any) {
  const d = p.method_details ?? {};
  return {
    id: p.id,
    entity: "payment",
    amount: p.amount,
    currency: p.currency.trim(),
    status: p.status,
    order_id: p.order_id,
    method: p.method,
    captured: ["captured", "partially_refunded", "refunded"].includes(p.status),
    amount_refunded: p.amount_refunded,
    refund_status: p.amount_refunded === 0 ? null : p.amount_refunded === p.amount ? "full" : "partial",
    fee: p.fee,
    tax: p.tax,
    net_amount: p.status === "failed" || p.status === "created" ? 0 : p.amount - p.fee - p.tax,
    email: p.email,
    contact: p.contact,
    card:
      p.method === "card"
        ? { last4: d.last4, network: d.network, type: d.type, issuer: d.issuer, name: d.name, iin: d.iin }
        : null,
    vpa: p.method === "upi" ? (d.vpa ?? null) : null,
    upi_flow: p.method === "upi" ? (d.flow ?? null) : null,
    bank: p.method === "netbanking" ? (d.bank ?? null) : null,
    acquirer_data: { rrn: p.rrn, bank_transaction_id: p.bank_reference },
    error_code: p.error_code,
    error_reason: p.error_reason,
    error_description: p.error_description,
    authorized_at: ts(p.authorized_at),
    captured_at: ts(p.captured_at),
    created_at: ts(p.created_at),
  };
}

export function serializeRefund(r: any) {
  return {
    id: r.id,
    entity: "refund",
    payment_id: r.payment_id,
    amount: r.amount,
    currency: r.currency.trim(),
    status: r.status,
    notes: r.notes,
    acquirer_data: { arn: r.arn },
    created_at: ts(r.created_at),
  };
}

export function serializePaymentLink(l: any, publicUrl: string) {
  const expired = l.status === "created" && l.expire_by && new Date(l.expire_by) <= new Date();
  return {
    id: l.id,
    entity: "payment_link",
    amount: l.amount,
    currency: l.currency.trim(),
    description: l.description,
    customer: { name: l.customer_name, email: l.customer_email, contact: l.customer_contact },
    reference_id: l.reference_id,
    status: expired ? "expired" : l.status,
    short_url: `${publicUrl}/pay/${l.id}`,
    payment_id: l.payment_id,
    expire_by: ts(l.expire_by),
    paid_at: ts(l.paid_at),
    created_at: ts(l.created_at),
  };
}

export function serializeSettlement(s: any) {
  return {
    id: s.id,
    entity: "settlement",
    amount: s.amount,
    currency: s.currency.trim(),
    type: s.type,
    status: s.status,
    utr: s.utr,
    bank_account: `XXXX${String(s.bank_account_number).slice(-4)}`,
    ledger_transaction_id: s.ledger_transaction_id,
    created_at: ts(s.created_at),
  };
}

export { ts as toUnix };
