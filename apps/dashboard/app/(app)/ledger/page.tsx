"use client";
import * as React from "react";
import { Download, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Empty, ErrorNote, PageHeader } from "@/components/common";
import { JournalCard } from "@/components/payment-drawer";
import { useApi, useMode } from "@/lib/api";
import { downloadStatement } from "@/lib/download";
import { dateTime, money } from "@/lib/format";

export default function Ledger() {
  const { mode } = useMode();
  const [tab, setTab] = React.useState<"statement" | "journal">("statement");
  const [err, setErr] = React.useState<Error | null>(null);
  const { data: accounts } = useApi("/dashboard/ledger/accounts");
  const { data: statement } = useApi(tab === "statement" ? "/dashboard/ledger/statement" : null);
  const { data: journal } = useApi(tab === "journal" ? "/dashboard/ledger/journal?count=50" : null);

  return (
    <>
      <PageHeader
        title="Ledger"
        description="Double-entry, append-only journal. Balances are always derived from entries — never stored or edited."
        actions={
          <>
            <Button variant="outline" onClick={() => downloadStatement("csv", mode).catch(setErr)}><Download />CSV</Button>
            <Button variant="outline" onClick={() => downloadStatement("json", mode).catch(setErr)}><Download />JSON</Button>
          </>
        }
      />
      <ErrorNote error={err} />
      <div className="grid gap-4 md:grid-cols-3">
        {!accounts ? null : accounts.length === 0 ? (
          <Card className="md:col-span-3"><Empty title="No ledger accounts yet">Accounts are opened automatically on the first capture.</Empty></Card>
        ) : (
          accounts.map((a: any) => (
            <Card key={a.account_id}>
              <CardContent className="p-5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Scale className="size-3.5" />{a.name} · {a.currency.trim()}</div>
                <div className="tabular mt-1.5 text-2xl font-semibold">{money(a.balance, a.currency.trim())}</div>
                <div className="tabular mt-1 text-xs text-muted-foreground">Σ credits {money(a.total_credits)} − Σ debits {money(a.total_debits)} ({a.type})</div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      <div className="mt-6 mb-3 flex gap-1 rounded-lg bg-muted p-1 text-sm font-medium w-fit">
        {(["statement", "journal"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-md px-3 py-1.5 capitalize ${tab === t ? "bg-card shadow-sm" : "text-muted-foreground"}`}>
            {t === "statement" ? "Account statement" : "Journal (all legs)"}
          </button>
        ))}
      </div>

      {tab === "statement" ? (
        <Card>
          <CardHeader>
            <CardTitle>Unsettled Merchant Pool — statement</CardTitle>
            <CardDescription>
              Opening {money(statement?.opening_balance ?? 0)} · Closing <b className="tabular">{money(statement?.closing_balance ?? 0)}</b>
            </CardDescription>
          </CardHeader>
          {!statement ? null : !statement.lines.length ? (
            <Empty title="No entries yet" />
          ) : (
            <Table>
              <THead><TR><TH>Date</TH><TH>Description</TH><TH>Type</TH><TH className="text-right">Debit</TH><TH className="text-right">Credit</TH><TH className="text-right">Balance</TH></TR></THead>
              <TBody>
                {[...statement.lines].reverse().map((l: any, i: number) => (
                  <TR key={i}>
                    <TD className="text-xs text-muted-foreground">{dateTime(Date.parse(l.date) / 1000)}</TD>
                    <TD className="max-w-80 truncate text-xs">{l.description}</TD>
                    <TD className="text-xs">{l.kind.replace("_", " ")}</TD>
                    <TD className="tabular text-right">{l.debit ? money(l.debit) : ""}</TD>
                    <TD className="tabular text-right">{l.credit ? money(l.credit) : ""}</TD>
                    <TD className="tabular text-right font-medium">{money(l.balance)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      ) : (
        <div className="space-y-3">
          {!journal ? null : journal.length === 0 ? <Card><Empty title="No journal transactions yet" /></Card> : journal.map((t: any) => <JournalCard key={t.id} t={t} />)}
        </div>
      )}
    </>
  );
}
