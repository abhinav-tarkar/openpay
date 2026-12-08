"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeftRight, BookText, Code2, Landmark, LayoutDashboard, Link2, LogOut, Menu, Receipt, RotateCcw } from "lucide-react";
import { api, ModeContext, useApi, type Mode } from "@/lib/api";
import { cn } from "@/lib/utils";
import { MeContext } from "@/lib/me";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/payments", label: "Transactions", icon: ArrowLeftRight },
  { href: "/orders", label: "Orders", icon: Receipt },
  { href: "/refunds", label: "Refunds", icon: RotateCcw },
  { href: "/payment-links", label: "Payment Links", icon: Link2 },
  { href: "/settlements", label: "Settlements", icon: Landmark },
  { href: "/ledger", label: "Ledger", icon: BookText },
  { href: "/developers", label: "Developers", icon: Code2 },
];


function readMode(): Mode {
  try {
    return localStorage.getItem("op-mode") === "live" ? "live" : "test";
  } catch {
    return "test";
  }
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = React.useState<Mode>("test");
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    setModeState(readMode());
    setReady(true);
  }, []);
  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem("op-mode", m);
    } catch {}
  };
  if (!ready) return null;
  return (
    <ModeContext.Provider value={{ mode, setMode }}>
      <Shell>{children}</Shell>
    </ModeContext.Provider>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: me } = useApi("/dashboard/me");
  const [open, setOpen] = React.useState(false);
  const { mode, setMode } = React.useContext(ModeContext);

  async function logout() {
    await api("/dashboard/auth/logout", mode, { method: "POST", body: "{}" }).catch(() => {});
    router.push("/login");
  }

  const nav = (
    <nav className="flex flex-col gap-0.5 p-3">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            onClick={() => setOpen(false)}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white",
              active && "bg-white/10 text-white",
            )}
          >
            <Icon className="size-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <MeContext.Provider value={me}>
      <div className="flex min-h-screen">
        <aside className="hidden w-60 shrink-0 flex-col bg-slate-900 md:flex">
          <div className="flex h-14 items-center gap-2 px-6 font-semibold text-white">
            <span className="grid size-7 place-items-center rounded-md bg-primary">◎</span>OpenPay
          </div>
          {nav}
          <div className="mt-auto border-t border-white/10 p-4 text-xs text-slate-400">
            <div className="truncate font-medium text-slate-200">{me?.name ?? "…"}</div>
            <div className="truncate">{me?.email}</div>
            <button onClick={logout} className="mt-3 inline-flex items-center gap-1.5 hover:text-white"><LogOut className="size-3.5" />Sign out</button>
          </div>
        </aside>

        {open && (
          <div className="fixed inset-0 z-40 md:hidden" onClick={() => setOpen(false)}>
            <div className="absolute inset-0 bg-slate-900/50" />
            <aside className="absolute inset-y-0 left-0 w-64 bg-slate-900" onClick={(e) => e.stopPropagation()}>
              <div className="flex h-14 items-center px-6 font-semibold text-white">OpenPay</div>
              {nav}
              <button onClick={logout} className="mx-6 mt-4 inline-flex items-center gap-1.5 text-xs text-slate-400"><LogOut className="size-3.5" />Sign out</button>
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-card/90 px-4 backdrop-blur md:px-8">
            <button className="rounded-md p-1.5 hover:bg-muted md:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="size-5" /></button>
            <div className="ml-auto flex items-center gap-3">
              <span className="hidden text-xs text-muted-foreground sm:inline">Mode</span>
              <div role="radiogroup" aria-label="Data mode" className="flex rounded-full border bg-muted p-0.5 text-xs font-semibold">
                {(["test", "live"] as const).map((m) => (
                  <button
                    key={m}
                    role="radio"
                    aria-checked={mode === m}
                    onClick={() => setMode(m)}
                    className={cn(
                      "rounded-full px-3 py-1 capitalize transition-colors",
                      mode === m ? (m === "test" ? "bg-amber-400 text-amber-950" : "bg-emerald-600 text-white") : "text-muted-foreground",
                    )}
                  >
                    {m === "live" ? "Live (simulated)" : "Test"}
                  </button>
                ))}
              </div>
            </div>
          </header>
          {mode === "test" ? (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-900 md:px-8">
              Test mode: data uses <code>op_test_</code> keys and the bank simulator. Nothing here touches live data.
            </div>
          ) : (
            <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-1.5 text-center text-xs font-medium text-emerald-900 md:px-8">
              Live mode is simulated: isolated <code>op_live_</code> keys and data, but every payment still goes through the bank simulator. No real money moves.
            </div>
          )}
          <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-8">{children}</main>
        </div>
      </div>
    </MeContext.Provider>
  );
}
