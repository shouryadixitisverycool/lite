import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const readAssetMock = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
vi.mock("./body-binary-source", () => ({
  readBodyBinaryAsset: () => readAssetMock(),
}));

import {
  getBodyBinary,
  isBodyBinaryLoaded,
  loadBodyBinary,
  parseBodyBinary,
  seedBodyBinary,
  unpackVertices,
} from "./body-binary";

const REAL_BIN = new Uint8Array(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "assets", "stage", "body.bin"),
  ),
);

describe("body-binary", () => {
  afterEach(() => {
    seedBodyBinary(null);
    readAssetMock.mockReset();
  });

  it("rejects malformed binary headers and section lengths", () => {
    expect(() => parseBodyBinary(new Uint8Array(10))).toThrow(/too small/i);

    const badMagic = REAL_BIN.slice(0, 28);
    badMagic[0] = 0;
    expect(() => parseBodyBinary(badMagic)).toThrow(/magic/i);

    const badVersion = REAL_BIN.slice();
    badVersion[4] = 2;
    expect(() => parseBodyBinary(badVersion)).toThrow(/version/i);

    expect(() => parseBodyBinary(REAL_BIN.subarray(0, -1))).toThrow(
      /length mismatch/i,
    );

    // Header length matches buffer size, but vertices section does not match VERTEX_COUNT * 24.
    const staleVerts = new Uint8Array(28 + 24);
    const view = new DataView(staleVerts.buffer);
    view.setUint32(0, 0x314d424c, true);
    view.setUint32(4, 1, true);
    view.setUint32(8, 24, true);
    expect(() => parseBodyBinary(staleVerts)).toThrow(
      /vertices size mismatch/i,
    );
  });

  it("validates unpackVertices arguments", () => {
    expect(() => unpackVertices(new Uint8Array(10), 0, 1)).toThrow(/Invalid/);
    expect(() => unpackVertices(new Uint8Array(10), 4, 3)).toThrow(/Invalid/);
    expect(() => unpackVertices(new Uint8Array(10), 4, 1)).toThrow(/Invalid/);
  });

  it("deduplicates concurrent loads, caches the parsed sections, and retries after failure", async () => {
    expect(isBodyBinaryLoaded()).toBe(false);
    expect(() => getBodyBinary()).toThrow(/not been loaded/i);

    readAssetMock.mockRejectedValueOnce(new Error("offline"));
    await expect(loadBodyBinary()).rejects.toThrow("offline");
    expect(isBodyBinaryLoaded()).toBe(false);

    let resolve!: (bytes: Uint8Array) => void;
    readAssetMock.mockImplementationOnce(
      () =>
        new Promise<Uint8Array>((r) => {
          resolve = r;
        }),
    );
    const first = loadBodyBinary();
    const second = loadBodyBinary();
    expect(readAssetMock).toHaveBeenCalledTimes(2);
    resolve(REAL_BIN);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(isBodyBinaryLoaded()).toBe(true);
    expect(getBodyBinary()).toBe(a);
    expect(await loadBodyBinary()).toBe(a);
    expect(readAssetMock).toHaveBeenCalledTimes(2);
  });
});
