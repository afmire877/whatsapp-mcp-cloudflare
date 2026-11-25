import { DurableObject } from "cloudflare:workers";
import makeWASocket, {
  DisconnectReason, Browsers, downloadMediaMessage, fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore, BufferJSON, jidNormalizedUser,
} from "@whiskeysockets/baileys";
import type { WASocket, WAMessage } from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import { SCHEMA, sqliteAuthState } from "./db";
import { handleMcp } from "./mcp";

export interface Env { WA: DurableObjectNamespace<WhatsAppSession>; MCP_AUTH_TOKEN: string }

const noop = () => {};
const logger: any = {
  level: "warn", trace: noop, debug: noop, info: noop,
  warn: (...a: unknown[]) => console.warn(...a), error: (...a: unknown[]) => console.error(...a),
  child() { return logger; },
};

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_INLINE_DOWNLOAD = 1024 * 1024;
const ALARM_MS = 30_000;

type Row = Record<string, any>;

export class WhatsAppSession extends DurableObject<Env> {
  private sock?: WASocket;
  private connecting = false;
  private qr?: string;
  private open = false;
  private lastError?: string;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(SCHEMA);
    if (this.getMeta("want") === "1") ctx.waitUntil(this.ensureConnected());
  }

  // ---------- meta helpers ----------
  private getMeta(k: string) {
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key=?", k).toArray()[0]?.value;
  }
  private setMeta(k: string, v: string) {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)", k, v);
  }
  private get sql() { return this.ctx.storage.sql; }

  // ---------- HTTP entry ----------
  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (path === "/mcp") {
      await this.ensureConnected();
      return handleMcp(req, this);
    }
    if (path === "/ensure") { await this.ensureConnected(); return new Response("ok"); }
    if (path === "/status") return Response.json(this.status());
    if (path === "/pair") {
      const phone = new URL(req.url).searchParams.get("phone")?.replace(/\D/g, "");
      if (!phone) return new Response("usage: /pair?phone=<number with country code>", { status: 400 });
      await this.startPairing();
      for (let i = 0; i < 40 && !this.sock; i++) await new Promise((r) => setTimeout(r, 250));
      await new Promise((r) => setTimeout(r, 2000));
      try { return new Response(await this.sock!.requestPairingCode(phone)); }
      catch (e) { return new Response(`failed: ${e}`, { status: 500 }); }
    }
    if (path === "/qr") return this.qrPage();
    return new Response("not found", { status: 404 });
  }

  private status() {
    const paired = !!this.sock?.authState.creds.me || !!this.loadCredsMe();
    return { paired, connected: this.open, qrPending: !!this.qr, wantConnected: this.getMeta("want") === "1", lastError: this.lastError ?? null };
  }
  private loadCredsMe() {
    const r = this.sql.exec<{ value: string }>("SELECT value FROM auth WHERE key='creds'").toArray()[0];
    return r ? JSON.parse(r.value, BufferJSON.reviver).me : undefined;
  }

  private async startPairing() {
    this.setMeta("want", "1");
    await this.ensureConnected();
  }

  private async qrPage(): Promise<Response> {
    await this.startPairing();
    if (!this.qr && !this.open) await new Promise((r) => setTimeout(r, 4000));
    let body: string;
    if (this.open) body = "<h2>✅ WhatsApp connected</h2>";
    else if (this.qr) body = `<h2>Scan with WhatsApp → Linked devices</h2>${await QRCode.toString(this.qr, { type: "svg", margin: 2 })}`;
    else body = "<h2>Starting… refreshing</h2>";
    return new Response(
      `<!doctype html><meta name=viewport content="width=device-width"><meta http-equiv=refresh content=10><style>body{font-family:system-ui;text-align:center;padding:2rem}svg{width:min(80vw,380px);height:auto}</style>${body}`,
      { headers: { "content-type": "text/html" } },
    );
  }

  // ---------- connection lifecycle ----------
  async alarm() {
    if (this.getMeta("want") !== "1") return;
    await this.ensureConnected();
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  async ensureConnected() {
    if (this.getMeta("want") === "1") await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    if (this.sock || this.connecting) return;
    this.connecting = true;
    try {
      const { state, saveCreds } = sqliteAuthState(this.ctx.storage);
      let version: [number, number, number] | undefined;
      try { version = (await fetchLatestBaileysVersion()).version as any; } catch {}
      const sock = makeWASocket({
        version,
        auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
        logger,
        browser: Browsers.macOS("Desktop"), // "Desktop" is required for WhatsApp to send full history
        printQRInTerminal: false,
        syncFullHistory: true,
        shouldSyncHistoryMessage: () => true,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        getMessage: async (key: any) => this.getRawMessage(key.id!, key.remoteJid!),
      } as any);
      this.sock = sock;

      sock.ev.on("creds.update", saveCreds);
      sock.ev.on("connection.update", (u) => {
        if (u.qr) this.qr = u.qr;
        if (u.connection === "open") {
          this.open = true; this.qr = undefined; this.lastError = undefined;
          this.setMeta("want", "1");
        }
        if (u.connection === "close") {
          this.open = false; this.sock = undefined;
          const code = (u.lastDisconnect?.error as any)?.output?.statusCode;
          this.lastError = `closed: ${code ?? (u.lastDisconnect?.error as any)?.message}`;
          if (code === DisconnectReason.loggedOut) {
            this.sql.exec("DELETE FROM auth"); this.setMeta("want", "0");
          } else {
            // restartRequired (515) happens right after pairing; others: retry shortly
            setTimeout(() => this.ctx.waitUntil(this.ensureConnected()), code === DisconnectReason.restartRequired ? 0 : 3000);
          }
        }
      });
      sock.ev.on("messages.upsert", ({ messages }) => this.ctx.storage.transactionSync(() => messages.forEach((m) => this.storeMessage(m))));
      sock.ev.on("messaging-history.set", ({ chats, contacts, messages }) => this.ctx.storage.transactionSync(() => {
        contacts?.forEach((c) => this.upsertContact(c.id, c.name ?? c.notify));
        chats?.forEach((c) => this.upsertChat(c.id!, c.name ?? undefined, c.conversationTimestamp ? Number(c.conversationTimestamp) * 1000 : undefined));
        messages?.forEach((m) => this.storeMessage(m));
      }));
      sock.ev.on("contacts.upsert", (cs) => cs.forEach((c) => this.upsertContact(c.id, c.name ?? c.notify)));
      sock.ev.on("contacts.update", (cs) => cs.forEach((c) => c.id && this.upsertContact(c.id, c.name ?? c.notify)));
      sock.ev.on("chats.upsert", (cs) => cs.forEach((c) => this.upsertChat(c.id!, c.name ?? undefined)));
    } catch (e) {
      this.lastError = String(e); this.sock = undefined;
    } finally {
      this.connecting = false;
    }
  }

  // ---------- storage ----------
  private upsertContact(jid: string, name?: string | null) {
    if (!jid || !name) return;
    this.sql.exec("INSERT INTO contacts (jid,name) VALUES (?,?) ON CONFLICT(jid) DO UPDATE SET name=excluded.name", jid, name);
  }
  private upsertChat(jid: string, name?: string, ts?: number) {
    if (!jid || jid === "status@broadcast") return;
    this.sql.exec(
      `INSERT INTO chats (jid,name,last_message_time) VALUES (?,?,?)
       ON CONFLICT(jid) DO UPDATE SET name=COALESCE(excluded.name,chats.name), last_message_time=MAX(COALESCE(chats.last_message_time,0),COALESCE(excluded.last_message_time,0))`,
      jid, name ?? null, ts ?? null);
  }

  private storeMessage(m: WAMessage) {
    const key = m.key; const k: any = key;
    if (!key.id || !key.remoteJid || key.remoteJid === "status@broadcast") return;
    const chat = key.remoteJid.endsWith("@lid") && k.remoteJidAlt ? k.remoteJidAlt : key.remoteJid;
    const msg: any = m.message?.ephemeralMessage?.message ?? m.message?.viewOnceMessage?.message ?? m.message;
    if (!msg) return;
    const media = (["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage"] as const).find((t) => msg[t]);
    const content: string =
      msg.conversation ?? msg.extendedTextMessage?.text ?? (media && msg[media].caption) ?? "";
    if (!content && !media) return;
    const ts = (Number(m.messageTimestamp) || Math.floor(Date.now() / 1000)) * 1000;
    const sender = key.fromMe ? "me" : jidNormalizedUser(k.participantAlt ?? key.participant ?? chat).split("@")[0];
    if (m.pushName && !key.fromMe) this.upsertContact(k.participantAlt ?? key.participant ?? chat, m.pushName);
    this.upsertChat(chat, undefined, ts);
    const raw = key.fromMe || media ? JSON.stringify(m, BufferJSON.replacer) : null;
    this.sql.exec(
      `INSERT OR REPLACE INTO messages (id,chat_jid,sender,content,timestamp,is_from_me,media_type,filename,raw) VALUES (?,?,?,?,?,?,?,?,?)`,
      key.id, chat, sender, content, ts, key.fromMe ? 1 : 0, media?.replace("Message", "") ?? null, media ? msg[media].fileName ?? null : null, raw);
  }

  private getRawMessage(id: string, jid: string) {
    const r = this.sql.exec<{ raw: string }>("SELECT raw FROM messages WHERE id=? AND chat_jid=? AND raw IS NOT NULL", id, jid).toArray()[0];
    return r ? JSON.parse(r.raw, BufferJSON.reviver).message : undefined;
  }

  // ---------- queries (used by MCP tools) ----------
  private fmtMsg(r: Row) {
    return { id: r.id, chat_jid: r.chat_jid, chat_name: r.chat_name ?? null, sender: r.is_from_me ? "me" : (r.sender_name ?? r.sender),
      sender_phone: r.is_from_me ? null : r.sender, timestamp: new Date(r.timestamp).toISOString(), content: r.content, is_from_me: !!r.is_from_me, media_type: r.media_type ?? null, filename: r.filename ?? null };
  }
  private readonly msgSelect = `SELECT m.id,m.chat_jid,m.sender,m.content,m.timestamp,m.is_from_me,m.media_type,m.filename,
    c.name AS chat_name, (SELECT name FROM contacts WHERE jid LIKE m.sender||'@%' LIMIT 1) AS sender_name
    FROM messages m LEFT JOIN chats c ON c.jid=m.chat_jid`;

  searchContacts(q: string) {
    const like = `%${q}%`;
    return this.sql.exec(
      `SELECT jid, name FROM (SELECT jid,name FROM contacts UNION SELECT jid,name FROM chats WHERE name IS NOT NULL)
       WHERE jid NOT LIKE '%@g.us' AND (LOWER(name) LIKE LOWER(?) OR jid LIKE ?) LIMIT 50`, like, like).toArray()
      .map((r: Row) => ({ phone_number: String(r.jid).split("@")[0], name: r.name, jid: r.jid }));
  }
  listChats(q: string | undefined, limit: number, page: number, includeLast = true, sortBy: "last_active" | "name" = "last_active") {
    const like = `%${q ?? ""}%`;
    const order = sortBy === "name" ? "LOWER(name) ASC" : "last_message_time DESC";
    return this.sql.exec(
      `SELECT * FROM (SELECT c.jid, COALESCE(c.name,(SELECT name FROM contacts WHERE jid=c.jid)) AS name, c.last_message_time,
        (SELECT content FROM messages WHERE chat_jid=c.jid ORDER BY timestamp DESC LIMIT 1) AS last_message,
        (SELECT sender FROM messages WHERE chat_jid=c.jid ORDER BY timestamp DESC LIMIT 1) AS last_sender,
        (SELECT is_from_me FROM messages WHERE chat_jid=c.jid ORDER BY timestamp DESC LIMIT 1) AS last_is_from_me
       FROM chats c) WHERE (? = '%%' OR LOWER(COALESCE(name,'')) LIKE LOWER(?) OR jid LIKE ?)
       ORDER BY ${order} LIMIT ? OFFSET ?`, like, like, like, limit, page * limit).toArray()
      .map((r: Row) => ({
        jid: r.jid, name: r.name, is_group: String(r.jid).endsWith("@g.us"),
        last_message_time: r.last_message_time ? new Date(r.last_message_time).toISOString() : null,
        ...(includeLast ? { last_message: r.last_message, last_sender: r.last_is_from_me ? "me" : r.last_sender, last_is_from_me: !!r.last_is_from_me } : {}),
      }));
  }
  getChat(jid: string, includeLast = true) { return this.listChats(jid, 1000, 0, includeLast).find((c) => c.jid === jid); }
  getDirectChatByContact(phone: string) {
    return this.listChats(undefined, 10000, 0).find((c) => !c.is_group && c.jid.startsWith(phone.replace(/\D/g, "") + "@"));
  }
  getContactChats(jid: string, limit: number, page: number) {
    const user = jid.split("@")[0];
    return this.sql.exec(
      `SELECT DISTINCT c.jid, c.name, c.last_message_time FROM chats c JOIN messages m ON m.chat_jid=c.jid
       WHERE m.sender=? OR c.jid LIKE ? ORDER BY c.last_message_time DESC LIMIT ? OFFSET ?`, user, `${user}@%`, limit, page * limit).toArray();
  }
  listMessages(a: { after?: string; before?: string; sender_phone_number?: string; chat_jid?: string; query?: string; limit: number; page: number; include_context?: boolean; context_before?: number; context_after?: number }) {
    const where: string[] = []; const p: any[] = [];
    if (a.after) { where.push("m.timestamp > ?"); p.push(Date.parse(a.after)); }
    if (a.before) { where.push("m.timestamp < ?"); p.push(Date.parse(a.before)); }
    if (a.sender_phone_number) { where.push("m.sender = ?"); p.push(a.sender_phone_number.replace(/\D/g, "")); }
    if (a.chat_jid) { where.push("m.chat_jid = ?"); p.push(a.chat_jid); }
    if (a.query) { where.push("LOWER(m.content) LIKE LOWER(?)"); p.push(`%${a.query}%`); }
    const sql = `${this.msgSelect} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY m.timestamp DESC LIMIT ? OFFSET ?`;
    const rows = this.sql.exec<Row>(sql, ...p, a.limit, a.page * a.limit).toArray();
    if (!(a.include_context ?? true)) return rows.map((r) => this.fmtMsg(r));
    const nb = a.context_before ?? 1, na = a.context_after ?? 1;
    return rows.map((r) => {
      const ctx = this.getMessageContext(r.id, nb, na);
      return { ...this.fmtMsg(r), context_before: ctx?.before ?? [], context_after: ctx?.after ?? [] };
    });
  }
  getLastInteraction(jid: string) {
    const user = jid.split("@")[0];
    const r = this.sql.exec(`${this.msgSelect} WHERE m.sender=? OR m.chat_jid LIKE ? ORDER BY m.timestamp DESC LIMIT 1`, user, `${user}@%`).toArray()[0];
    return r && this.fmtMsg(r);
  }
  getMessageContext(id: string, before: number, after: number) {
    const t = this.sql.exec<Row>("SELECT chat_jid,timestamp FROM messages WHERE id=?", id).toArray()[0];
    if (!t) return undefined;
    const b = this.sql.exec(`${this.msgSelect} WHERE m.chat_jid=? AND m.timestamp<? ORDER BY m.timestamp DESC LIMIT ?`, t.chat_jid, t.timestamp, before).toArray().reverse();
    const m = this.sql.exec(`${this.msgSelect} WHERE m.id=? AND m.chat_jid=?`, id, t.chat_jid).toArray();
    const a = this.sql.exec(`${this.msgSelect} WHERE m.chat_jid=? AND m.timestamp>? ORDER BY m.timestamp ASC LIMIT ?`, t.chat_jid, t.timestamp, after).toArray();
    return { before: b.map((r) => this.fmtMsg(r)), message: m.map((r) => this.fmtMsg(r))[0], after: a.map((r) => this.fmtMsg(r)) };
  }

  // ---------- actions ----------
  private toJid(recipient: string) {
    return recipient.includes("@") ? recipient : `${recipient.replace(/\D/g, "")}@s.whatsapp.net`;
  }
  private requireOpen() {
    if (!this.sock || !this.open) throw new Error("WhatsApp is not connected. Open /<token>/qr to pair, or retry in a few seconds.");
    return this.sock;
  }
  /** Ask the phone for older messages in a chat; they arrive asynchronously via messaging-history.set. */
  async requestHistory(chatJid: string, count: number) {
    const sock = this.requireOpen();
    const oldest = this.sql.exec<Row>("SELECT id,timestamp,is_from_me FROM messages WHERE chat_jid=? ORDER BY timestamp ASC LIMIT 1", chatJid).toArray()[0];
    if (!oldest) return { success: false, error: "No local messages in this chat to anchor the request on" };
    await sock.fetchMessageHistory(Math.min(count, 50), { remoteJid: chatJid, id: oldest.id, fromMe: !!oldest.is_from_me }, Math.floor(oldest.timestamp / 1000));
    return { success: true, note: "Requested; older messages will appear in list_messages shortly." };
  }
  async sendText(recipient: string, message: string) {
    const sock = this.requireOpen();
    const r = await sock.sendMessage(this.toJid(recipient), { text: message });
    return { success: true, message_id: r?.key.id };
  }
  async sendFile(recipient: string, url: string, caption?: string, filename?: string, voice?: boolean) {
    const sock = this.requireOpen();
    const res = await fetch(url);
    if (!res.ok) return { success: false, error: `fetch failed: ${res.status}` };
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_UPLOAD) return { success: false, error: "file too large (16MB max)" };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_UPLOAD) return { success: false, error: "file too large (16MB max)" };
    const mimetype = (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0];
    const name = filename ?? decodeURIComponent(new URL(url).pathname.split("/").pop() || "file");
    const data = Buffer.from(buf);
    const content: any = voice ? { audio: data, ptt: true, mimetype: "audio/ogg; codecs=opus" }
      : mimetype.startsWith("image/") ? { image: data, caption, mimetype }
      : mimetype.startsWith("video/") ? { video: data, caption, mimetype }
      : mimetype.startsWith("audio/") ? { audio: data, mimetype }
      : { document: data, mimetype, fileName: name, caption };
    const r = await sock.sendMessage(this.toJid(recipient), content);
    return { success: true, message_id: r?.key.id };
  }
  async downloadMedia(id: string, chat: string): Promise<{ error: string } | { base64: string; mimetype: string; filename?: string; size: number }> {
    const sock = this.requireOpen();
    const r = this.sql.exec<{ raw: string }>("SELECT raw FROM messages WHERE id=? AND chat_jid=? AND media_type IS NOT NULL", id, chat).toArray()[0];
    if (!r) return { error: "No media message found with that id/chat" };
    const msg: WAMessage = JSON.parse(r.raw, BufferJSON.reviver);
    const inner: any = msg.message;
    const part = inner.imageMessage ?? inner.videoMessage ?? inner.audioMessage ?? inner.documentMessage ?? inner.stickerMessage;
    const size = Number(part?.fileLength ?? 0);
    if (!part?.mimetype?.startsWith("image/") && size > MAX_INLINE_DOWNLOAD) return { error: `File is ${size} bytes; over the 1MB inline limit` };
    if (size > 8 * 1024 * 1024) return { error: "File too large to download in a Worker" };
    const buf = (await downloadMediaMessage(msg, "buffer", {}, { logger, reuploadRequest: sock.updateMediaMessage })) as Buffer;
    return { base64: buf.toString("base64"), mimetype: part.mimetype, filename: part.fileName, size: buf.length };
  }
}
