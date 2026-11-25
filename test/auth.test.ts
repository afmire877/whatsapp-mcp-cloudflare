import { describe, expect, it } from "vitest";
import { authorize } from "../src/auth";

const TOKEN = "s3cret-token";
const req = (path: string, headers: Record<string, string> = {}) => new Request(`https://x.dev${path}`, { headers });

describe("authorize", () => {
  it("rejects requests with no token", async () => {
    expect(await authorize(req("/mcp"), TOKEN)).toBeNull();
    expect(await authorize(req("/qr"), TOKEN)).toBeNull();
  });
  it("rejects a wrong bearer token and a wrong path token", async () => {
    expect(await authorize(req("/mcp", { authorization: "Bearer nope" }), TOKEN)).toBeNull();
    expect(await authorize(req("/nope/mcp"), TOKEN)).toBeNull();
  });
  it("accepts the bearer token on known routes", async () => {
    expect(await authorize(req("/mcp", { authorization: `Bearer ${TOKEN}` }), TOKEN)).toBe("/mcp");
    expect(await authorize(req("/status/", { authorization: `bearer ${TOKEN}` }), TOKEN)).toBe("/status");
  });
  it("accepts /<token>/route and strips the token", async () => {
    expect(await authorize(req(`/${TOKEN}/mcp`), TOKEN)).toBe("/mcp");
    expect(await authorize(req(`/${TOKEN}/qr`), TOKEN)).toBe("/qr");
  });
  it("never exposes internal or unknown routes, even with a valid token", async () => {
    expect(await authorize(req("/ensure", { authorization: `Bearer ${TOKEN}` }), TOKEN)).toBeNull();
    expect(await authorize(req(`/${TOKEN}/ensure`), TOKEN)).toBeNull();
    expect(await authorize(req(`/${TOKEN}/anything/else`), TOKEN)).toBeNull();
  });
  it("fails closed when no token is configured", async () => {
    expect(await authorize(req("/mcp", { authorization: "Bearer " }), undefined)).toBeNull();
    expect(await authorize(req("//mcp"), "")).toBeNull();
  });
});
