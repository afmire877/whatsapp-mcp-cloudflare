import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { MESSAGE_UPSERT, SCHEMA } from "../src/db";
import { getLastInteraction, getMessageContext, listChats, listMessages, searchContacts, type Exec } from "../src/queries";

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

describe("chats", () => {
  const chat = (jid: string, name: string | null, ts: number) =>
    db.prepare("INSERT INTO chats (jid,name,last_message_time) VALUES (?,?,?)").run(jid, name, ts);
  beforeEach(() => {
    chat("4477@s.whatsapp.net", "Bob", 3000); chat("4488@s.whatsapp.net", "alice", 1000);
    chat("123@g.us", "Zed group", 2000); chat("44770@s.whatsapp.net", null, 500);
  });

  it("finds one chat by exact jid", () => {
    expect(listChats(exec, { jid: "4477@s.whatsapp.net", limit: 1, page: 0 }).map((c) => c.jid)).toEqual(["4477@s.whatsapp.net"]);
    expect(listChats(exec, { jid: "nope@s.whatsapp.net", limit: 1, page: 0 })).toEqual([]);
  });

  it("finds the 1:1 chat by phone number and not a longer number or a group", () => {
    const hit = listChats(exec, { phone: "4477", limit: 1, page: 0 });
    expect(hit.map((c) => c.jid)).toEqual(["4477@s.whatsapp.net"]); // not 44770@…
    expect(listChats(exec, { phone: "123", limit: 1, page: 0 })).toEqual([]); // 123@g.us is a group
  });

  it("sorts by activity or name and can omit the last message", () => {
    expect(listChats(exec, { limit: 10, page: 0 }).map((c) => c.name)).toEqual(["Bob", "Zed group", "alice", null]);
    expect(listChats(exec, { limit: 10, page: 0, sortBy: "name" }).map((c) => c.name)).toEqual([null, "alice", "Bob", "Zed group"]);
    expect("last_message" in listChats(exec, { limit: 1, page: 0, includeLast: false })[0]).toBe(false);
  });

  it("treats % and _ in a search as plain text", () => {
    chat("55@s.whatsapp.net", "100% Club", 10); chat("66@s.whatsapp.net", "a_b", 11);
    expect(listChats(exec, { query: "100%", limit: 10, page: 0 }).map((c) => c.name)).toEqual(["100% Club"]);
    expect(listChats(exec, { query: "a_b", limit: 10, page: 0 }).map((c) => c.name)).toEqual(["a_b"]); // "_" is not "any char"
    expect(searchContacts(exec, "%")).toEqual([{ phone_number: "55", name: "100% Club", jid: "55@s.whatsapp.net" }]);
  });
});

describe("message filters", () => {
  it("treats % and _ in a message search as plain text", () => {
    put("a", T, "sale 50% off"); put("b", T + 1, "sale 50 dollars"); put("c", T + 2, "snake_case");
    const find = (query: string) => listMessages(exec, { query, limit: 10, page: 0, include_context: false }).map((m) => m.id);
    expect(find("50%")).toEqual(["a"]);
    expect(find("e_c")).toEqual(["c"]);
    expect(find("%")).toEqual(["a"]);
  });

  it("rejects an invalid date instead of silently returning nothing", () => {
    put("a");
    expect(() => listMessages(exec, { after: "last tuesday", limit: 5, page: 0 })).toThrow(/Invalid 'after' date/);
    expect(() => listMessages(exec, { before: "x", limit: 5, page: 0 })).toThrow(/Invalid 'before' date/);
    expect(listMessages(exec, { after: "2020-01-01", limit: 5, page: 0, include_context: false })).toHaveLength(1);
  });
});
