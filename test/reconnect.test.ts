import { describe, expect, it } from "vitest";
import { reconnectPlan } from "../src/reconnect";

describe("reconnectPlan", () => {
  it("wipes auth when logged out", () => expect(reconnectPlan(401, true, false)).toEqual({ action: "wipe" }));
  it("stops when the QR times out and nobody paired", () => expect(reconnectPlan(408, false, false)).toEqual({ action: "stop" }));
  it("stops any unpaired session once the pairing window has passed", () => expect(reconnectPlan(500, false, true)).toEqual({ action: "stop" }));
  it("keeps retrying a paired session after a timeout", () => expect(reconnectPlan(408, true, false)).toEqual({ action: "retry", delayMs: 3000 }));
  it("reconnects immediately after pairing (515)", () => expect(reconnectPlan(515, false, false)).toEqual({ action: "retry", delayMs: 0 }));
  it("backs off when another session replaced this one (440)", () => expect(reconnectPlan(440, true, false)).toEqual({ action: "retry", delayMs: 60000 }));
  it("retries unknown errors shortly", () => expect(reconnectPlan(undefined, true, false)).toEqual({ action: "retry", delayMs: 3000 }));
});
