import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocketShim from "../src/ws-shim";

class FakeWs {
  binaryType = ""; accepted = false; closed: number | undefined; sent: unknown[] = []; listeners: Record<string, ((e: any) => void)[]> = {};
  accept() { this.accepted = true; }
  close(code: number) { this.closed = code; }
  send(d: unknown) { this.sent.push(d); }
  addEventListener(t: string, f: (e: any) => void) { (this.listeners[t] ??= []).push(f); }
}
const upgrade = () => {
  const ws = new FakeWs();
  let resolve!: () => void;
  const gate = new Promise<void>((r) => (resolve = r));
  vi.stubGlobal("fetch", async () => { await gate; return { webSocket: ws }; });
  return { ws, finishUpgrade: async () => { resolve(); await new Promise((r) => setTimeout(r, 0)); } };
};
afterEach(() => vi.unstubAllGlobals());

describe("WebSocketShim", () => {
  it("opens, forwards messages and sends", async () => {
    const { ws, finishUpgrade } = upgrade();
    const shim = new WebSocketShim("wss://example/ws", { origin: "https://web.whatsapp.com" });
    const events: string[] = [];
    shim.on("open", () => events.push("open"));
    shim.on("message", (d: Buffer, bin: boolean) => events.push(`msg:${bin}:${d.byteLength}`));
    await finishUpgrade();
    ws.listeners.message[0]({ data: new Uint8Array([1, 2, 3]).buffer });
    shim.send(new Uint8Array([9]));
    expect(events).toEqual(["open", "msg:true:3"]);
    expect(shim.readyState).toBe(1);
    expect(ws.sent).toHaveLength(1);
  });

  it("closes the socket if close() was called while the upgrade was still in flight", async () => {
    const { ws, finishUpgrade } = upgrade();
    const shim = new WebSocketShim("wss://example/ws");
    const events: string[] = [];
    shim.on("open", () => events.push("open"));
    shim.on("close", () => events.push("close"));
    shim.close(); // e.g. Baileys' connect timeout
    await finishUpgrade();
    expect(ws.closed).toBe(1000); // no orphan socket left open
    expect(events).toEqual(["close"]); // never reports "open", closes once
    expect(shim.readyState).toBe(3);
  });

  it("emits close once when the upgrade fails", async () => {
    vi.stubGlobal("fetch", async () => ({ status: 403 }));
    const shim = new WebSocketShim("wss://example/ws");
    const events: string[] = [];
    shim.on("error", () => events.push("error"));
    shim.on("close", () => events.push("close"));
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(["error", "close"]);
  });
});
