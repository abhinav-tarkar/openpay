"use client";
import * as React from "react";
import { useSWRConfig } from "swr";
import { CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/sheet";
import { ErrorNote } from "@/components/common";
import { useMutate } from "@/lib/api";
import { money, parseMajorToMinor } from "@/lib/format";

declare global {
  interface Window {
    OpenPay?: any;
  }
}

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    if (window.OpenPay) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(s);
  });
}

/** Opens the real drop-in checkout against a fresh order, exactly as a merchant site would. */
export function TryCheckout() {
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState("500.00");
  const [err, setErr] = React.useState<Error | null>(null);
  const [result, setResult] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const mutate = useMutate();
  const { mutate: revalidate } = useSWRConfig();

  async function start() {
    const minor = parseMajorToMinor(amount);
    if (!minor || minor < 100) return setErr(new Error("Enter an amount of at least ₹1.00"));
    setBusy(true);
    setErr(null);
    try {
      const r = await mutate<any>("/dashboard/test-checkout", { amount: minor });
      await loadScript(r.checkout_js);
      setOpen(false);
      const op = new window.OpenPay({
        key: r.key_id,
        order_id: r.order.id,
        amount: r.order.amount,
        currency: "INR",
        name: "Dashboard test checkout",
        description: `Order ${r.order.id}`,
        prefill: { email: "customer@example.com", contact: "9876543210" },
        handler: (res: any) => {
          setResult(`Paid ${money(minor)} · ${res.payment_id}`);
          revalidate(() => true);
        },
      });
      op.on("payment.failed", () => revalidate(() => true));
      op.open();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button onClick={() => { setOpen(true); setResult(null); }}><CreditCard />Try checkout</Button>
      {result && <span className="rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-800">{result}</span>}
      <Modal open={open} onOpenChange={setOpen} title="Try the drop-in checkout">
        <p className="mb-4 text-sm text-muted-foreground">Creates an order with your active key and opens <code>checkout.js</code>. Pay with a test card, the UPI simulator or a simulated bank.</p>
        <Label htmlFor="amt">Amount (₹)</Label>
        <Input id="amt" className="mt-1.5" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <div className="mt-3"><ErrorNote error={err} /></div>
        <Button className="mt-4 w-full" onClick={start} disabled={busy}>{busy ? "Creating order…" : "Open checkout"}</Button>
      </Modal>
    </>
  );
}
