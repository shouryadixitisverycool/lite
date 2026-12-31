import { expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { createGestureController } from "react-native-gesture-handler/jest-utils";
import { movesOf, moveTo } from "./order.testing";
import { type OrderItem, OrderSheet } from "./order-sheet";

const item = (key: string, superset: number | null = null): OrderItem => ({
  key,
  name: key.toUpperCase(),
  about: "3 sets",
  superset,
});
const onOrder = jest.fn((_: string[]) => {});

function List({ start }: { start: OrderItem[] }) {
  const [items, setItems] = useState(start);
  return (
    <OrderSheet
      visible
      items={items}
      marked="a"
      onOrder={(keys) => {
        onOrder(keys);
        setItems(keys.flatMap((k) => items.find((i) => i.key === k) ?? []));
      }}
      onBack={() => {}}
      onClose={() => {}}
    />
  );
}

/** Drags a row by its handle. Every row is 60 high, with 8 between them. */
async function drag(key: string, dy: number, cancel = false) {
  for (const row of screen.getAllByTestId(/^row-/))
    await fireEvent(row, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 60 } },
    });
  const finger = createGestureController(`grip-${key}`);
  await act(async () => {
    finger.begin({});
    finger.activate({ translationY: 0, absoluteY: 100 });
    finger.update({ translationY: dy, absoluteY: 100 + dy });
    if (cancel) finger.cancel({});
    else finger.end({});
  });
}

it("drags one past two others, and says nothing for one that ends where it was", async () => {
  await render(<List start={[item("a"), item("b"), item("c")]} />);
  await drag("a", 110);
  expect(onOrder.mock.calls).toEqual([[["b", "c", "a"]]]);
  onOrder.mockClear();
  await drag("a", 20);
  // A call that comes in takes the finger away, and it goes back.
  await drag("a", -130, true);
  expect(onOrder).not.toHaveBeenCalled();
  await drag("a", -130);
  expect(onOrder.mock.calls).toEqual([[["a", "b", "c"]]]);
});

it("moves a superset as one, and the ones in it among themselves", async () => {
  await render(<List start={[item("a"), item("b", 1), item("c", 1)]} />);
  onOrder.mockClear();
  await drag("superset-b", -70);
  expect(onOrder.mock.lastCall).toEqual([["b", "c", "a"]]);
  await moveTo("C", "up");
  expect(onOrder.mock.lastCall).toEqual([["c", "b", "a"]]);
  // It has no way out of its superset.
  expect(movesOf("C")).toEqual(["Move down"]);
});

it("loses none when another phone pulls a superset apart", async () => {
  const [a, b, c] = [item("a"), item("b", 1), item("c", 1)];
  const list = (items: OrderItem[]) => (
    <OrderSheet
      visible
      items={items}
      marked="a"
      onOrder={onOrder}
      onBack={() => {}}
      onClose={() => {}}
    />
  );
  await render(list([a, b, c]));
  await screen.rerender(list([b, a, c]));
  await moveTo("A", "up");
  expect(onOrder.mock.lastCall).toEqual([["a", "b", "c"]]);
});

it("says where two quick moves end on iOS", async () => {
  const say = jest
    .spyOn(AccessibilityInfo, "announceForAccessibility")
    .mockImplementation(() => {});
  const os = jest.replaceProperty(Platform, "OS", "ios");
  await render(<List start={[item("a"), item("b"), item("c")]} />);
  // Sheets take turns there.
  await screen.findByLabelText("A, 3 sets");
  await moveTo("A", "down");
  await moveTo("A", "down");
  expect(say.mock.calls).toEqual([["2 of 3"], ["3 of 3"]]);
  os.restore();
});
