# whatsapp-mcp-cloudflare

[![CI](https://github.com/afmire877/whatsapp-mcp-cloudflare/actions/workflows/ci.yml/badge.svg)](https://github.com/afmire877/whatsapp-mcp-cloudflare/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A WhatsApp MCP server on Cloudflare Workers.

Give your AI assistant access to your WhatsApp — search and read messages, send text and files — from a single
**Cloudflare Worker**. No server, no containers, no local bridge. Connect it to Claude (or any MCP client) over HTTP.

Built on [Baileys](https://github.com/WhiskeySockets/Baileys) and one SQLite-backed Durable Object. The toolset is
modelled on [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp) (Go + Python, runs locally); this is a
from-scratch TypeScript reimplementation for Workers.

> **Unofficial & use at your own risk.** Not affiliated with or endorsed by WhatsApp or Meta. It links to your account as
> a "linked device" using the unofficial WhatsApp Web protocol, which can get a number restricted or banned.
> Anyone with your `MCP_AUTH_TOKEN` can read and send your messages. Read [SECURITY.md](SECURITY.md) first.

## How it works

```
MCP client ──HTTPS──▶ Worker (auth) ──▶ Durable Object ──WebSocket──▶ WhatsApp
                                          │  Baileys session + SQLite
                                          └─ chats, contacts, messages, auth keys
```

- The **Worker** checks your token and forwards `/mcp` (stateless Streamable HTTP), `/qr`, `/pair`, `/status`.
- The **Durable Object** keeps the WhatsApp connection open (30 s alarm + 5 min cron to reconnect), stores messages as they
  arrive, and answers MCP tool calls from its own SQLite database.

## Tools

| Tool | What it does |
|---|---|
| `list_chats`, `get_chat`, `search_contacts` | Browse chats and contacts (`sort_by`, `include_last_message`, text query) |
| `list_messages` | Filter by chat, sender, date range or text; optional surrounding context |
| `get_message_context`, `get_last_interaction` | Neighbouring messages; latest message with a contact |
| `get_direct_chat_by_contact`, `get_contact_chats` | Find chats for a phone number / JID |
| `request_history` | Ask your phone for older messages in a chat |
| `send_message` | Send text to a number or group JID |
| `send_file` | Send an image/video/document/audio from a public URL (≤16 MB); `voice_note` needs ogg/opus |
| `download_media` | Fetch media from a message (images inline, other files as base64 ≤1 MB) |

## Quickstart

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/afmire877/whatsapp-mcp-cloudflare)

Or from a clone (needs the Workers **Paid** plan for Durable Objects):

```bash
git clone https://github.com/afmire877/whatsapp-mcp-cloudflare.git && cd whatsapp-mcp-cloudflare
npm install
openssl rand -hex 32 | tee /dev/stderr | npx wrangler secret put MCP_AUTH_TOKEN   # save the printed value
npx wrangler deploy
```

### Pair your phone (once)

Open `https://<your-worker>.workers.dev/<TOKEN>/qr` → WhatsApp → Settings → Linked devices → Link a device → scan.
You have 3 minutes; reload to retry. On the phone you're linking, use a code instead:

```bash
curl -H "Authorization: Bearer $TOKEN" "https://<your-worker>.workers.dev/pair?phone=<country code + number, digits only>"
```

Check state any time with `GET /status` (`paired`, `connected`, `lastError`).

### Connect a client

```bash
# Claude Code (token in a header — preferred)
claude mcp add --transport http whatsapp https://<your-worker>.workers.dev/mcp \
  --header "Authorization: Bearer $TOKEN"
```

For clients that can't send headers (e.g. claude.ai custom connectors) use `https://<your-worker>.workers.dev/<TOKEN>/mcp`.

## Configuration

| Name | Kind | Purpose |
|---|---|---|
| `MCP_AUTH_TOKEN` | secret (required) | Shared secret for every route |
| `WA_FULL_HISTORY` | var (optional) | `"true"` pairs as a "Desktop" client so WhatsApp sends full history. Set **before** pairing. Unverified: it was rejected (428) in testing. |

Local dev: copy the example and replace the placeholder with your own value (never commit `.dev.vars`):

```bash
cp .dev.vars.example .dev.vars   # MCP_AUTH_TOKEN=<output of openssl rand -hex 32>
npm run dev
```

Tests: `npm test` (Node 22). See [SECURITY.md](SECURITY.md) for the threat model and how to report vulnerabilities.

## Known limitations

- **Early project.** Pairing, reading, and the tool surface work on a real account; sending, media and long-running
  stability have had little real-world testing. Please report what you find.
- By default WhatsApp only pushes *recent* history after pairing; use `request_history` for older messages.
- Durable Objects have 128 MB of memory; a very large first sync could hit it.
- Contacts are learned from live events, and some contacts appear only as `@lid` IDs without a phone number or name.
- Edited/deleted messages and reactions are ignored. Voice notes must already be ogg/opus (no ffmpeg in Workers).
- Messages are stored in your Cloudflare account indefinitely; there is no retention policy yet.

## Acknowledgments

[Baileys](https://github.com/WhiskeySockets/Baileys) (MIT) does the heavy lifting.
Tool design follows [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp) (MIT).

## License

[MIT](LICENSE)
