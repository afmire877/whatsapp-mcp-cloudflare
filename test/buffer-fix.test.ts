import { describe, expect, it } from "vitest";
import { withDefaultLength } from "../src/buffer-fix";

describe("utf8Write length default", () => {
  const calls: unknown[][] = [];
  const write = withDefaultLength(function (v, o, l) { calls.push([v, o, l]); return 0; });

  it("fills in the space left after the offset", () => {
    write.call(new Uint8Array(50), "x", 6);
    expect(calls.at(-1)).toEqual(["x", 6, 44]);
  });
  it("keeps an explicit length", () => {
    write.call(new Uint8Array(50), "x", 6, 10);
    expect(calls.at(-1)).toEqual(["x", 6, 10]);
  });
});
