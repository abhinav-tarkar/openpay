"use client";
import * as React from "react";
import { Download, Landmark, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Empty, ErrorNote, Mono, PageHeader, StatusBadge } from "@/components/common";
import { useApi, useMode, useMutate } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { downloadStatement } from "@/lib/download";

export default function Settlements() {
  const { mode } = useMode();
  const { data, mutate } = useApi("/dashboard/settlements");
  const call = useMutate();
  const [err, setErr] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const inr = data?.unsettled.find((u: any) => u.currency === "INR")?.balance ?? 0;

  async function run(path: string) {
    setBusy(true);
    setErr(null);
    try {
      const r = await call(path);
      if (r.settled && r.settled.length === 0) setErr(new Error("Nothing eligible: no captured funds awaiting settlement."));
      mutate();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Settlements"
        description="Funds move from the Unsettled Merchant Pool to your bank account on a T+1 schedule, or instantly on demand."
        actions={
          <Button variant="outline" onClick={() => downloadStatement("csv", mode).catch(setErr)}><Download />Statement CSV</Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-3">
        <Card><CardContent className="p-5">
          <div className="text-xs font-medium text-muted-foreground">Unsettled balance</div>
          <div className="tabular mt-1.5 text-2xl font-semibold">{data ? money(inr) : "…"}</div>
          <div className="mt-1 text-xs text-muted-foreground">Captured, net of fees & refunds, not yet paid out</div>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <div className="text-xs font-medium text-muted-foreground">Settled to bank</div>
          <div className="tabular mt-1.5 text-2xl font-semibold">{data ? money(data.settled_total) : "…"}</div>
          <div className="mt-1 text-xs text-muted-foreground"><Landmark className="mr-1 inline size-3" />A/c {data?.bank_account} · {data?.ifsc}</div>
        </CardContent></Card>
        <Card><CardContent className="space-y-2 p-5">
          <div className="text-xs font-medium text-muted-foreground">Schedule: <Badge tone="info">T+1</Badge> <span className="font-mono">cron {data?.schedule.cron_utc} UTC</span></div>
          <Button className="w-full" disabled={busy || inr <= 0} onClick={() => confirm(`Settle ${money(inr)} now?`) && run("/dashboard/settlements/on-demand")}><Zap />Settle now (on-demand)</Button>
          {mode === "test" && <Button variant="outline" className="w-full" disabled={busy} onClick={() => run("/dashboard/settlements/simulate-batch")}>Simulate tomorrow&apos;s T+1 batch</Button>}
        </CardContent></Card>
      </div>
      <div className="mt-3"><ErrorNote error={err} /></div>

      <Card className="mt-4">
        {!data ? null : !data.items.length ? (
          <Empty title="No settlements yet">Captured payments become eligible for the T+1 batch the next day (IST).</Empty>
        ) : (
          <Table>
            <THead><TR><TH>Settlement ID</TH><TH className="text-right">Amount</TH><TH>Type</TH><TH>Status</TH><TH>UTR</TH><TH>Bank A/c</TH><TH>Date</TH></TR></THead>
            <TBody>
              {data.items.map((s: any) => (
                <TR key={s.id}>
                  <TD><Mono>{s.id}</Mono></TD>
                  <TD className="tabular text-right font-medium">{money(s.amount, s.currency)}</TD>
                  <TD><Badge tone={s.type === "scheduled" ? "info" : "violet"}>{s.type === "scheduled" ? "T+1" : "on-demand"}</Badge></TD>
                  <TD><StatusBadge status={s.status} /></TD>
                  <TD><Mono>{s.utr}</Mono></TD>
                  <TD className="text-xs">{s.bank_account}</TD>
                  <TD className="text-xs text-muted-foreground">{dateTime(s.created_at)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
