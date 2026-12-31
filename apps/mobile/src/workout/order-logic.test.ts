import { describe, expect, it } from "vitest";
import { keepOrder, orderAt, topsOf, unitsOf } from "./order-logic";

const heights = new Map([
  ["a", 60],
  ["b", 100],
  ["c", 60],
]);

it("stacks rows with a gap", () => {
  expect([...topsOf(["b", "a", "c"], heights, 8)]).toEqual([
    ["b", 0],
    ["a", 108],
    ["c", 176],
  ]);
});

describe("orderAt", () => {
  const at = (key: string, top: number) =>
    orderAt(["a", "b", "c"], key, top, heights, 8).join("");
  it("takes a neighbour's place once it's halfway over it", () => {
    // Without "a", "b" is from 0 to 100.
    expect(at("a", 50)).toBe("abc");
    expect(at("a", 51)).toBe("bac");
    // Without "c", "b" starts at 68.
    expect(at("c", 119)).toBe("abc");
    expect(at("c", 118)).toBe("acb");
  });
  it("stops at both ends", () => {
    expect(at("b", -500)).toBe("bac");
    expect(at("b", 5000)).toBe("acb");
  });
});

it("keeps your order when one goes or comes", () => {
  expect(keepOrder(["c", "a", "b"], ["a", "b", "c", "d"])).toEqual([
    "c",
    "a",
    "b",
    "d",
  ]);
  expect(keepOrder(["c", "a", "b"], ["a", "c"])).toEqual(["c", "a"]);
});

it("holds neighbours in a superset together", () => {
  const items = [null, 1, 1, null, 1, 2].map((superset, i) => ({
    key: String(i),
    superset,
  }));
  expect(unitsOf(items).map((u) => u.map((i) => i.key).join(""))).toEqual([
    "0",
    "12",
    "3",
    "4",
    "5",
  ]);
});
