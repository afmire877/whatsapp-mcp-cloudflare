// Minimal `ws` replacement for Cloudflare Workers.
// Workers cannot `new WebSocket(url)` with custom headers (WhatsApp requires an Origin header),
// so we open the socket with fetch() + Upgrade and expose the small subset of the `ws` API Baileys uses.
import { EventEmitter } from "node:events";

export default class WebSocketShim extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  private ws?: WebSocket;

  constructor(urlIn: string | URL, opts: { origin?: string; headers?: Record<string, string> } = {}) {
    super();
    const url = String(urlIn);
    const headers = new Headers(opts.headers ?? {});
    headers.set("Upgrade", "websocket");
    if (opts.origin) headers.set("Origin", opts.origin);
    fetch(url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"), { headers })
      .then((res) => {
        const ws = res.webSocket;
        if (!ws) throw new Error(`WebSocket upgrade failed (${res.status})`);
        ws.binaryType = "arraybuffer";
        ws.accept();
        this.ws = ws;
        ws.addEventListener("message", (e: MessageEvent) => {
          const d = e.data;
          const buf = typeof d === "string" ? d : Buffer.from(d as ArrayBuffer);
          this.emit("message", buf, typeof d !== "string");
        });
        ws.addEventListener("close", (e: CloseEvent) => {
          this.readyState = 3;
          this.emit("close", e.code, Buffer.from(e.reason ?? ""));
        });
        ws.addEventListener("error", () => this.emit("error", new Error("websocket error")));
        this.readyState = 1;
        this.emit("open");
      })
      .catch((err) => {
        this.readyState = 3;
        this.emit("error", err);
        this.emit("close", 1006, Buffer.from(String(err)));
      });
  }

  setMaxListeners(n: number) { return super.setMaxListeners(n); }
  send(data: any, cb?: (err?: Error) => void) {
    try {
      this.ws!.send(data instanceof Uint8Array ? data : data);
      cb?.();
    } catch (e) { cb?.(e as Error); }
  }
  close(code?: number, reason?: string) {
    this.readyState = 2;
    try { this.ws?.close(code ?? 1000, reason); } catch {}
    if (!this.ws) { this.readyState = 3; this.emit("close", 1000, Buffer.from("")); }
  }
}
