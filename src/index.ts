import type { Env } from "./session";
import { authorize } from "./auth";
export { WhatsAppSession } from "./session";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (!env.MCP_AUTH_TOKEN) return new Response("MCP_AUTH_TOKEN not configured", { status: 500 });
    const path = await authorize(req, env.MCP_AUTH_TOKEN);
    if (!path) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
    const fwd = new URL(req.url); fwd.pathname = path;
    return env.WA.getByName("main").fetch(new Request(fwd, req));
  },

  // Safety net: if the DO was evicted/redeployed, wake it and reconnect.
  async scheduled(_e: ScheduledController, env: Env) {
    await env.WA.getByName("main").fetch("https://do/ensure");
  },
} satisfies ExportedHandler<Env>;
