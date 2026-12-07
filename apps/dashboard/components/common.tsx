"use client";
import * as React from "react";
import { Check, CircleAlert, CircleCheck, CircleDashed, CircleX, Copy, RotateCcw } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const STATUS: Record<string, { tone: Tone; icon: React.ReactNode; label?: string }> = {
  created: { tone: "neutral", icon: <CircleDashed className="size-3" /> },
  attempted: { tone: "warning", icon: <CircleDashed className="size-3" /> },
  authorized: { tone: "info", icon: <CircleAlert className="size-3" /> },
  captured: { tone: "success", icon: <CircleCheck className="size-3" /> },
  paid: { tone: "success", icon: <CircleCheck className="size-3" /> },
  processed: { tone: "success", icon: <CircleCheck className="size-3" /> },
  delivered: { tone: "success", icon: <CircleCheck className="size-3" /> },
  partially_refunded: { tone: "violet", icon: <RotateCcw className="size-3" />, label: "partially refunded" },
  refunded: { tone: "violet", icon: <RotateCcw className="size-3" /> },
  failed: { tone: "danger", icon: <CircleX className="size-3" /> },
  cancelled: { tone: "neutral", icon: <CircleX className="size-3" /> },
  expired: { tone: "neutral", icon: <CircleX className="size-3" /> },
  pending: { tone: "warning", icon: <CircleDashed className="size-3" /> },
  active: { tone: "success", icon: <CircleCheck className="size-3" /> },
  revoked: { tone: "neutral", icon: <CircleX className="size-3" /> },
};

/** Status is always icon + label, never color alone. */
export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { tone: "neutral" as Tone, icon: null };
  return (
    <Badge tone={s.tone}>
      {s.icon}
      {s.label ?? status}
    </Badge>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 px-2 text-muted-foreground"
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(value).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      aria-label={`Copy ${label ?? value}`}
    >
      {done ? <Check /> : <Copy />}
      {label}
    </Button>
  );
}

export function Mono({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <span className={`font-mono text-xs ${className}`}>{children}</span>;
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <p className="text-sm font-medium">{title}</p>
      {children && <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error?: { message?: string } | null }) {
  if (!error) return null;
  return <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error.message}</div>;
}

export function Pager({ skip, count, total, onChange }: { skip: number; count: number; total: number; onChange: (skip: number) => void }) {
  if (total <= count) return null;
  return (
    <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
      <span className="tabular">
        {skip + 1}–{Math.min(skip + count, total)} of {total}
      </span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={skip === 0} onClick={() => onChange(Math.max(0, skip - count))}>
          Previous
        </Button>
        <Button variant="outline" size="sm" disabled={skip + count >= total} onClick={() => onChange(skip + count)}>
          Next
        </Button>
      </div>
    </div>
  );
}

export const METHOD_LABEL: Record<string, string> = { upi: "UPI", card: "Card", netbanking: "NetBanking" };

export function methodDetail(p: any) {
  if (p.method === "card" && p.card) return `${p.card.network} •••• ${p.card.last4}`;
  if (p.method === "upi") return p.vpa ?? `UPI ${p.upi_flow ?? ""}`.trim();
  if (p.method === "netbanking") return p.bank ?? "NetBanking";
  return p.method;
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-dashed py-2 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}
