"use client";
import * as React from "react";
import { useSWRConfig } from "swr";
import { Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { CopyButton, ErrorNote, METHOD_LABEL, methodDetail, Mono, Row, StatePath, StatusBadge } from "@/components/common";
import { useApi, useMutate } from "@/lib/api";
import { dateTime, money, parseMajorToMinor } from "@/lib/format";

export function PaymentDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, error, mutate } = useApi(id ? `/dashboard/payments/${id}` : null);
  const { mutate: revalidateAll } = useSWRConfig();
  const p = data?.payment;

  return (
    <Sheet
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      title={p ? <span className="flex items-center gap-2">{money(p.amount, p.currency)} <StatusBadge status={p.status} /></span> : "Payment"}
      description={id ?? undefined}
    >
      <ErrorNote error={error} />
      {!data ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-md bg-muted" />)}</div>
      ) : (
        <div className="space-y-7">
          <StatePath status={p.status} visited={data.timeline.map((e: any) => e.to_status)} />
          <section>
            <SectionTitle>Details</SectionTitle>
            <Row label="Payment ID"><Mono>{p.id}</Mono> <CopyButton value={p.id} /></Row>
            <Row label="Order ID"><Mono>{p.order_id}</Mono></Row>
            <Row label="Method">{METHOD_LABEL[p.method]}, {methodDetail(p)}</Row>
            <Row label="Customer">{[p.email, p.contact].filter(Boolean).join(", ") || "—"}</Row>
            <Row label="RRN"><Mono>{p.acquirer_data.rrn ?? "—"}</Mono></Row>
            <Row label="Bank reference"><Mono>{p.acquirer_data.bank_transaction_id ?? "—"}</Mono></Row>
            <Row label="Created">{dateTime(p.created_at)}</Row>
            {p.error_description && <Row label="Failure"><span className="text-red-700">{p.error_description} <Mono>({p.error_reason})</Mono></span></Row>}
          </section>

          {p.captured && (
            <section>
              <SectionTitle>Fee breakup</SectionTitle>
              <Row label="Payment amount"><span className="tabular">{money(p.amount, p.currency)}</span></Row>
              <Row label={`Platform fee (${data.fee_breakup.fee_bps / 100}%)`}><span className="tabular">− {money(p.fee, p.currency)}</span></Row>
              <Row label={`GST on fee (${data.fee_breakup.gst_bps / 100}%)`}><span className="tabular">− {money(p.tax, p.currency)}</span></Row>
              <Row label="Net to merchant"><b className="tabular total">{money(p.net_amount, p.currency)}</b></Row>
              {p.amount_refunded > 0 && <Row label="Refunded"><span className="tabular text-violet-700">− {money(p.amount_refunded, p.currency)}</span></Row>}
            </section>
          )}

          <Actions p={p} onDone={() => { mutate(); revalidateAll(() => true); }} />

          <section>
            <SectionTitle>Timeline</SectionTitle>
            <ol className="relative ml-2 border-l pl-5">
              {data.timeline.map((e: any, i: number) => (
                <li key={i} className="mb-4 last:mb-0">
                  <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-card bg-primary" />
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <StatusBadge status={e.to_status} />
                    <span className="text-xs text-muted-foreground">{dateTime(e.created_at)}</span>
                  </div>
                  <div className="mt-0.5 text-sm">{e.note}</div>
                  {e.meta?.fee !== undefined && <div className="text-xs text-muted-foreground tabular">fee {money(e.meta.fee)} · GST {money(e.meta.tax)} · net {money(e.meta.net)}</div>}
                  {e.meta?.rrn && <div className="text-xs text-muted-foreground">RRN <Mono>{e.meta.rrn}</Mono></div>}
                </li>
              ))}
            </ol>
          </section>

          {data.refunds.length > 0 && (
            <section>
              <SectionTitle>Refunds</SectionTitle>
              {data.refunds.map((r: any) => (
                <Row key={r.id} label={dateTime(r.created_at)}><Mono>{r.id}</Mono> · <b className="tabular">{money(r.amount, r.currency)}</b></Row>
              ))}
            </section>
          )}

          {data.journal.length > 0 && (
            <section>
              <SectionTitle>Ledger postings</SectionTitle>
              <div className="space-y-3">
                {data.journal.map((t: any) => <JournalCard key={t.id} t={t} />)}
              </div>
            </section>
          )}

          {data.webhooks.length > 0 && (
            <section>
              <SectionTitle>Webhooks</SectionTitle>
              {data.webhooks.map((w: any) => (
                <Row key={w.id} label={w.event}><StatusBadge status={w.status} /> <span className="text-xs text-muted-foreground">{w.attempts} attempt(s){w.last_response_code ? ` · HTTP ${w.last_response_code}` : ""}</span></Row>
              ))}
            </section>
          )}
        </div>
      )}
    </Sheet>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h4 className="mb-2 text-base font-semibold">{children}</h4>;
}

export function JournalCard({ t }: { t: any }) {
  return (
    <div className="rounded-md border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2 text-xs">
        <span className="font-medium">{t.description}</span>
        <span className="text-muted-foreground"><Badge>{t.kind.replace("_", " ")}</Badge> {dateTime(t.created_at)}</span>
      </div>
      <table className="w-full text-xs">
        <thead><tr className="text-muted-foreground"><th className="px-3 py-1.5 text-left font-medium">Account</th><th className="px-3 py-1.5 text-right font-medium">Debit</th><th className="px-3 py-1.5 text-right font-medium">Credit</th></tr></thead>
        <tbody>
          {t.entries.map((e: any, i: number) => (
            <tr key={i} className="border-t">
              <td className="px-3 py-1.5">{e.name} <span className="text-muted-foreground">({e.type})</span></td>
              <td className="tabular px-3 py-1.5 text-right">{e.direction === "DEBIT" ? money(e.amount, e.currency) : ""}</td>
              <td className="tabular px-3 py-1.5 text-right">{e.direction === "CREDIT" ? money(e.amount, e.currency) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Actions({ p, onDone }: { p: any; onDone: () => void }) {
  const call = useMutate();
  const [partial, setPartial] = React.useState(false);
  const [amount, setAmount] = React.useState("");
  const [err, setErr] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const refundable = p.amount - p.amount_refunded;
  const canRefund = ["captured", "partially_refunded"].includes(p.status) && refundable > 0;
  if (!canRefund && p.status !== "authorized") return null;

  async function run(path: string, body: unknown) {
    setBusy(true);
    setErr(null);
    try {
      await call(path, body);
      setPartial(false);
      setAmount("");
      onDone();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-lg border bg-muted/30 p-4">
      <h4 className="mb-3 text-sm font-semibold">Actions</h4>
      {p.status === "authorized" && (
        <Button disabled={busy} onClick={() => run(`/dashboard/payments/${p.id}/capture`, {})}>Capture {money(p.amount, p.currency)}</Button>
      )}
      {canRefund && !partial && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (confirm(`Refund ${money(refundable, p.currency)} to the customer?`)) run(`/dashboard/payments/${p.id}/refund`, {});
            }}
          >
            Full refund · {money(refundable, p.currency)}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setPartial(true)}>Partial refund</Button>
        </div>
      )}
      {canRefund && partial && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex-1">
            <Label htmlFor="ramt">Amount (max {money(refundable, p.currency)})</Label>
            <Input id="ramt" className="mt-1" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              const minor = parseMajorToMinor(amount);
              if (!minor) return setErr(new Error("Enter an amount like 120.50"));
              run(`/dashboard/payments/${p.id}/refund`, { amount: minor });
            }}
          >
            Refund
          </Button>
          <Button variant="ghost" onClick={() => setPartial(false)}>Cancel</Button>
        </div>
      )}
      <div className="mt-3"><ErrorNote error={err} /></div>
      <p className="mt-2 text-xs text-muted-foreground">Refunds are debited from your unsettled balance. Platform fees are not reversed.</p>
    </section>
  );
}
