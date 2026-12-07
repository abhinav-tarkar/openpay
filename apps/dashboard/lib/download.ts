/** Downloads go through fetch so the X-OP-Mode header (CSRF guard + mode) is sent. */
export async function downloadStatement(format: "csv" | "json", mode: string) {
  const res = await fetch(`/api/dashboard/ledger/statement?format=${format}`, { headers: { "x-op-mode": mode } });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `openpay-statement-${mode}.${format}`;
  a.click();
  URL.revokeObjectURL(a.href);
}
