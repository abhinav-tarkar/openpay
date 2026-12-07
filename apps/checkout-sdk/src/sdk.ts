/**
 * OpenPay drop-in checkout.
 *
 *   <script src="http://localhost:3000/v1/checkout.js"></script>
 *   const op = new OpenPay({ key, order_id, amount, currency, name, handler(res) { ... } });
 *   op.on("payment.failed", (res) => console.log(res.error));
 *   op.open();
 *
 * Renders a modal with an iframe served from the OpenPay origin, so card details never touch
 * the merchant's page. All communication is via origin-checked postMessage.
 */

export interface SuccessResponse {
  payment_id: string;
  order_id: string;
  signature: string;
}
export interface FailureResponse {
  error: { code: string; reason: string; description: string; metadata: { payment_id: string; order_id: string } };
}
export interface OpenPayOptions {
  key: string;
  order_id: string;
  amount?: number;
  currency?: string;
  name?: string;
  description?: string;
  image?: string;
  prefill?: { name?: string; email?: string; contact?: string };
  notes?: Record<string, string>;
  theme?: { color?: string };
  handler?: (response: SuccessResponse) => void;
  modal?: { ondismiss?: () => void; escape?: boolean };
}

type EventName = "payment.failed" | "payment.success" | "modal.closed";

const scriptSrc =
  (document.currentScript as HTMLScriptElement | null)?.src ||
  Array.from(document.scripts).find((s) => /\/v1\/checkout\.js(\?|$)/.test(s.src))?.src ||
  "http://localhost:3000/v1/checkout.js";
const BASE = new URL(scriptSrc).origin;

const STYLE_ID = "openpay-checkout-style";
const CSS = `
.op-overlay{position:fixed;inset:0;z-index:2147483646;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .18s ease;backdrop-filter:blur(2px)}
.op-overlay.op-in{opacity:1}
.op-frame{width:420px;max-width:100vw;height:640px;max-height:100vh;border:0;border-radius:16px;background:#fff;box-shadow:0 24px 64px rgba(0,0,0,.35);transform:translateY(12px);transition:transform .2s ease}
.op-overlay.op-in .op-frame{transform:none}
.op-loader{position:absolute;color:#fff;font:600 14px system-ui,sans-serif}
@media (max-width:480px){.op-frame{width:100vw;height:100%;max-height:none;border-radius:0}}
`;

class OpenPay {
  private opts: OpenPayOptions;
  private overlay?: HTMLDivElement;
  private iframe?: HTMLIFrameElement;
  private listeners: Partial<Record<EventName, Array<(r: any) => void>>> = {};
  private onMessage = (e: MessageEvent) => this.handleMessage(e);
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.opts.modal?.escape !== false) this.dismiss();
  };
  private completed = false;
  private prevOverflow = "";

  constructor(options: OpenPayOptions) {
    if (!options || typeof options.key !== "string" || !/^op_(test|live)_/.test(options.key)) {
      throw new Error("OpenPay: `key` must be your publishable key_id (op_test_… or op_live_…)");
    }
    if (typeof options.order_id !== "string" || !options.order_id.startsWith("order_")) {
      throw new Error("OpenPay: `order_id` is required — create an order on your server first");
    }
    this.opts = options;
  }

  on(event: EventName, cb: (r: any) => void) {
    (this.listeners[event] ??= []).push(cb);
    return this;
  }

  open() {
    if (this.overlay) return;
    this.completed = false;
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    const o = this.opts;
    const params = new URLSearchParams({
      key_id: o.key,
      order_id: o.order_id,
      origin: location.origin,
      name: o.name ?? "",
      description: o.description ?? "",
      image: o.image ?? "",
      email: o.prefill?.email ?? "",
      contact: o.prefill?.contact ?? "",
      color: o.theme?.color ?? "",
    });
    const overlay = document.createElement("div");
    overlay.className = "op-overlay";
    overlay.innerHTML = `<div class="op-loader">Loading secure checkout…</div>`;
    const iframe = document.createElement("iframe");
    iframe.className = "op-frame";
    iframe.title = "OpenPay secure checkout";
    iframe.allow = "payment; clipboard-write";
    iframe.src = `${BASE}/checkout/frame?${params}`;
    overlay.appendChild(iframe);
    document.body.appendChild(overlay);
    this.prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    this.overlay = overlay;
    this.iframe = iframe;
    window.addEventListener("message", this.onMessage);
    window.addEventListener("keydown", this.onKey);
    requestAnimationFrame(() => overlay.classList.add("op-in"));
  }

  close() {
    if (!this.overlay) return;
    window.removeEventListener("message", this.onMessage);
    window.removeEventListener("keydown", this.onKey);
    this.overlay.remove();
    this.overlay = undefined;
    this.iframe = undefined;
    document.body.style.overflow = this.prevOverflow;
  }

  private dismiss() {
    this.close();
    if (!this.completed) {
      this.opts.modal?.ondismiss?.();
      this.emit("modal.closed", {});
    }
  }

  private emit(event: EventName, payload: unknown) {
    for (const cb of this.listeners[event] ?? []) {
      try {
        cb(payload);
      } catch (err) {
        console.error(`OpenPay ${event} listener threw`, err);
      }
    }
  }

  private handleMessage(e: MessageEvent) {
    // Only trust messages from our own checkout iframe.
    if (e.origin !== BASE || e.source !== this.iframe?.contentWindow) return;
    const msg = e.data ?? {};
    switch (msg.type) {
      case "openpay:ready":
        this.overlay?.querySelector(".op-loader")?.remove();
        break;
      case "openpay:success": {
        this.completed = true;
        const res: SuccessResponse = { payment_id: msg.payment_id, order_id: msg.order_id, signature: msg.signature };
        this.close();
        this.emit("payment.success", res);
        this.opts.handler?.(res);
        break;
      }
      case "openpay:failed":
        this.emit("payment.failed", { error: { ...msg.error, metadata: { payment_id: msg.payment_id, order_id: msg.order_id } } } as FailureResponse);
        break;
      case "openpay:dismiss":
        this.dismiss();
        break;
    }
  }
}

(window as any).OpenPay = OpenPay;
export default OpenPay;
