"use client";
import * as React from "react";
import { ExternalLink, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/sheet";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CopyButton, Empty, ErrorNote, Mono, PageHeader, Pager, StatusBadge } from "@/components/common";
import { useApi, useMutate } from "@/lib/api";
import { dateTime, money, parseMajorToMinor } from "@/lib/format";

export default function PaymentLinks() {
  const [skip, setSkip] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const { data, mutate } = useApi(`/dashboard/payment-links?count=25&skip=${skip}`, { refreshInterval: 10000 });
  const call = useMutate();

  return (
    <>
      <PageHeader
        title="Payment Links"
        description="Share a hosted payment page by WhatsApp, SMS or email — no code needed."
        actions={<Button onClick={() => setOpen(true)}><Plus />Create link</Button>}
      />
      <Card>
        {!data ? null : !data.items.length ? (
          <Empty title="No payment links yet">Create one to get a shareable <code>/pay/pl_…</code> URL.</Empty>
        ) : (
          <Table>
            <THead><TR><TH>Description</TH><TH className="text-right">Amount</TH><TH>Status</TH><TH>Link</TH><TH>Customer</TH><TH>Created</TH><TH /></TR></THead>
            <TBody>
              {data.items.map((l: any) => (
                <TR key={l.id}>
                  <TD className="max-w-64 truncate font-medium">{l.description}</TD>
                  <TD className="tabular text-right">{money(l.amount, l.currency)}</TD>
                  <TD><StatusBadge status={l.status} /></TD>
                  <TD>
                    <a href={l.short_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline"><Mono>{l.id}</Mono><ExternalLink className="size-3" /></a>
                    <CopyButton value={l.short_url} />
                  </TD>
                  <TD className="text-xs text-muted-foreground">{l.customer.name ?? l.customer.email ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{dateTime(l.created_at)}</TD>
                  <TD>
                    {l.status === "created" && (
                      <Button variant="ghost" size="sm" onClick={async () => { if (confirm("Cancel this link?")) { await call(`/dashboard/payment-links/${l.id}/cancel`); mutate(); } }}>Cancel</Button>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {data && <Pager skip={skip} count={25} total={data.total} onChange={setSkip} />}
      </Card>
      <CreateLink open={open} onOpenChange={setOpen} onCreated={() => mutate()} />
    </>
  );
}

function CreateLink({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
  const call = useMutate();
  const [err, setErr] = React.useState<Error | null>(null);
  const [created, setCreated] = React.useState<any>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const amount = parseMajorToMinor(f.amount);
    if (!amount || amount < 100) return setErr(new Error("Enter an amount of at least ₹1.00"));
    try {
      const link = await call("/dashboard/payment-links", {
        amount,
        currency: "INR",
        description: f.description,
        reference_id: f.reference_id || undefined,
        expire_by: f.expire_by ? Math.floor(new Date(f.expire_by).getTime() / 1000) : undefined,
        customer: { name: f.name || undefined, email: f.email || undefined, contact: f.contact || undefined },
      });
      setCreated(link);
      onCreated();
    } catch (error) {
      setErr(error as Error);
    }
  }

  return (
    <Modal open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setCreated(null); }} title={created ? "Link created" : "New payment link"}>
      {created ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Share this URL with your customer:</p>
          <div className="flex items-center gap-2 rounded-md border bg-muted p-2"><Mono className="flex-1 break-all">{created.short_url}</Mono><CopyButton value={created.short_url} /></div>
          <a href={created.short_url} target="_blank" rel="noreferrer"><Button variant="outline" className="w-full">Open hosted page</Button></a>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="amount">Amount (₹)</Label><Input id="amount" name="amount" inputMode="decimal" placeholder="499.00" required /></div>
          <div className="space-y-1.5"><Label htmlFor="description">Description</Label><Input id="description" name="description" placeholder="Consultation fee" required maxLength={200} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="name">Customer name</Label><Input id="name" name="name" /></div>
            <div className="space-y-1.5"><Label htmlFor="contact">Phone</Label><Input id="contact" name="contact" /></div>
          </div>
          <div className="space-y-1.5"><Label htmlFor="email">Customer email</Label><Input id="email" name="email" type="email" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="reference_id">Reference</Label><Input id="reference_id" name="reference_id" maxLength={40} /></div>
            <div className="space-y-1.5"><Label htmlFor="expire_by">Expires (optional)</Label><Input id="expire_by" name="expire_by" type="datetime-local" /></div>
          </div>
          <ErrorNote error={err} />
          <Button className="w-full">Create link</Button>
        </form>
      )}
    </Modal>
  );
}
