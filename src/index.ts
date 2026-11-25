import type { Env } from "./session";
export { WhatsAppSession } from "./session";

const enc = new TextEncoder();
async function safeEqual(a: string, b: string) {
  const [ha, hb] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  let d = 0;
  for (let i = 0; i < ha.length; i++) d |= ha[i] ^ hb[i];
  return d === 0;
}

const ROUTES = new Set(["/mcp", "/qr", "/status", "/pair"]);

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (!env.MCP_AUTH_TOKEN) return new Response("MCP_AUTH_TOKEN not configured", { status: 500 });
    const url = new URL(req.url);
    let path = url.pathname.replace(/\/+$/, "") || "/";
    let ok = false;

    const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (bearer && ROUTES.has(path)) ok = await safeEqual(bearer, env.MCP_AUTH_TOKEN);
    else {
      // Secret-in-path form for clients that can't send headers (e.g. claude.ai connectors): /<token>/mcp
      const m = path.match(/^\/([^/]+)(\/.+)$/);
      if (m && ROUTES.has(m[2]) && (await safeEqual(m[1], env.MCP_AUTH_TOKEN))) { ok = true; path = m[2]; }
    }
    if (!ok) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

    const stub = env.WA.getByName("main");
    const fwd = new URL(req.url); fwd.pathname = path;
    return stub.fetch(new Request(fwd, req));
  },

  // Safety net: if the DO was evicted/redeployed, wake it and reconnect.
  async scheduled(_e: ScheduledController, env: Env) {
    await env.WA.getByName("main").fetch("https://do/ensure");
  },
} satisfies ExportedHandler<Env>;
