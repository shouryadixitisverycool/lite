import { expect, it } from "vitest";
import { fingersLeft } from "./fingers";

/** Like a browser's TouchList: indexed, with a length and no array methods. */
const touchList = (...ids: number[]): ArrayLike<{ identifier: number }> => ({
  ...ids.map((identifier) => ({ identifier })),
  length: ids.length,
});

it("follows fingers through a browser's touch lists", () => {
  const one = fingersLeft(
    [],
    { touches: touchList(7), changedTouches: touchList(7) },
    true,
  );
  expect(one).toEqual([7]);
  const two = fingersLeft(
    one,
    { touches: touchList(7, 8), changedTouches: touchList(8) },
    true,
  );
  expect(two).toEqual([7, 8]);
  expect(
    fingersLeft(
      two,
      { touches: touchList(8), changedTouches: touchList(7) },
      false,
    ),
  ).toEqual([8]);
});

it("leaves out fingers on the rest of the screen", () => {
  const event = {
    touches: [{ identifier: 1 }, { identifier: 2 }],
    changedTouches: [{ identifier: 2 }],
  };
  expect(fingersLeft([], event, true)).toEqual([2]);
  expect(fingersLeft([], event, false)).toEqual([]);
});
