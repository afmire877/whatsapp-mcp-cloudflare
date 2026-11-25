import { describe, expect, it } from "vitest";
import { readCapped } from "../src/util";

const streamOf = (chunks: number[], onPull?: () => void) => {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) { onPull?.(); i < chunks.length ? c.enqueue(new Uint8Array(chunks[i++]).fill(1)) : c.close(); },
  });
};

describe("readCapped", () => {
  it("returns the whole body when under the cap", async () => {
    const out = await readCapped(new Response(streamOf([3, 4])), 10);
    expect(out?.byteLength).toBe(7);
  });
  it("rejects on content-length alone, without reading the body", async () => {
    let pulls = 0;
    const res = new Response(streamOf([1], () => pulls++), { headers: { "content-length": "999" } });
    expect(await readCapped(res, 10)).toBeNull();
    expect(pulls).toBe(0);
  });
  it("stops downloading once a body with no content-length passes the cap", async () => {
    let pulls = 0;
    const res = new Response(streamOf(Array(1000).fill(5), () => pulls++));
    expect(await readCapped(res, 12)).toBeNull();
    expect(pulls).toBeLessThan(10); // it did not keep reading the remaining ~1000 chunks
  });
  it("accepts a body of exactly the cap", async () => {
    expect((await readCapped(new Response(streamOf([5, 5])), 10))?.byteLength).toBe(10);
  });
});
