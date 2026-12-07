"use client";
import * as React from "react";
import { Search } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Empty, ErrorNote, METHOD_LABEL, methodDetail, Mono, PageHeader, Pager, StatusBadge } from "@/components/common";
import { PaymentDrawer } from "@/components/payment-drawer";
import { useApi } from "@/lib/api";
import { dateTime, money } from "@/lib/format";

const COUNT = 25;

export default function Payments() {
  const [status, setStatus] = React.useState("");
  const [method, setMethod] = React.useState("");
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [skip, setSkip] = React.useState(0);
  const [selected, setSelected] = React.useState<string | null>(null);

  const params = new URLSearchParams({ count: String(COUNT), skip: String(skip) });
  if (status) params.set("status", status);
  if (method) params.set("method", method);
  if (query) params.set("q", query);
  const { data, error, isLoading } = useApi(`/dashboard/payments?${params}`, { refreshInterval: 10000 });

  return (
    <>
      <PageHeader title="Transactions" description="Every payment attempt. Click a row for its timeline, fee breakup, ledger postings and refunds." />
      <Card>
        <form
          className="flex flex-wrap items-center gap-2 border-b p-3"
          onSubmit={(e) => {
            e.preventDefault();
            setSkip(0);
            setQuery(q);
          }}
        >
          <div className="relative min-w-56 flex-1">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Payment / order ID, RRN, email, phone, last 4, UPI ID" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setSkip(0); }} aria-label="Status">
            <option value="">All statuses</option>
            {["created", "authorized", "captured", "partially_refunded", "refunded", "failed"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
          </Select>
          <Select value={method} onChange={(e) => { setMethod(e.target.value); setSkip(0); }} aria-label="Method">
            <option value="">All methods</option>
            <option value="upi">UPI</option>
            <option value="card">Card</option>
            <option value="netbanking">NetBanking</option>
          </Select>
        </form>
        <ErrorNote error={error} />
        {isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <div key={i} className="h-9 animate-pulse rounded bg-muted" />)}</div>
        ) : !data?.items.length ? (
          <Empty title="No payments match">Payments appear here as soon as a customer starts checkout.</Empty>
        ) : (
          <Table>
            <THead>
              <TR><TH>Payment ID</TH><TH className="text-right">Amount</TH><TH>Status</TH><TH>Method</TH><TH>Customer</TH><TH>Created</TH></TR>
            </THead>
            <TBody>
              {data.items.map((p: any) => (
                <TR key={p.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setSelected(p.id)}>
                  <TD><Mono>{p.id}</Mono></TD>
                  <TD className="tabular text-right font-medium">{money(p.amount, p.currency)}</TD>
                  <TD><StatusBadge status={p.status} /></TD>
                  <TD><span className="font-medium">{METHOD_LABEL[p.method]}</span> <span className="text-xs text-muted-foreground">{methodDetail(p)}</span></TD>
                  <TD className="text-xs text-muted-foreground">{p.email ?? p.contact ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{dateTime(p.created_at)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {data && <Pager skip={skip} count={COUNT} total={data.total} onChange={setSkip} />}
      </Card>
      <PaymentDrawer id={selected} onClose={() => setSelected(null)} />
    </>
  );
}
