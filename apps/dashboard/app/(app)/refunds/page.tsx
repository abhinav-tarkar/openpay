"use client";
import * as React from "react";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Empty, Mono, PageHeader, Pager, StatusBadge } from "@/components/common";
import { PaymentDrawer } from "@/components/payment-drawer";
import { useApi } from "@/lib/api";
import { dateTime, money } from "@/lib/format";

export default function Refunds() {
  const [skip, setSkip] = React.useState(0);
  const [payment, setPayment] = React.useState<string | null>(null);
  const { data } = useApi(`/dashboard/refunds?count=25&skip=${skip}`);
  return (
    <>
      <PageHeader title="Refunds" description="Issue refunds from a payment's detail drawer in Transactions, or with POST /v1/payments/:id/refund." />
      <Card>
        {!data ? null : !data.items.length ? (
          <Empty title="No refunds yet" />
        ) : (
          <Table>
            <THead><TR><TH>Refund ID</TH><TH>Payment</TH><TH className="text-right">Amount</TH><TH>Status</TH><TH>ARN</TH><TH>Created</TH></TR></THead>
            <TBody>
              {data.items.map((r: any) => (
                <TR key={r.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setPayment(r.payment_id)}>
                  <TD><Mono>{r.id}</Mono></TD>
                  <TD><Mono className="text-primary">{r.payment_id}</Mono></TD>
                  <TD className="tabular text-right font-medium">{money(r.amount, r.currency)}</TD>
                  <TD><StatusBadge status={r.status} /></TD>
                  <TD><Mono className="text-muted-foreground">{r.acquirer_data.arn}</Mono></TD>
                  <TD className="text-xs text-muted-foreground">{dateTime(r.created_at)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {data && <Pager skip={skip} count={25} total={data.total} onChange={setSkip} />}
      </Card>
      <PaymentDrawer id={payment} onClose={() => setPayment(null)} />
    </>
  );
}
