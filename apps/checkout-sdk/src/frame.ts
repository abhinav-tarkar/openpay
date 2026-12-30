/**
 * The checkout UI that runs inside the iframe on the OpenPay origin.
 * It talks to the API with the publishable key_id only, and reports back to the merchant page
 * through postMessage (targeted at the merchant's origin).
 */

interface Prefs {
  merchant: { name: string };
  mode: "test" | "live";
  order: { id: string; amount: number; currency: string; status: string; formatted: string };
  methods: { upi: boolean; card: boolean; netbanking: boolean };
  banks: { code: string; name: string }[];
  test_cards: { number: string; label: string }[];
}
interface NextAction {
  type: "upi" | "3ds_challenge" | "redirect";
  url?: string;
  intent_url?: string;
  qr_data_url?: string;
  simulator_url?: string;
  flow?: string;
  expires_in?: number;
}

const params = new URLSearchParams(location.search);
const P = {
  key: params.get("key_id") ?? "",
  order: params.get("order_id") ?? "",
  name: params.get("name") ?? "",
  description: params.get("description") ?? "",
  email: params.get("email") ?? "",
  contact: params.get("contact") ?? "",
  color: /^#[0-9a-f]{3,8}$/i.test(params.get("color") ?? "") ? params.get("color")! : "#047857",
};
const parentOrigin = (() => {
  try {
    return new URL(params.get("origin") || document.referrer).origin;
  } catch {
    return "*";
  }
})();

const post = (msg: Record<string, unknown>) => window.parent.postMessage(msg, parentOrigin);

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STYLES = `
:root{--brand:${P.color}}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#12211d;background:#fff;-webkit-font-smoothing:antialiased}
#op-root{height:100%;display:flex;flex-direction:column}
.hd{background:var(--brand);color:#fff;padding:18px 20px 16px;position:relative}
.hd .m{font-weight:700;font-size:16px}.hd .d{opacity:.85;font-size:12px;margin-top:2px}
.hd .a{font-size:24px;font-weight:700;margin-top:10px;letter-spacing:-.02em}
.x{position:absolute;right:12px;top:12px;background:rgba(255,255,255,.18);border:0;color:#fff;width:28px;height:28px;border-radius:4px;font-size:16px;cursor:pointer}
.tm{display:inline-block;background:#fde68a;color:#713f12;font-size:12px;font-weight:700;border-radius:4px;padding:2px 6px;margin-left:6px;vertical-align:middle}
.bd{flex:1;overflow:auto;padding:16px 20px}
.ft{padding:12px 20px;border-top:1px solid #dbe4e1;font-size:12px;color:#50625c;text-align:center}
.tabs{display:flex;gap:6px;margin:12px 0}
.tab{flex:1;border:1px solid #e2e8f0;background:#fff;border-radius:4px;padding:10px 6px;font-weight:600;font-size:13px;cursor:pointer;color:#334155}
.tab.on{border-color:var(--brand);color:var(--brand);background:color-mix(in srgb,var(--brand) 7%,#fff)}
label{display:block;font-size:13px;font-weight:600;color:#64748b;margin:10px 0 4px}
input,select{width:100%;padding:10px 12px;border:1px solid #cbd5e1;border-radius:4px;font-size:15px;outline:none;background:#fff}
input:focus,select:focus{border-color:var(--brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 20%,transparent)}
.r2{display:flex;gap:10px}.r2>div{flex:1}
.btn{width:100%;border:0;border-radius:4px;padding:13px;font-size:15px;font-weight:700;cursor:pointer;background:var(--brand);color:#fff;margin-top:14px}
.btn:disabled{opacity:.6;cursor:wait}
.btn.sec{background:#f1f5f9;color:#334155}
.err{background:#fef2f2;color:#991b1b;border-radius:4px;padding:10px 12px;font-size:13px;margin-top:10px}
.hint{background:#f8fafc;border:1px dashed #cbd5e1;border-radius:4px;padding:10px 12px;font-size:12px;color:#475569;margin-top:12px}
.hint a{color:var(--brand);cursor:pointer;text-decoration:underline}
.net{position:absolute;right:10px;top:50%;transform:translateY(-50%);font-size:11px;font-weight:700;color:#475569}
.rel{position:relative}
.banks{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.bank{border:1px solid #e2e8f0;border-radius:4px;padding:12px 10px;text-align:left;background:#fff;cursor:pointer;font-size:13px;font-weight:600}
.bank.on{border-color:var(--brand);box-shadow:0 0 0 2px color-mix(in srgb,var(--brand) 25%,transparent)}
.qr{display:flex;flex-direction:column;align-items:center;text-align:center}
.qr img{width:200px;height:200px;border:1px solid #e2e8f0;border-radius:4px;padding:6px;margin:8px 0}
.spin{width:16px;height:16px;border:2px solid #cbd5e1;border-top-color:var(--brand);border-radius:50%;display:inline-block;animation:s 0.8s linear infinite;vertical-align:-3px;margin-right:6px}
@media (prefers-reduced-motion:reduce){.spin{animation-duration:3s}}
@keyframes s{to{transform:rotate(360deg)}}
.challenge{position:absolute;inset:0;background:#fff;display:flex;flex-direction:column;z-index:5}
.challenge .bar{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;font-size:13px}
.challenge iframe{flex:1;border:0;width:100%}
.res{text-align:center;padding:30px 10px}.res .ic{font-size:48px}.res h2{margin:8px 0 4px}
.muted{color:#64748b;font-size:12px}code{font:12px ui-monospace,Menlo,monospace}
.or{display:flex;align-items:center;gap:10px;color:#50625c;font-size:12px;margin:16px 0 4px}.or:before,.or:after{content:"";flex:1;height:1px;background:#e2e8f0}
`;

let prefs: Prefs;
let tab: "upi" | "card" | "netbanking" = "upi";
let bank = "";
let poller: number | undefined;
let busy = false;

const root = document.getElementById("op-root")!;
document.head.insertAdjacentHTML("beforeend", `<style>${STYLES}</style>`);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.error?.description ?? `HTTP ${res.status}`), { api: data?.error });
  return data as T;
}

function shell(body: string) {
  const name = P.name || prefs?.merchant.name || "Checkout";
  root.innerHTML = `
  <div class="hd">
    <div class="m">${esc(name)}<span class="tm">${prefs?.mode === "test" ? "TEST MODE" : "SIMULATED"}</span></div>
    ${P.description ? `<div class="d">${esc(P.description)}</div>` : ""}
    <div class="a">${esc(prefs?.order.formatted ?? "")}</div>
    <button class="x" id="close" aria-label="Close">✕</button>
  </div>
  <div class="bd rel" id="bd">${body}</div>
  <div class="ft">🔒 Secured by OpenPay${prefs?.mode === "test" ? " · simulated bank network" : ""}</div>`;
  document.getElementById("close")!.onclick = () => {
    stopPolling();
    post({ type: "openpay:dismiss" });
  };
}

function methodsView(error?: string) {
  const m = prefs.methods;
  const tabs = (["upi", "card", "netbanking"] as const).filter((t) => m[t]);
  if (!m[tab]) tab = tabs[0];
  const label = { upi: "UPI", card: "Card", netbanking: "NetBanking" };
  shell(`
    <label>Contact</label>
    <div class="r2"><div><input id="email" type="email" placeholder="Email" value="${esc(P.email)}"></div>
    <div><input id="contact" inputmode="tel" placeholder="Phone" value="${esc(P.contact)}"></div></div>
    <div class="tabs">${tabs.map((t) => `<button class="tab ${t === tab ? "on" : ""}" data-tab="${t}">${label[t]}</button>`).join("")}</div>
    <div id="pane"></div>
    ${error ? `<div class="err">${esc(error)}</div>` : ""}
  `);
  root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
    b.onclick = () => {
      P.email = val("email");
      P.contact = val("contact");
      tab = b.dataset.tab as typeof tab;
      methodsView();
    };
  });
  const pane = document.getElementById("pane")!;
  if (tab === "upi") upiPane(pane);
  else if (tab === "card") cardPane(pane);
  else bankPane(pane);
}

const val = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? "";

function contactFields() {
  const email = val("email");
  const contact = val("contact").replace(/[\s-]/g, "");
  P.email = email;
  P.contact = contact;
  return { ...(email ? { email } : {}), ...(contact ? { contact } : {}) };
}

function upiPane(pane: HTMLElement) {
  pane.innerHTML = `
    <button class="btn" id="qr">Show UPI QR</button>
    <div class="or">OR PAY WITH UPI ID</div>
    <input id="vpa" placeholder="yourname@bank" autocomplete="off">
    <button class="btn sec" id="collect">Send collect request</button>`;
  document.getElementById("qr")!.onclick = () => pay({ method: "upi", upi: { flow: "qr" } });
  document.getElementById("collect")!.onclick = () => pay({ method: "upi", upi: { flow: "collect", vpa: val("vpa") } });
}

function detectNetwork(pan: string) {
  if (/^(508[5-9]|60(69|7\d|8\d)|6521|6522|81[89]|82[0-2])/.test(pan)) return "RuPay";
  if (/^4/.test(pan)) return "Visa";
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(pan)) return "MasterCard";
  return "";
}

function cardPane(pane: HTMLElement) {
  const tests = prefs.mode === "test"
    ? `<div class="hint"><b>Test cards</b> (any future expiry, any CVV):<br>${prefs.test_cards
        .map((c) => `<a data-card="${c.number}">${c.number.replace(/(\d{4})(?=\d)/g, "$1 ")}</a> — ${esc(c.label)}`)
        .join("<br>")}<br>OTP <b>123456</b> succeeds, <b>000000</b> fails.</div>`
    : "";
  pane.innerHTML = `
    <label>Card number</label>
    <div class="rel"><input id="pan" inputmode="numeric" autocomplete="cc-number" placeholder="1234 1234 1234 1234" maxlength="23"><span class="net" id="netb"></span></div>
    <div class="r2">
      <div><label>Expiry</label><input id="exp" inputmode="numeric" autocomplete="cc-exp" placeholder="MM / YY" maxlength="7"></div>
      <div><label>CVV</label><input id="cvv" inputmode="numeric" autocomplete="cc-csc" type="password" placeholder="•••" maxlength="3"></div>
    </div>
    <label>Name on card</label><input id="cname" autocomplete="cc-name" placeholder="Full name">
    <button class="btn" id="paycard">Pay ${esc(prefs.order.formatted)}</button>
    ${tests}`;
  const pan = document.getElementById("pan") as HTMLInputElement;
  const exp = document.getElementById("exp") as HTMLInputElement;
  const netb = document.getElementById("netb")!;
  pan.oninput = () => {
    const digits = pan.value.replace(/\D/g, "").slice(0, 19);
    pan.value = digits.replace(/(\d{4})(?=\d)/g, "$1 ");
    netb.textContent = detectNetwork(digits);
  };
  exp.oninput = () => {
    const d = exp.value.replace(/\D/g, "").slice(0, 4);
    exp.value = d.length > 2 ? `${d.slice(0, 2)} / ${d.slice(2)}` : d;
  };
  pane.querySelectorAll<HTMLAnchorElement>("[data-card]").forEach((a) => {
    a.onclick = () => {
      pan.value = a.dataset.card!;
      pan.dispatchEvent(new Event("input"));
      exp.value = "12 / 30";
      (document.getElementById("cvv") as HTMLInputElement).value = "123";
      (document.getElementById("cname") as HTMLInputElement).value = "Test Customer";
    };
  });
  document.getElementById("paycard")!.onclick = () => {
    const [mm, yy] = exp.value.split("/").map((s) => s.trim());
    pay({
      method: "card",
      card: {
        number: pan.value.replace(/\s/g, ""),
        expiry_month: Number(mm),
        expiry_year: Number(yy),
        cvv: val("cvv"),
        name: val("cname") || undefined,
      },
    });
  };
}

function bankPane(pane: HTMLElement) {
  pane.innerHTML = `
    <div class="banks">${prefs.banks
      .map((b) => `<button class="bank ${b.code === bank ? "on" : ""}" data-bank="${b.code}">${esc(b.name)}</button>`)
      .join("")}</div>
    <button class="btn" id="paynb">Pay ${esc(prefs.order.formatted)}</button>
    ${prefs.mode === "test" ? '<div class="hint">These are fictional simulator banks. You will authorize or fail the payment on the next screen.</div>' : ""}`;
  pane.querySelectorAll<HTMLButtonElement>("[data-bank]").forEach((b) => {
    b.onclick = () => {
      bank = b.dataset.bank!;
      pane.querySelectorAll(".bank").forEach((x) => x.classList.toggle("on", x === b));
    };
  });
  document.getElementById("paynb")!.onclick = () => {
    if (!bank) return methodsView("Choose a bank to continue");
    pay({ method: "netbanking", bank });
  };
}

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2);
}

async function pay(details: Record<string, unknown>) {
  if (busy) return;
  busy = true;
  const contact = contactFields();
  const btns = root.querySelectorAll<HTMLButtonElement>(".btn");
  btns.forEach((b) => (b.disabled = true));
  try {
    const res = await api<{ payment: { id: string; status: string; error_description?: string }; checkout_token: string; next_action: NextAction | null }>(
      "/v1/payments",
      {
        method: "POST",
        // A fresh key per click: a network retry of this same request can never create a second payment.
        headers: { "idempotency-key": uuid() },
        body: JSON.stringify({ key_id: P.key, order_id: P.order, ...contact, ...details }),
      },
    );
    busy = false;
    const pid = res.payment.id;
    if (!res.next_action) {
      // Declined synchronously by the issuer.
      return finish(pid, res.checkout_token);
    }
    const na = res.next_action;
    if (na.type === "upi") upiWaiting(pid, res.checkout_token, na);
    else challenge(pid, res.checkout_token, na.url!, na.type === "3ds_challenge" ? "3-D Secure verification" : "Bank authorization");
  } catch (err: any) {
    busy = false;
    methodsView(err.message);
  }
}

function upiWaiting(pid: string, token: string, na: NextAction) {
  const collect = na.flow === "collect";
  shell(`
    <div class="qr">
      ${collect ? `<p><b>Collect request sent.</b><br><span class="muted">Approve it in your UPI app to complete the payment.</span></p>`
        : `<p><b>Scan with any UPI app</b></p><img alt="UPI QR code" src="${esc(na.qr_data_url)}">
           <div class="muted" style="word-break:break-all"><code>${esc(na.intent_url)}</code></div>`}
      <p><span class="spin"></span>Waiting for confirmation… <span id="cd"></span></p>
      ${prefs.mode === "test" ? `<button class="btn" id="phone">Open simulated UPI app</button>` : ""}
      <button class="btn sec" id="cancel">Use a different method</button>
    </div>`);
  let left = na.expires_in ?? 900;
  const cd = document.getElementById("cd")!;
  const tick = window.setInterval(() => {
    left--;
    cd.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    if (left <= 0) clearInterval(tick);
  }, 1000);
  document.getElementById("phone")?.addEventListener("click", () => {
    // The "customer's phone". Shown as an overlay inside the frame so popup blockers don't interfere.
    challenge(pid, token, na.simulator_url!, "Simulated UPI app", () => clearInterval(tick));
  });
  document.getElementById("cancel")!.onclick = () => {
    clearInterval(tick);
    stopPolling();
    methodsView();
  };
  startPolling(pid, token, () => clearInterval(tick));
}

function challenge(pid: string, token: string, url: string, title: string, onDone?: () => void) {
  const bd = document.getElementById("bd")!;
  const wrap = document.createElement("div");
  wrap.className = "challenge";
  wrap.innerHTML = `<div class="bar"><span>🔐 ${esc(title)}</span><button class="btn sec" style="width:auto;margin:0;padding:6px 10px;font-size:12px" id="chx">Cancel</button></div>`;
  const f = document.createElement("iframe");
  f.src = url;
  f.title = title;
  wrap.appendChild(f);
  bd.appendChild(wrap);
  document.getElementById("chx")!.onclick = () => {
    stopPolling();
    onDone?.();
    methodsView("Payment was not completed. You can try again.");
  };
  startPolling(pid, token, onDone);
}

function startPolling(pid: string, token: string, onDone?: () => void) {
  stopPolling();
  const check = async () => {
    try {
      const s = await api<{ status: string }>(`/v1/checkout/payments/${pid}/status?token=${encodeURIComponent(token)}`);
      if (s.status !== "created") {
        stopPolling();
        onDone?.();
        finish(pid, token);
      }
    } catch {
      /* transient network error: keep polling */
    }
  };
  poller = window.setInterval(check, 1500);
  // The simulator pages announce completion; check immediately rather than waiting for the next tick.
  window.onmessage = (e) => {
    if (e.origin === location.origin && e.data?.type === "openpay:sim-complete" && e.data.payment_id === pid) check();
  };
}

function stopPolling() {
  if (poller) window.clearInterval(poller);
  poller = undefined;
}

async function finish(pid: string, token: string) {
  const s = await api<{ status: string; signature: string | null; order_id: string; error: { code: string; reason: string; description: string } | null }>(
    `/v1/checkout/payments/${pid}/status?token=${encodeURIComponent(token)}`,
  );
  if (s.status === "failed" || !s.signature) {
    const error = s.error ?? { code: "BAD_REQUEST_ERROR", reason: "payment_failed", description: "Payment failed" };
    post({ type: "openpay:failed", payment_id: pid, order_id: s.order_id, error });
    shell(`<div class="res"><div class="ic">❌</div><h2>Payment failed</h2><p class="muted">${esc(error.description)}</p>
      <p class="muted"><code>${esc(pid)}</code></p><button class="btn" id="retry">Try again</button></div>`);
    document.getElementById("retry")!.onclick = () => methodsView();
    return;
  }
  shell(`<div class="res"><div class="ic">✅</div><h2>Payment successful</h2><p class="muted">${esc(prefs.order.formatted)} paid</p>
    <p class="muted"><code>${esc(pid)}</code></p></div>`);
  setTimeout(() => post({ type: "openpay:success", payment_id: pid, order_id: s.order_id, signature: s.signature }), 1200);
}

async function boot() {
  try {
    prefs = await api<Prefs>(`/v1/checkout/preferences?key_id=${encodeURIComponent(P.key)}&order_id=${encodeURIComponent(P.order)}`);
  } catch (err: any) {
    root.innerHTML = `<div class="bd"><div class="err">${esc(err.message)}</div><button class="btn sec" id="close">Close</button></div>`;
    document.getElementById("close")!.onclick = () => post({ type: "openpay:dismiss" });
    post({ type: "openpay:ready" });
    return;
  }
  post({ type: "openpay:ready" });
  if (prefs.order.status === "paid") {
    shell(`<div class="res"><div class="ic">✅</div><h2>Already paid</h2><p class="muted">This order has already been paid.</p></div>`);
    return;
  }
  methodsView();
}

boot();

export {};
