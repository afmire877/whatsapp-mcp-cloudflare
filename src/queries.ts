export type Exec = (sql: string, ...params: any[]) => Record<string, any>[];

/** Escape LIKE wildcards in user text. Use with `LIKE ? ESCAPE '\\'`. */
export const esc = (s: string) => s.replace(/[\\%_]/g, "\\$&");
const contains = (s: string) => `%${esc(s)}%`;

function parseDate(label: string, s: string) {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`Invalid '${label}' date "${s}": use an ISO-8601 string like 2025-01-31 or 2025-01-31T09:00:00Z`);
  return t;
}

const SELECT = `SELECT m.id,m.chat_jid,m.sender,m.content,m.timestamp,m.is_from_me,m.media_type,m.filename,
  c.name AS chat_name, (SELECT name FROM contacts WHERE jid LIKE m.sender||'@%' LIMIT 1) AS sender_name
  FROM messages m LEFT JOIN chats c ON c.jid=m.chat_jid`;
// WhatsApp timestamps are whole seconds, so ties are common: rowid (insert order) is the tiebreaker.
const NEWEST_FIRST = "ORDER BY m.timestamp DESC, m.rowid DESC";

export function fmtMsg(r: Record<string, any>) {
  return { id: r.id, chat_jid: r.chat_jid, chat_name: r.chat_name ?? null, sender: r.is_from_me ? "me" : (r.sender_name ?? r.sender),
    sender_phone: r.is_from_me ? null : r.sender, timestamp: new Date(r.timestamp).toISOString(), content: r.content,
    is_from_me: !!r.is_from_me, media_type: r.media_type ?? null, filename: r.filename ?? null };
}

export function getMessageContext(exec: Exec, id: string, before: number, after: number, chatJid?: string) {
  const t = exec(`SELECT rowid AS rid, chat_jid, timestamp FROM messages WHERE id=?${chatJid ? " AND chat_jid=?" : ""} LIMIT 1`, ...(chatJid ? [id, chatJid] : [id]))[0];
  if (!t) return undefined;
  const b = exec(`${SELECT} WHERE m.chat_jid=? AND (m.timestamp<? OR (m.timestamp=? AND m.rowid<?)) ${NEWEST_FIRST} LIMIT ?`,
    t.chat_jid, t.timestamp, t.timestamp, t.rid, before).reverse();
  const m = exec(`${SELECT} WHERE m.rowid=?`, t.rid)[0];
  const a = exec(`${SELECT} WHERE m.chat_jid=? AND (m.timestamp>? OR (m.timestamp=? AND m.rowid>?)) ORDER BY m.timestamp ASC, m.rowid ASC LIMIT ?`,
    t.chat_jid, t.timestamp, t.timestamp, t.rid, after);
  return { before: b.map(fmtMsg), message: fmtMsg(m), after: a.map(fmtMsg) };
}

export interface ListMessagesArgs {
  after?: string; before?: string; sender_phone_number?: string; chat_jid?: string; query?: string;
  limit: number; page: number; include_context?: boolean; context_before?: number; context_after?: number;
}

export function listMessages(exec: Exec, a: ListMessagesArgs) {
  const where: string[] = []; const p: any[] = [];
  if (a.after) { where.push("m.timestamp > ?"); p.push(parseDate("after", a.after)); }
  if (a.before) { where.push("m.timestamp < ?"); p.push(parseDate("before", a.before)); }
  if (a.sender_phone_number) { where.push("m.sender = ?"); p.push(a.sender_phone_number.replace(/\D/g, "")); }
  if (a.chat_jid) { where.push("m.chat_jid = ?"); p.push(a.chat_jid); }
  if (a.query) { where.push("LOWER(m.content) LIKE LOWER(?) ESCAPE '\\'"); p.push(contains(a.query)); }
  const rows = exec(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ${NEWEST_FIRST} LIMIT ? OFFSET ?`, ...p, a.limit, a.page * a.limit);
  if (!(a.include_context ?? true)) return rows.map(fmtMsg);
  return rows.map((r) => {
    const ctx = getMessageContext(exec, r.id, a.context_before ?? 1, a.context_after ?? 1, r.chat_jid);
    return { ...fmtMsg(r), context_before: ctx?.before ?? [], context_after: ctx?.after ?? [] };
  });
}

export function getLastInteraction(exec: Exec, jid: string) {
  const user = jid.split("@")[0];
  const r = exec(`${SELECT} WHERE m.sender=? OR m.chat_jid LIKE ? ESCAPE '\\' ${NEWEST_FIRST} LIMIT 1`, user, `${esc(user)}@%`)[0];
  return r && fmtMsg(r);
}

export function searchContacts(exec: Exec, query: string) {
  return exec(
    `SELECT jid, name FROM (SELECT jid,name FROM contacts UNION SELECT jid,name FROM chats WHERE name IS NOT NULL)
     WHERE jid NOT LIKE '%@g.us' AND (LOWER(name) LIKE LOWER(?) ESCAPE '\\' OR jid LIKE ? ESCAPE '\\') LIMIT 50`, contains(query), contains(query))
    .map((r) => ({ phone_number: String(r.jid).split("@")[0], name: r.name, jid: r.jid }));
}

export interface ListChatsArgs {
  query?: string; limit: number; page: number; includeLast?: boolean; sortBy?: "last_active" | "name";
  jid?: string; /** exact chat */ phone?: string; /** 1:1 chat with this phone number (digits) */
}

export function listChats(exec: Exec, a: ListChatsArgs) {
  const where: string[] = []; const p: any[] = [];
  if (a.query) { where.push("(LOWER(COALESCE(name,'')) LIKE LOWER(?) ESCAPE '\\' OR jid LIKE ? ESCAPE '\\')"); p.push(contains(a.query), contains(a.query)); }
  if (a.jid) { where.push("jid = ?"); p.push(a.jid); }
  if (a.phone) { where.push("jid LIKE ? ESCAPE '\\' AND jid NOT LIKE '%@g.us'"); p.push(`${esc(a.phone)}@%`); }
  const order = a.sortBy === "name" ? "LOWER(name) ASC" : "last_message_time DESC";
  return exec(
    `SELECT * FROM (SELECT c.jid, COALESCE(c.name,(SELECT name FROM contacts WHERE jid=c.jid)) AS name, c.last_message_time,
      (SELECT content FROM messages WHERE chat_jid=c.jid ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_message,
      (SELECT sender FROM messages WHERE chat_jid=c.jid ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_sender,
      (SELECT is_from_me FROM messages WHERE chat_jid=c.jid ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_is_from_me
     FROM chats c) ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY ${order} LIMIT ? OFFSET ?`, ...p, a.limit, a.page * a.limit)
    .map((r) => ({
      jid: r.jid, name: r.name, is_group: String(r.jid).endsWith("@g.us"),
      last_message_time: r.last_message_time ? new Date(r.last_message_time).toISOString() : null,
      ...((a.includeLast ?? true) ? { last_message: r.last_message, last_sender: r.last_is_from_me ? "me" : r.last_sender, last_is_from_me: !!r.last_is_from_me } : {}),
    }));
}

export function getContactChats(exec: Exec, jid: string, limit: number, page: number) {
  const user = jid.split("@")[0];
  return exec(
    `SELECT DISTINCT c.jid, c.name, c.last_message_time FROM chats c JOIN messages m ON m.chat_jid=c.jid
     WHERE m.sender=? OR c.jid LIKE ? ESCAPE '\\' ORDER BY c.last_message_time DESC LIMIT ? OFFSET ?`, user, `${esc(user)}@%`, limit, page * limit);
}
