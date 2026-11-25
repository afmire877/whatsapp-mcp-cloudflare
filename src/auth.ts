const enc = new TextEncoder();

async function safeEqual(a: string, b: string) {
  const [ha, hb] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  let d = 0;
  for (let i = 0; i < ha.length; i++) d |= ha[i] ^ hb[i];
  return d === 0;
}

export const ROUTES = new Set(["/mcp", "/qr", "/status", "/pair"]);

/** Returns the route to forward to if the request carries the token (Bearer header or `/<token>/route`), else null. */
export async function authorize(req: Request, token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer && ROUTES.has(path)) return (await safeEqual(bearer, token)) ? path : null;
  const m = path.match(/^\/([^/]+)(\/.+)$/);
  if (m && ROUTES.has(m[2]) && (await safeEqual(m[1], token))) return m[2];
  return null;
}
