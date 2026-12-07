"use client";
import * as React from "react";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Empty, ErrorNote, METHOD_LABEL, Mono, PageHeader, Pager, Row, StatusBadge } from "@/components/common";
import { PaymentDrawer } from "@/components/payment-drawer";
import { useApi } from "@/lib/api";
import { dateTime, money } from "@/lib/format";

const COUNT = 25;

export default function Orders() {
  const [status, setStatus] = React.useState("");
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [skip, setSkip] = React.useState(0);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [payment, setPayment] = React.useState<string | null>(null);
  const params = new URLSearchParams({ count: String(COUNT), skip: String(skip) });
  if (status) params.set("status", status);
  if (query) params.set("q", query);
  const { data, error } = useApi(`/dashboard/orders?${params}`);
  const { data: detail } = useApi(selected ? `/dashboard/orders/${selected}` : null);

  return (
    <>
      <PageHeader title="Orders" description="Orders are created by your server with POST /v1/orders; each can have several payment attempts." />
      <Card>
        <form className="flex flex-wrap gap-2 border-b p-3" onSubmit={(e) => { e.preventDefault(); setSkip(0); setQuery(q); }}>
          <Input className="max-w-xs" placeholder="Order ID or receipt" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setSkip(0); }} aria-label="Status">
            <option value="">All statuses</option>
            <option value="created">created</option>
            <option value="attempted">attempted</option>
            <option value="paid">paid</option>
          </Select>
        </form>
        <ErrorNote error={error} />
        {!data ? null : !data.items.length ? (
          <Empty title="No orders yet" />
        ) : (
          <Table>
            <THead><TR><TH>Order ID</TH><TH className="text-right">Amount</TH><TH className="text-right">Paid</TH><TH>Status</TH><TH>Attempts</TH><TH>Receipt</TH><TH>Created</TH></TR></THead>
            <TBody>
              {data.items.map((o: any) => (
                <TR key={o.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setSelected(o.id)}>
                  <TD><Mono>{o.id}</Mono></TD>
                  <TD className="tabular text-right">{money(o.amount, o.currency)}</TD>
                  <TD className="tabular text-right">{money(o.amount_paid, o.currency)}</TD>
                  <TD><StatusBadge status={o.status} /></TD>
                  <TD className="tabular">{o.attempts}</TD>
                  <TD className="text-xs text-muted-foreground">{o.receipt ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{dateTime(o.created_at)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {data && <Pager skip={skip} count={COUNT} total={data.total} onChange={setSkip} />}
      </Card>

      <Sheet open={!!selected && !payment} onOpenChange={(o) => !o && setSelected(null)} title="Order" description={selected ?? undefined}>
        {detail && (
          <div className="space-y-6">
            <div>
              <Row label="Amount">{money(detail.order.amount, detail.order.currency)}</Row>
              <Row label="Amount paid">{money(detail.order.amount_paid, detail.order.currency)}</Row>
              <Row label="Status"><StatusBadge status={detail.order.status} /></Row>
              <Row label="Auto-capture">{detail.order.payment_capture ? "Yes" : "No (manual capture)"}</Row>
              <Row label="Receipt">{detail.order.receipt ?? "—"}</Row>
              {detail.order.payment_link_id && <Row label="Payment link"><Mono>{detail.order.payment_link_id}</Mono></Row>}
              <Row label="Notes"><Mono>{JSON.stringify(detail.order.notes)}</Mono></Row>
            </div>
            <div>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Payment attempts</h4>
              {detail.payments.length === 0 ? <p className="text-sm text-muted-foreground">No attempts yet.</p> : detail.payments.map((p: any) => (
                <button key={p.id} className="flex w-full items-center justify-between gap-3 border-b py-2 text-left text-sm hover:bg-muted/50" onClick={() => setPayment(p.id)}>
                  <span><Mono>{p.id}</Mono> <span className="text-xs text-muted-foreground">{METHOD_LABEL[p.method]}</span></span>
                  <StatusBadge status={p.status} />
                </button>
              ))}
            </div>
          </div>
        )}
      </Sheet>
      <PaymentDrawer id={payment} onClose={() => setPayment(null)} />
    </>
  );
}
