export type Exec = (sql: string, ...params: any[]) => Record<string, any>[];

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
  if (a.after) { where.push("m.timestamp > ?"); p.push(Date.parse(a.after)); }
  if (a.before) { where.push("m.timestamp < ?"); p.push(Date.parse(a.before)); }
  if (a.sender_phone_number) { where.push("m.sender = ?"); p.push(a.sender_phone_number.replace(/\D/g, "")); }
  if (a.chat_jid) { where.push("m.chat_jid = ?"); p.push(a.chat_jid); }
  if (a.query) { where.push("LOWER(m.content) LIKE LOWER(?)"); p.push(`%${a.query}%`); }
  const rows = exec(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ${NEWEST_FIRST} LIMIT ? OFFSET ?`, ...p, a.limit, a.page * a.limit);
  if (!(a.include_context ?? true)) return rows.map(fmtMsg);
  return rows.map((r) => {
    const ctx = getMessageContext(exec, r.id, a.context_before ?? 1, a.context_after ?? 1, r.chat_jid);
    return { ...fmtMsg(r), context_before: ctx?.before ?? [], context_after: ctx?.after ?? [] };
  });
}

export function getLastInteraction(exec: Exec, jid: string) {
  const user = jid.split("@")[0];
  const r = exec(`${SELECT} WHERE m.sender=? OR m.chat_jid LIKE ? ${NEWEST_FIRST} LIMIT 1`, user, `${user}@%`)[0];
  return r && fmtMsg(r);
}
