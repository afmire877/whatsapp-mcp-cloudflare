import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { MESSAGE_UPSERT, SCHEMA } from "../src/db";
import { getLastInteraction, getMessageContext, listMessages, type Exec } from "../src/queries";

let db: DatabaseSync;
let exec: Exec;
const CHAT = "4477@s.whatsapp.net";
const T = 1_700_000_000_000; // all test messages share one second unless stated

const put = (id: string, ts = T, content = `msg ${id}`, chat = CHAT, raw: string | null = null) =>
  db.prepare(MESSAGE_UPSERT).run(id, chat, "4477", content, ts, 0, null, null, raw);

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  exec = (sql, ...p) => db.prepare(sql).all(...p) as any[];
});

describe("same-second messages", () => {
  it("context includes neighbours that share the timestamp", () => {
    ["a", "b", "c", "d"].forEach((id) => put(id)); // identical timestamps
    const ctx = getMessageContext(exec, "c", 2, 1)!;
    expect(ctx.before.map((m) => m.id)).toEqual(["a", "b"]);
    expect(ctx.message.id).toBe("c");
    expect(ctx.after.map((m) => m.id)).toEqual(["d"]);
  });

  it("context still crosses second boundaries in order", () => {
    put("old", T - 5000); put("a"); put("b"); put("new", T + 5000);
    const ctx = getMessageContext(exec, "a", 1, 2)!;
    expect(ctx.before.map((m) => m.id)).toEqual(["old"]);
    expect(ctx.after.map((m) => m.id)).toEqual(["b", "new"]);
  });

  it("pages never repeat or skip rows when timestamps tie", () => {
    const ids = Array.from({ length: 7 }, (_, i) => `m${i}`);
    ids.forEach((id) => put(id));
    const seen = [0, 1, 2, 3].flatMap((page) => listMessages(exec, { limit: 2, page, include_context: false }).map((m) => m.id));
    expect(seen).toEqual([...ids].reverse()); // newest first, each exactly once
  });

  it("list_messages context is scoped to the matched chat", () => {
    put("x", T, "hi", CHAT); put("x", T + 1000, "other chat", "999@s.whatsapp.net"); // same id, other chat
    const [m] = listMessages(exec, { chat_jid: CHAT, limit: 5, page: 0 });
    expect(m.content).toBe("hi");
    expect((m as any).context_before).toEqual([]);
    expect((m as any).context_after).toEqual([]);
  });

  it("last interaction is the newest even on ties", () => {
    put("a"); put("b");
    expect(getLastInteraction(exec, CHAT)!.id).toBe("b");
  });
});

describe("message upsert", () => {
  it("re-seeing a message keeps its position and any stored raw payload", () => {
    put("a"); put("b", T, "msg b", CHAT, '{"media":1}'); put("c");
    put("b", T, "edited b"); // replay without raw (e.g. history re-sync)
    const ctx = getMessageContext(exec, "b", 1, 1)!;
    expect(ctx.before.map((m) => m.id)).toEqual(["a"]);
    expect(ctx.after.map((m) => m.id)).toEqual(["c"]);
    expect(ctx.message.content).toBe("edited b");
    expect((db.prepare("SELECT raw FROM messages WHERE id='b'").get() as any).raw).toBe('{"media":1}');
  });
});
