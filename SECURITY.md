# Security

This server can read and send messages from a personal WhatsApp account, so treat reports seriously.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** (Security tab → "Report a vulnerability"). Do not open a public issue for security problems. Expect an acknowledgement within a few days.

## Threat model (what to know before deploying)

- **`MCP_AUTH_TOKEN` is full access.** Anyone holding it can read all stored messages and send as you. Generate it with `openssl rand -hex 32` and keep it secret.
- **Prefer the `Authorization: Bearer` header.** The `/<token>/mcp` URL form exists for clients that can't send headers; the token then appears in URLs. Invocation logs are disabled in `wrangler.jsonc` for this reason — don't re-enable them.
- **Prompt injection.** Message content is untrusted text read by your AI client. A hostile message could try to make the model call `send_message`/`send_file` or leak data. Use a client that asks you to approve tool calls, and don't connect this to unattended agents.
- **Data at rest.** Messages and WhatsApp session keys live in your Durable Object's SQLite storage in your Cloudflare account. Deleting the Worker or Durable Object deletes them.
- **Unofficial client.** This uses the unofficial WhatsApp Web protocol via Baileys. WhatsApp may restrict or ban accounts that use unofficial clients.
