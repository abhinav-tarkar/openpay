"use client";
import * as React from "react";
import { KeyRound, Plus, RefreshCw, RotateCw, ShieldAlert, Webhook } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { Modal, Sheet } from "@/components/ui/sheet";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CopyButton, Empty, ErrorNote, Mono, PageHeader, Pager, Row, StatusBadge, useFlash } from "@/components/common";
import { useApi, useMode, useMutate } from "@/lib/api";
import { useMe } from "@/lib/me";
import { dateTime, timeAgo } from "@/lib/format";

const EVENTS = ["payment.authorized", "payment.captured", "payment.failed", "order.paid", "refund.processed", "payment_link.paid", "settlement.processed"];

export default function Developers() {
  const { mode } = useMode();
  const me = useMe();
  const [welcome, setWelcome] = React.useState(false);
  React.useEffect(() => setWelcome(new URLSearchParams(location.search).has("welcome")), []);
  return (
    <>
      <PageHeader title="Developers" description={`API keys, webhooks and delivery logs for ${mode} mode.`} />
      {welcome && (
        <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">
          <b>Welcome!</b> Generate a test key below, then use “Try checkout” on the Overview page or point your server at <Mono>{me?.api_base_url}</Mono>.
        </div>
      )}
      <div className="space-y-6">
        <ApiKeys />
        <Webhooks />
        <DeliveryLogs />
        <Snippet />
      </div>
    </>
  );
}

function ApiKeys() {
  const { mode } = useMode();
  const { data, mutate } = useApi("/dashboard/keys");
  const call = useMutate();
  const [secret, setSecret] = React.useState<{ key_id: string; key_secret: string } | null>(null);
  const [err, setErr] = React.useState<Error | null>(null);

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle className="flex items-center gap-2"><KeyRound className="size-4" />API keys</CardTitle>
          <CardDescription className="mt-1">Secrets are stored hashed (SHA-256) and encrypted (AES-256-GCM). They are shown exactly once.</CardDescription>
        </div>
        <Button size="sm" onClick={async () => { try { setSecret(await call("/dashboard/keys")); mutate(); } catch (e) { setErr(e as Error); } }}><Plus />Generate {mode} key</Button>
      </CardHeader>
      <ErrorNote error={err} />
      {!data ? null : data.length === 0 ? (
        <Empty title={`No ${mode} keys yet`} />
      ) : (
        <Table>
          <THead><TR><TH>Key ID</TH><TH>Secret</TH><TH>Status</TH><TH>Created</TH><TH /></TR></THead>
          <TBody>
            {data.map((k: any) => (
              <TR key={k.key_id}>
                <TD><Mono>{k.key_id}</Mono><CopyButton value={k.key_id} /></TD>
                <TD><Mono className="text-muted-foreground">••••••••••••••••••••{k.secret_last4}</Mono></TD>
                <TD><StatusBadge status={k.status} /></TD>
                <TD className="text-xs text-muted-foreground">{dateTime(k.created_at)}</TD>
                <TD>{k.status === "active" && <Button variant="ghost" size="sm" onClick={async () => { if (confirm(`Revoke ${k.key_id}? Requests using it will fail immediately.`)) { await call(`/dashboard/keys/${k.key_id}/revoke`); mutate(); } }}>Revoke</Button>}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <Modal open={!!secret} onOpenChange={(o) => !o && setSecret(null)} title="Save your key secret">
        <div className="space-y-3 text-sm">
          <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900"><ShieldAlert className="size-4 shrink-0" />This secret will not be shown again. Store it in your server&apos;s environment, never in browser code.</div>
          <Label>Key ID</Label>
          <div className="flex items-center gap-2 rounded-md border bg-muted p-2"><Mono className="flex-1 break-all">{secret?.key_id}</Mono><CopyButton value={secret?.key_id ?? ""} /></div>
          <Label>Key secret</Label>
          <div className="flex items-center gap-2 rounded-md border bg-muted p-2"><Mono className="flex-1 break-all">{secret?.key_secret}</Mono><CopyButton value={secret?.key_secret ?? ""} /></div>
          <Button className="w-full" onClick={() => setSecret(null)}>I&apos;ve saved it</Button>
        </div>
      </Modal>
    </Card>
  );
}

function Webhooks() {
  const { data, mutate } = useApi("/dashboard/webhooks");
  const call = useMutate();
  const [open, setOpen] = React.useState(false);
  const [secret, setSecret] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<Error | null>(null);
  const [events, setEvents] = React.useState<string[]>(["*"]);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    const url = String(new FormData(e.currentTarget).get("url"));
    try {
      const r = await call("/dashboard/webhooks", { url, events });
      setOpen(false);
      setSecret(r.secret);
      mutate();
    } catch (error) {
      setErr(error as Error);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle className="flex items-center gap-2"><Webhook className="size-4" />Webhooks</CardTitle>
          <CardDescription className="mt-1">Signed with HMAC-SHA256 over <Mono>timestamp.body</Mono> in <Mono>X-Webhook-Signature</Mono>. Retried with exponential backoff.</CardDescription>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}><Plus />Add endpoint</Button>
      </CardHeader>
      {!data ? null : data.length === 0 ? (
        <Empty title="No webhook endpoints" />
      ) : (
        <Table>
          <THead><TR><TH>URL</TH><TH>Events</TH><TH>Deliveries</TH><TH>Status</TH><TH /></TR></THead>
          <TBody>
            {data.map((w: any) => (
              <TR key={w.id}>
                <TD className="max-w-72 truncate"><Mono>{w.url}</Mono></TD>
                <TD className="max-w-56 truncate text-xs">{w.events.join(", ")}</TD>
                <TD className="tabular text-xs">{w.delivered} ok · {w.failed} failed · {w.pending} pending</TD>
                <TD><StatusBadge status={w.active ? "active" : "cancelled"} /></TD>
                <TD className="text-right">
                  <Button variant="ghost" size="sm" onClick={async () => { await call(`/dashboard/webhooks/${w.id}`, { active: !w.active }, "PATCH"); mutate(); }}>{w.active ? "Disable" : "Enable"}</Button>
                  <Button variant="ghost" size="sm" onClick={async () => { if (confirm("Rotate the signing secret? The old secret stops working immediately.")) { const r = await call(`/dashboard/webhooks/${w.id}/rotate-secret`); setSecret(r.secret); mutate(); } }}><RotateCw />Rotate secret</Button>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <Modal open={open} onOpenChange={setOpen} title="Add webhook endpoint">
        <form onSubmit={create} className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="url">Endpoint URL</Label><Input id="url" name="url" type="url" placeholder="https://example.com/webhooks/openpay" required /></div>
          <div className="space-y-1.5">
            <Label>Events</Label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={events.includes("*")} onChange={(e) => setEvents(e.target.checked ? ["*"] : [])} />All events</label>
            {!events.includes("*") && EVENTS.map((ev) => (
              <label key={ev} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={events.includes(ev)} onChange={(e) => setEvents(e.target.checked ? [...events, ev] : events.filter((x) => x !== ev))} /><Mono>{ev}</Mono></label>
            ))}
          </div>
          <ErrorNote error={err} />
          <Button className="w-full" disabled={!events.length}>Add endpoint</Button>
        </form>
      </Modal>
      <Modal open={!!secret} onOpenChange={(o) => !o && setSecret(null)} title="Webhook signing secret">
        <p className="mb-3 text-sm text-muted-foreground">Shown once. Use it to verify <Mono>X-Webhook-Signature</Mono>.</p>
        <div className="flex items-center gap-2 rounded-md border bg-muted p-2"><Mono className="flex-1 break-all">{secret}</Mono><CopyButton value={secret ?? ""} /></div>
        <Button className="mt-4 w-full" onClick={() => setSecret(null)}>Done</Button>
      </Modal>
    </Card>
  );
}

function DeliveryLogs() {
  const [status, setStatus] = React.useState("");
  const [skip, setSkip] = React.useState(0);
  const [selected, setSelected] = React.useState<string | null>(null);
  const { data, mutate } = useApi(`/dashboard/webhook-deliveries?count=20&skip=${skip}${status ? `&status=${status}` : ""}`, { refreshInterval: 5000 });
  const { data: detail, mutate: mutateDetail } = useApi(selected ? `/dashboard/webhook-deliveries/${selected}` : null, { refreshInterval: 3000 });
  const call = useMutate();
  const result = (d: any) => `${d.id}:${d.status}:${d.attempts}`;
  const isNew = useFlash<any>(data?.items, result, `${skip}|${status}`);

  async function retry(id: string) {
    await call(`/dashboard/webhook-deliveries/${id}/retry`);
    setTimeout(() => { mutate(); mutateDetail(); }, 800);
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle>Webhook delivery logs</CardTitle>
          <CardDescription className="mt-1">Every attempt with its HTTP status, response body and latency.</CardDescription>
        </div>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setSkip(0); }} aria-label="Filter deliveries">
          <option value="">All</option>
          <option value="delivered">Delivered</option>
          <option value="pending">Pending / retrying</option>
          <option value="failed">Failed</option>
        </Select>
      </CardHeader>
      {!data ? null : !data.items.length ? (
        <Empty title="No deliveries yet">Add an endpoint and make a payment.</Empty>
      ) : (
        <Table>
          <THead><TR><TH>Event</TH><TH>Status</TH><TH>Attempts</TH><TH>Last response</TH><TH>Endpoint</TH><TH>When</TH><TH /></TR></THead>
          <TBody>
            {data.items.map((d: any) => (
              <TR key={isNew(d) ? result(d) : d.id} className={`cursor-pointer hover:bg-muted/50 ${isNew(d) ? "flash" : ""}`} onClick={() => setSelected(d.id)}>
                <TD><Mono>{d.event}</Mono></TD>
                <TD><StatusBadge status={d.status} /></TD>
                <TD className="tabular">{d.attempts}</TD>
                <TD className="text-xs">{d.last_response_code ? `HTTP ${d.last_response_code}` : d.last_error ? <span className="text-red-700">{d.last_error.slice(0, 40)}</span> : "—"}{d.status === "pending" && d.next_retry_at ? <span className="text-muted-foreground"> · next retry {dateTime(d.next_retry_at)}</span> : null}</TD>
                <TD className="max-w-48 truncate text-xs text-muted-foreground">{d.url}</TD>
                <TD className="text-xs text-muted-foreground">{timeAgo(d.created_at)}</TD>
                <TD><Button variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); retry(d.id); }}><RefreshCw />Retry</Button></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      {data && <Pager skip={skip} count={20} total={data.total} onChange={setSkip} />}

      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)} title={detail ? <Mono className="text-sm">{detail.event}</Mono> : "Delivery"} description={selected ?? undefined}>
        {detail && (
          <div className="space-y-6">
            <div>
              <Row label="Status"><StatusBadge status={detail.status} /></Row>
              <Row label="Endpoint"><Mono>{detail.url}</Mono></Row>
              <Row label="Event ID"><Mono>{detail.event_id}</Mono></Row>
              <Row label="Attempts">{detail.attempts}</Row>
              {detail.delivered_at && <Row label="Delivered">{dateTime(detail.delivered_at)}</Row>}
              {detail.next_retry_at && detail.status === "pending" && <Row label="Next retry">{dateTime(detail.next_retry_at)}</Row>}
            </div>
            <Button variant="outline" onClick={() => retry(detail.id)}><RefreshCw />Retry now</Button>
            <div>
              <h4 className="mb-2 text-xs font-semibold text-muted-foreground">Attempts</h4>
              {detail.attempts_log.length === 0 ? <p className="text-sm text-muted-foreground">Queued…</p> : (
                <div className="space-y-2">
                  {detail.attempts_log.map((a: any) => (
                    <div key={a.id} className="rounded-md border p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">#{a.attempt_no} · {a.trigger}</span>
                        <span className={a.response_code >= 200 && a.response_code < 300 ? "text-emerald-700" : "text-red-700"}>{a.response_code ? `HTTP ${a.response_code}` : "No response"} · {a.duration_ms} ms</span>
                      </div>
                      <div className="mt-1 text-muted-foreground">{dateTime(a.created_at)}</div>
                      {a.error && <div className="mt-1 text-red-700">{a.error}</div>}
                      {a.response_body && <pre className="mt-2 max-h-28 overflow-auto rounded bg-muted p-2 font-mono">{a.response_body}</pre>}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h4 className="mb-2 text-xs font-semibold text-muted-foreground">Payload</h4>
              <pre className="max-h-96 overflow-auto rounded-md bg-slate-950 p-3 font-mono text-xs text-slate-100">{JSON.stringify(detail.payload, null, 2)}</pre>
            </div>
          </div>
        )}
      </Sheet>
    </Card>
  );
}

function Snippet() {
  const me = useMe();
  const base = me?.api_base_url ?? "http://localhost:3000";
  const code = `<!-- 1. Your server: create an order with your key_id:key_secret -->
curl -u op_test_xxx:SECRET ${base}/v1/orders \\
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \\
  -d '{"amount": 50000, "currency": "INR", "receipt": "rcpt_1"}'

<!-- 2. Your page: open checkout -->
<script src="${base}/v1/checkout.js"></script>
<script>
  const op = new OpenPay({
    key: "op_test_xxx", order_id: "order_…", amount: 50000, currency: "INR",
    handler: (r) => fetch("/verify", { method: "POST", body: JSON.stringify(r) })
  });
  op.on("payment.failed", (r) => alert(r.error.description));
  op.open();
</script>

// 3. Your server: verify the signature
hmac_sha256(order_id + "|" + payment_id, key_secret) === signature`;
  return (
    <Card>
      <CardHeader><CardTitle>Integrate in three steps</CardTitle></CardHeader>
      <CardContent><pre className="overflow-x-auto rounded-md bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">{code}</pre></CardContent>
    </Card>
  );
}
