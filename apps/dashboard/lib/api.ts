"use client";
import { createContext, useContext } from "react";
import useSWR, { type SWRConfiguration } from "swr";

export type Mode = "test" | "live";

export const ModeContext = createContext<{ mode: Mode; setMode: (m: Mode) => void }>({ mode: "test", setMode: () => {} });
export const useMode = () => useContext(ModeContext);

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: any) {
    super(message);
  }
}

/** All dashboard calls go through the same-origin /api rewrite with the X-OP-Mode header (also our CSRF guard). */
export async function api<T = any>(path: string, mode: Mode, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: { "content-type": "application/json", "x-op-mode": mode, ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !location.pathname.startsWith("/login") && !location.pathname.startsWith("/signup")) {
      location.href = "/login";
    }
    throw new ApiError(body?.error?.description ?? `Request failed (${res.status})`, res.status, body);
  }
  return body as T;
}

export function useApi<T = any>(path: string | null, config?: SWRConfiguration) {
  const { mode } = useMode();
  return useSWR<T>(path ? [path, mode] : null, ([p, m]: [string, Mode]) => api<T>(p, m), { revalidateOnFocus: false, ...config });
}

export function useMutate() {
  const { mode } = useMode();
  return <T = any>(path: string, body: unknown = {}, method = "POST") => api<T>(path, mode, { method, body: JSON.stringify(body) });
}
