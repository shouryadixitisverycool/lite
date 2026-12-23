import { describe, expect, it } from "vitest";
import {
  countOf,
  DEFAULT_LOOK,
  decodeLook,
  encodeLook,
  type Field,
  STARTERS,
  surprise,
} from "./look";

describe("a saved look", () => {
  it("comes back the same", () => {
    let look = DEFAULT_LOOK;
    for (let i = 0; i < 500; i++) {
      look = surprise(look);
      expect(decodeLook(encodeLook(look))).toEqual(look);
      for (const [k, v] of Object.entries(look)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(countOf(k as Field));
      }
    }
  });
  it("is short, and plain enough for the server to check", () => {
    for (const s of STARTERS) expect(encodeLook(s)).toMatch(/^[0-9a-z]{1,64}$/);
    expect(encodeLook(DEFAULT_LOOK)).toHaveLength(22);
  });
  it("reads a shorter one from an older app, and a longer one from a newer app", () => {
    const code = encodeLook(STARTERS[1] as typeof DEFAULT_LOOK);
    expect(decodeLook(code.slice(0, 8))).toMatchObject({
      skin: 7,
      eyes: 1,
      mouth: 0,
      eyesUp: 3,
    });
    expect(decodeLook(`${code}zz9`)).toEqual(STARTERS[1]);
  });
  it("turns a part it doesn't know into the usual one", () => {
    const code = encodeLook(STARTERS[1] as typeof DEFAULT_LOOK);
    expect(decodeLook(`${code.slice(0, 4)}z${code.slice(5)}`)).toEqual({
      ...STARTERS[1],
      hair: 0,
    });
  });
  it("is nobody's when it's missing or from a format it can't read", () => {
    for (const c of [null, undefined, "", "2000"])
      expect(decodeLook(c)).toBeNull();
  });

  it("matches the example in docs/plans/face-picker.md", () => {
    expect(encodeLook(DEFAULT_LOOK)).toBe("1030010100000033333333");
  });
});
