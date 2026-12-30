"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { ErrorNote } from "@/components/common";

export function AuthForm({ kind }: { kind: "login" | "signup" }) {
  const router = useRouter();
  const [err, setErr] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const data = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api(`/dashboard/auth/${kind}`, "test", { method: "POST", body: JSON.stringify(data) });
      router.push(kind === "signup" ? "/developers?welcome=1" : "/");
    } catch (error) {
      setErr(error as Error);
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0d2620] p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="p-6 pb-4">
          <div className="mb-3 flex items-center gap-2 font-semibold"><svg viewBox="0 0 24 24" className="size-7" aria-hidden="true"><path fill="#10b981" d="M0 0h24v24H0z" /><path d="M6 6h12M6 11h7M6 16h12M6 19h12" stroke="#06281e" strokeWidth="2" fill="none" /></svg>OpenPay</div>
          <CardTitle className="text-lg">{kind === "login" ? "Sign in to your dashboard" : "Create a merchant account"}</CardTitle>
          <CardDescription>{kind === "login" ? "Welcome back." : "You'll start in test mode with a simulated bank network."}</CardDescription>
        </CardHeader>
        <CardContent className="p-6 pt-0">
          <form onSubmit={submit} className="space-y-3">
            {kind === "signup" && (
              <div className="space-y-1.5"><Label htmlFor="name">Business name</Label><Input id="name" name="name" required minLength={2} placeholder="Acme Stores" /></div>
            )}
            <div className="space-y-1.5"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" required autoComplete="email" /></div>
            <div className="space-y-1.5"><Label htmlFor="password">Password</Label><Input id="password" name="password" type="password" required minLength={8} autoComplete={kind === "login" ? "current-password" : "new-password"} /></div>
            <ErrorNote error={err} />
            <Button className="w-full" disabled={busy}>{busy ? "Please wait…" : kind === "login" ? "Sign in" : "Create account"}</Button>
          </form>
          <p className="mt-4 text-center text-xs text-muted-foreground">
            {kind === "login" ? <>New here? <Link className="text-primary hover:underline" href="/signup">Create an account</Link></> : <>Have an account? <Link className="text-primary hover:underline" href="/login">Sign in</Link></>}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
