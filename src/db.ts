import { BufferJSON, initAuthCreds, proto } from "@whiskeysockets/baileys";
import type { AuthenticationCreds, AuthenticationState, SignalDataTypeMap } from "@whiskeysockets/baileys";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS auth (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (jid TEXT PRIMARY KEY, name TEXT, last_message_time INTEGER);
CREATE TABLE IF NOT EXISTS contacts (jid TEXT PRIMARY KEY, name TEXT);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT NOT NULL, chat_jid TEXT NOT NULL, sender TEXT, content TEXT, timestamp INTEGER NOT NULL,
  is_from_me INTEGER NOT NULL, media_type TEXT, filename TEXT, raw TEXT,
  PRIMARY KEY (id, chat_jid)
);
CREATE INDEX IF NOT EXISTS idx_msg_chat_ts ON messages (chat_jid, timestamp);
CREATE INDEX IF NOT EXISTS idx_msg_ts ON messages (timestamp);
`;

/** Upsert that keeps the row (and its rowid, which orders same-second messages) when a message is seen again. */
export const MESSAGE_UPSERT = `INSERT INTO messages (id,chat_jid,sender,content,timestamp,is_from_me,media_type,filename,raw) VALUES (?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id,chat_jid) DO UPDATE SET sender=excluded.sender, content=excluded.content, timestamp=excluded.timestamp,
  is_from_me=excluded.is_from_me, media_type=excluded.media_type, filename=excluded.filename, raw=COALESCE(excluded.raw, messages.raw)`;

/** Baileys auth state persisted in Durable Object SQLite. */
export function sqliteAuthState(storage: DurableObjectStorage): { state: AuthenticationState; saveCreds: () => Promise<void> } {
  const sql = storage.sql;
  const read = (k: string) => {
    const r = sql.exec<{ value: string }>("SELECT value FROM auth WHERE key = ?", k).toArray();
    return r.length ? JSON.parse(r[0].value, BufferJSON.reviver) : null;
  };
  const write = (k: string, v: unknown) => {
    if (v == null) sql.exec("DELETE FROM auth WHERE key = ?", k);
    else sql.exec("INSERT OR REPLACE INTO auth (key, value) VALUES (?, ?)", k, JSON.stringify(v, BufferJSON.replacer));
  };
  const creds: AuthenticationCreds = read("creds") ?? initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            let v = read(`${type}-${id}`);
            if (type === "app-state-sync-key" && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }
          return out;
        },
        set: async (data) => {
          storage.transactionSync(() => {
            for (const cat in data) for (const id in (data as any)[cat]) write(`${cat}-${id}`, (data as any)[cat][id]);
          });
        },
      },
    },
    saveCreds: async () => write("creds", creds),
  };
}
