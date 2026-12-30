"use client";
import * as React from "react";
import Link from "next/link";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Empty, METHOD_LABEL, PageHeader } from "@/components/common";
import { TryCheckout } from "@/components/try-checkout";
import { useApi } from "@/lib/api";
import { money, moneyShort } from "@/lib/format";

const METHOD_COLOR: Record<string, string> = { upi: "var(--series-1)", card: "var(--series-2)", netbanking: "var(--series-3)" };

export default function Overview() {
  const [days, setDays] = React.useState(30);
  const { data, error, isLoading } = useApi(`/dashboard/overview?days=${days}`, { refreshInterval: 15000 });

  return (
    <>
      <PageHeader
        title="Overview"
        description="Gross payment volume, conversion and payment mix."
        actions={
          <>
            <Select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Date range">
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </Select>
            <TryCheckout />
          </>
        }
      />
      {error && <p className="text-sm text-red-700">{error.message}</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Gross payment volume" value={data ? money(data.gpv) : null} sub={data ? `${data.successful} captured payments` : ""} />
        <Kpi
          label="Success rate"
          value={data ? (data.success_rate == null ? "—" : `${data.success_rate}%`) : null}
          sub={data ? `${data.failed} failed, ${data.pending} pending` : ""}
        />
        <Kpi label="Fees + GST" value={data ? money(data.fees) : null} sub={data ? `Refunded ${money(data.refunded)}` : ""} />
        <Kpi
          total
          label="Unsettled balance"
          value={data ? money(data.unsettled_balance) : null}
          sub={data ? <Link className="text-primary hover:underline" href="/settlements">Settled to date {money(data.settled_total)}</Link> : ""}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Gross payment volume per day</CardTitle>
            <CardDescription>Captured, incl. later-refunded payments, by IST day</CardDescription>
          </CardHeader>
          <CardContent className="h-72">
            {isLoading || !data ? (
              <div className="h-full animate-pulse rounded-md bg-muted" />
            ) : data.gpv === 0 ? (
              <Empty title="No captured payments yet">Use “Try checkout” to make a test payment through the simulator.</Empty>
            ) : (
              <GpvChart series={data.series} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Payment methods</CardTitle>
            <CardDescription>Captured volume and success rate by method</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? (
              <div className="h-48 animate-pulse rounded-md bg-muted" />
            ) : data.by_method.length === 0 ? (
              <Empty title="No payments yet" />
            ) : (
              <MethodBars rows={data.by_method} />
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function Kpi({ label, value, sub, total }: { total?: boolean; label: string; value: string | null; sub: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="p-5">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        {value === null ? <div className="mt-2 h-8 w-32 animate-pulse rounded bg-muted" /> : <div className={`tabular mt-1.5 text-2xl font-semibold tracking-tight ${total ? "total" : ""}`}>{value}</div>}
        <div className="mt-1 text-xs text-muted-foreground">{sub}</div>
      </CardContent>
    </Card>
  );
}

function GpvChart({ series }: { series: { day: string; gpv: number; successful: number; failed: number }[] }) {
  const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="gpvFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--series-1)" stopOpacity={0.14} />
            <stop offset="100%" stopColor="var(--series-1)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="day" tickFormatter={fmtDay} tick={{ fontSize: 11, fill: "var(--chart-axis)" }} axisLine={false} tickLine={false} minTickGap={24} />
        <YAxis tickFormatter={moneyShort} tick={{ fontSize: 11, fill: "var(--chart-axis)" }} axisLine={false} tickLine={false} width={56} />
        <Tooltip
          cursor={{ stroke: "var(--chart-axis)", strokeDasharray: "3 3" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as (typeof series)[number];
            return (
              <div className="rounded-md border bg-card px-3 py-2 text-xs shadow-md">
                <div className="font-medium">{fmtDay(p.day)}</div>
                <div className="tabular mt-1">{money(p.gpv)} GPV</div>
                <div className="text-muted-foreground">{p.successful} captured · {p.failed} failed</div>
              </div>
            );
          }}
        />
        <Area type="monotone" dataKey="gpv" stroke="var(--series-1)" strokeWidth={2} fill="url(#gpvFill)" activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Horizontal bars, direct-labelled (≤4 series), with a swatch + name so identity is not color-alone. */
function MethodBars({ rows }: { rows: { method: string; count: number; volume: number; failed: number }[] }) {
  const max = Math.max(...rows.map((r) => r.volume), 1);
  const total = rows.reduce((s, r) => s + r.volume, 0) || 1;
  return (
    <div className="space-y-4">
      {rows.map((r) => {
        const attempts = r.count + r.failed;
        return (
          <div key={r.method} title={`${METHOD_LABEL[r.method]}: ${money(r.volume)} from ${r.count} payments`}>
            <div className="mb-1.5 flex items-baseline justify-between text-sm">
              <span className="flex items-center gap-2 font-medium">
                <span className="inline-block size-2.5 rounded-sm" style={{ background: METHOD_COLOR[r.method] }} />
                {METHOD_LABEL[r.method] ?? r.method}
              </span>
              <span className="tabular text-xs text-muted-foreground">
                {money(r.volume)} · {Math.round((r.volume / total) * 100)}%
              </span>
            </div>
            <div className="h-2 bg-muted">
              <div className="h-2" style={{ width: `${(r.volume / max) * 100}%`, background: METHOD_COLOR[r.method], minWidth: r.volume ? 4 : 0 }} />
            </div>
            <div className="tabular mt-1 text-xs text-muted-foreground">
              {r.count} captured · {attempts ? Math.round((r.count / attempts) * 100) : 0}% success
            </div>
          </div>
        );
      })}
      <Link href="/payments"><Button variant="outline" size="sm" className="w-full">View all transactions</Button></Link>
    </div>
  );
}
