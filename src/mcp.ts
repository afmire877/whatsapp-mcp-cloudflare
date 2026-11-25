import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { WhatsAppSession } from "./session";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });

export async function handleMcp(req: Request, wa: WhatsAppSession): Promise<Response> {
  const server = new McpServer({ name: "whatsapp", version: "1.0.0" });

  server.registerTool("search_contacts", {
    description: "Search WhatsApp contacts and chats by name or phone number.",
    inputSchema: { query: z.string() },
  }, async ({ query }) => text(wa.searchContacts(query)));

  server.registerTool("list_chats", {
    description: "List WhatsApp chats, most recently active first.",
    inputSchema: {
      query: z.string().optional(), limit: z.number().int().default(20), page: z.number().int().default(0),
      include_last_message: z.boolean().default(true), sort_by: z.enum(["last_active", "name"]).default("last_active"),
    },
  }, async (a) => text(wa.listChats(a.query, a.limit, a.page, a.include_last_message, a.sort_by)));

  server.registerTool("get_chat", {
    description: "Get chat metadata by JID.",
    inputSchema: { chat_jid: z.string(), include_last_message: z.boolean().default(true) },
  }, async (a) => text(wa.getChat(a.chat_jid, a.include_last_message) ?? "Chat not found"));

  server.registerTool("get_direct_chat_by_contact", {
    description: "Find the direct (1:1) chat with a phone number.",
    inputSchema: { sender_phone_number: z.string() },
  }, async ({ sender_phone_number }) => text(wa.getDirectChatByContact(sender_phone_number) ?? "Chat not found"));

  server.registerTool("get_contact_chats", {
    description: "List all chats (direct and group) involving a contact JID.",
    inputSchema: { jid: z.string(), limit: z.number().int().default(20), page: z.number().int().default(0) },
  }, async (a) => text(wa.getContactChats(a.jid, a.limit, a.page)));

  server.registerTool("list_messages", {
    description: "Get messages matching filters. Dates are ISO-8601.",
    inputSchema: {
      after: z.string().optional(), before: z.string().optional(),
      sender_phone_number: z.string().optional(), chat_jid: z.string().optional(),
      query: z.string().optional(), limit: z.number().int().default(20), page: z.number().int().default(0),
      include_context: z.boolean().default(true), context_before: z.number().int().default(1), context_after: z.number().int().default(1),
    },
  }, async (a) => text(wa.listMessages(a)));

  server.registerTool("request_history", {
    description: "Ask the linked phone for older messages in a chat (up to 50 per call). Results arrive asynchronously; call list_messages afterwards.",
    inputSchema: { chat_jid: z.string(), count: z.number().int().default(50) },
  }, async (a) => text(await wa.requestHistory(a.chat_jid, a.count)));

  server.registerTool("get_last_interaction", {
    description: "Most recent message involving a contact (phone number or JID).",
    inputSchema: { jid: z.string() },
  }, async ({ jid }) => text(wa.getLastInteraction(jid) ?? "No messages found"));

  server.registerTool("get_message_context", {
    description: "Messages surrounding a given message.",
    inputSchema: { message_id: z.string(), before: z.number().int().default(5), after: z.number().int().default(5) },
  }, async (a) => text(wa.getMessageContext(a.message_id, a.before, a.after) ?? "Message not found"));

  server.registerTool("send_message", {
    description: "Send a WhatsApp text message to a phone number (country code, no + or symbols) or a JID (use for groups).",
    inputSchema: { recipient: z.string(), message: z.string() },
  }, async ({ recipient, message }) => text(await wa.sendText(recipient, message)));

  server.registerTool("send_file", {
    description: "Send an image, video, document or audio file from a public URL. Set voice_note=true to send audio as a playable voice message (audio should be ogg/opus).",
    inputSchema: {
      recipient: z.string(), url: z.string().url(), caption: z.string().optional(),
      filename: z.string().optional(), voice_note: z.boolean().default(false),
    },
  }, async (a) => text(await wa.sendFile(a.recipient, a.url, a.caption, a.filename, a.voice_note)));

  server.registerTool("download_media", {
    description: "Download media from a message. Images are returned inline; other files as base64 (max ~1MB).",
    inputSchema: { message_id: z.string(), chat_jid: z.string() },
  }, async (a) => {
    const r = await wa.downloadMedia(a.message_id, a.chat_jid);
    if ("error" in r) return text(r.error);
    if (r.mimetype.startsWith("image/")) return { content: [{ type: "image" as const, data: r.base64, mimeType: r.mimetype }] };
    return text({ filename: r.filename, mimetype: r.mimetype, size: r.size, base64: r.base64 });
  });

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
