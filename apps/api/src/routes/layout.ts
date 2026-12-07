import { esc } from "./util.js";

/** Minimal shared shell for server-rendered pages (simulators, hosted payment links). */
export function page(title: string, body: string, opts: { bodyClass?: string; head?: string } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0f172a;background:#f1f5f9;-webkit-font-smoothing:antialiased}
  .sim-banner{background:repeating-linear-gradient(45deg,#fde68a,#fde68a 10px,#fcd34d 10px,#fcd34d 20px);color:#713f12;font-size:12px;font-weight:600;text-align:center;padding:6px 8px;letter-spacing:.02em}
  .card{background:#fff;border-radius:14px;box-shadow:0 1px 2px rgba(0,0,0,.06),0 8px 24px rgba(15,23,42,.08);padding:24px}
  .wrap{max-width:420px;margin:24px auto;padding:0 16px}
  h1{font-size:18px;margin:0 0 4px} h2{font-size:15px;margin:0 0 12px}
  .muted{color:#64748b;font-size:13px}
  .amount{font-size:28px;font-weight:700;letter-spacing:-.02em;margin:8px 0}
  label{display:block;font-size:12px;font-weight:600;color:#475569;margin:14px 0 6px}
  input{width:100%;padding:11px 12px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px;outline:none}
  input:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.15)}
  .btn{display:block;width:100%;border:0;border-radius:10px;padding:12px 14px;font-size:15px;font-weight:600;cursor:pointer;margin-top:10px}
  .btn-primary{background:#2563eb;color:#fff} .btn-primary:hover{background:#1d4ed8}
  .btn-danger{background:#fee2e2;color:#991b1b} .btn-ghost{background:#f1f5f9;color:#334155}
  .row{display:flex;justify-content:space-between;gap:12px;font-size:13px;padding:6px 0;border-bottom:1px dashed #e2e8f0}
  .row:last-child{border-bottom:0}
  .hint{background:#eff6ff;color:#1e3a8a;border-radius:10px;padding:10px 12px;font-size:12px;margin-top:14px;line-height:1.5}
  .err{background:#fef2f2;color:#991b1b;border-radius:10px;padding:10px 12px;font-size:13px;margin-top:12px}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
  ${opts.head ?? ""}
</style>
</head>
<body class="${esc(opts.bodyClass ?? "")}">
${body}
</body>
</html>`;
}

export const simBanner = (what: string) =>
  `<div class="sim-banner">SIMULATOR · ${esc(what)} · No real money moves</div>`;
