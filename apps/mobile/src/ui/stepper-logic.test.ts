import { describe, expect, it } from "vitest";
import { padPress } from "./stepper-logic";

describe("padPress", () => {
  // Types keys one by one into a pad opened on `initial`.
  const type = (initial: string, keys: string[]) =>
    keys.reduce((pad, key) => padPress(pad, key), {
      draft: initial,
      fresh: true,
    }).draft;

  it("replaces the old value on the first key", () => {
    expect(type("22.5", ["6", "0"])).toBe("60");
    expect(type("22.5", [".", "5"])).toBe(".5");
  });

  it("edits the old value when the first key is delete", () => {
    expect(type("22.5", ["⌫"])).toBe("22.");
    expect(type("22.5", ["⌫", "⌫", "4"])).toBe("224");
  });

  it("takes one decimal point and at most 7 characters", () => {
    expect(type("", ["1", ".", "5", "."])).toBe("1.5");
    expect(type("", ["1", "2", "3", "4", "5", "6", "7", "8"])).toBe("1234567");
  });
});
