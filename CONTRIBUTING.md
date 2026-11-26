# Contributing

Issues and PRs are welcome.

```bash
nvm use            # Node 22 (tests use node:sqlite)
npm install
npm run typecheck
npm test
echo "MCP_AUTH_TOKEN=dev" > .dev.vars && npm run dev   # local Worker
```

Guidelines
- Keep it small. Prefer deleting code to adding options.
- Risky logic (auth, SQL, reconnect behaviour, anything touching message data) needs a test. See `test/` — pure logic lives in `src/auth.ts`, `src/queries.ts`, `src/reconnect.ts`, `src/util.ts` so it can be tested without a Workers runtime.
- Never commit real tokens, phone numbers, chat names or message content (including in test fixtures and issue text).
- Pairing/connection changes can only be fully verified against a real WhatsApp account; say what you tested in the PR.
