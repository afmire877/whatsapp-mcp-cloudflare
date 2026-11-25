// WhatsApp disconnect codes (Baileys DisconnectReason): loggedOut 401, timedOut 408, connectionReplaced 440, restartRequired 515.
export type Plan = { action: "wipe" } | { action: "stop" } | { action: "retry"; delayMs: number };

export function reconnectPlan(code: number | undefined, paired: boolean, pairingExpired: boolean): Plan {
  if (code === 401) return { action: "wipe" };
  // Never paired: stop when the QR times out or the pairing window is over, instead of retrying forever.
  if (!paired && (code === 408 || pairingExpired)) return { action: "stop" };
  if (code === 515) return { action: "retry", delayMs: 0 }; // expected right after pairing
  if (code === 440) return { action: "retry", delayMs: 60_000 }; // another session took over: don't fight it
  return { action: "retry", delayMs: 3_000 };
}
