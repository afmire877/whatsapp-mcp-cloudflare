# whatsapp-mcp-worker

A WhatsApp MCP server that runs entirely on **Cloudflare Workers** (no containers, no Go bridge).
Same toolset as [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp), reimplemented in TypeScript on
[Baileys](https://github.com/WhiskeySockets/Baileys) + a SQLite-backed Durable Object.

- **Durable Object** holds the WhatsApp multi-device WebSocket, auth state and message history (DO SQLite).
- **Worker** authenticates requests and exposes a stateless Streamable-HTTP MCP endpoint at `/mcp`.
- Tools: `search_contacts`, `list_chats`, `get_chat`, `get_direct_chat_by_contact`, `get_contact_chats`, `list_messages`,
  `get_last_interaction`, `get_message_context`, `request_history`, `send_message`, `send_file` (from URL), `download_media`.

> ⚠️ Linking a personal WhatsApp account via an unofficial client can get the number banned, and anyone holding your
> token can read and send your messages. Treat `MCP_AUTH_TOKEN` like a password. Prompt injection from message content
> can exfiltrate data (the "lethal trifecta") — only connect to clients you trust.

## Deploy

```bash
npm install
openssl rand -hex 32 | npx wrangler secret put MCP_AUTH_TOKEN   # save this value
npx wrangler deploy
```

Needs the Workers **Paid** plan (SQLite Durable Objects; a 128 MB DO running 24/7 fits roughly within the included duration).

## Pair your phone (once)

Open `https://<worker>.workers.dev/<TOKEN>/qr` → WhatsApp → Settings → Linked devices → scan.
If you only have the phone, use a pairing code instead:
`curl -H "Authorization: Bearer $TOKEN" "https://<worker>.workers.dev/pair?phone=447700900123"`, then enter it under
*Link with phone number*. Check state any time: `GET /status`.

## Connect a client

- **Claude Code**: `claude mcp add --transport http whatsapp https://<worker>.workers.dev/mcp --header "Authorization: Bearer $TOKEN"`
- **claude.ai / clients without custom headers**: use `https://<worker>.workers.dev/<TOKEN>/mcp`

## How it stays connected

A DO alarm fires every 30 s and a cron trigger every 5 min to wake the Durable Object and reconnect if it was evicted or redeployed.
If WhatsApp logs the device out, auth is wiped and you re-pair via `/qr`.

## Caveats

- Not yet validated end-to-end with a real paired account. Verified locally under `wrangler dev`: bundling, auth (401 without token), MCP initialize/tools list/tool call, WebSocket connection to WhatsApp, pairing QR rendering.
- Full history sync is on (pairs as a "Desktop" device), so WhatsApp pushes your history right after pairing. DO memory is 128 MB, so a very large account could hit the limit on that first sync; if so, re-pair after setting `syncFullHistory: false` in `src/session.ts`. Use `request_history` to pull older messages for a single chat later.
- `send_file` takes a public URL (≤16 MB); `download_media` returns images inline, other files as base64 ≤1 MB.
- Voice notes must already be ogg/opus (no ffmpeg in Workers).

Local dev: `echo MCP_AUTH_TOKEN=dev > .dev.vars && npx wrangler dev`.
