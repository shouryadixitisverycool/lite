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
async function drag(
  key: string,
  dy: number,
  cancel = false,
  by: "grip" | "hold" = "grip",
) {
  for (const row of screen.getAllByTestId(/^row-/))
    await fireEvent(row, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 60 } },
    });
  const finger = createGestureController(`${by}-${key}`);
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

/** The list as it comes from a workout that another phone can change. */
const shared = (items: OrderItem[]) => (
  <OrderSheet
    visible
    items={items}
    marked="a"
    onOrder={onOrder}
    onBack={() => {}}
    onClose={() => {}}
  />
);

it("shows both halves of a bigger superset that another phone pulls apart", async () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((k) => item(k, 1));
  if (!a || !b || !c || !d) throw Error();
  await render(shared([a, b, c, d, item("x")]));
  await screen.rerender(shared([c, d, item("x"), a, b]));
  await moveTo("X", "up");
  expect(onOrder.mock.lastCall).toEqual([["x", "c", "d", "a", "b"]]);
});

it("saves a drop that fits what another phone did meanwhile", async () => {
  const [a, b, c, x] = [item("a"), item("b", 1), item("c", 1), item("x")];
  const dragOver = async (key: string, then: OrderItem[]) => {
    await render(shared([a, b, c, x]));
    for (const row of screen.getAllByTestId(/^row-/))
      await fireEvent(row, "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 60 } },
      });
    const finger = createGestureController(`hold-${key}`);
    await act(async () => {
      finger.begin({});
      finger.activate({ translationY: 0, absoluteY: 100 });
      finger.update({ translationY: 80, absoluteY: 180 });
    });
    await screen.rerender(shared(then));
    await act(async () => finger.end({}));
    const saved = onOrder.mock.lastCall;
    await screen.unmount();
    return saved;
  };
  // One came in.
  expect(await dragOver("a", [a, b, c, x, item("new")])).toEqual([
    ["b", "c", "a", "x", "new"],
  ]);
  // One went, so the superset is down to one.
  expect(await dragOver("a", [a, b, x])).toEqual([["b", "a", "x"]]);
});

it("lets go of one that another phone takes out", async () => {
  const [a, b, x] = [item("a"), item("b"), item("x")];
  await render(shared([a, b, x]));
  onOrder.mockClear();
  const finger = createGestureController("grip-a");
  await act(async () => {
    finger.begin({});
    finger.activate({ translationY: 0, absoluteY: 100 });
    finger.update({ translationY: 80, absoluteY: 180 });
  });
  // Its row is gone, so no gesture says that it's over.
  await screen.rerender(shared([b, x]));
  await screen.rerender(shared([b, x, item("new")]));
  expect(screen.getByLabelText("NEW, 3 sets, 3 of 3")).toBeTruthy();
  expect(onOrder).not.toHaveBeenCalled();
  await drag("b", 60);
  expect(onOrder.mock.calls).toEqual([[["x", "b", "new"]]]);
});

it("picks up only the one you hold in a superset, and all of it by its top", async () => {
  await render(<List start={[item("x"), item("a", 1), item("b", 1)]} />);
  onOrder.mockClear();
  await drag("b", -70, false, "hold");
  expect(onOrder.mock.lastCall).toEqual([["x", "b", "a"]]);
  await drag("superset-a", -70, false, "hold");
  expect(onOrder.mock.lastCall).toEqual([["b", "a", "x"]]);
});

it("goes back with Android's back", async () => {
  const [onBack, onClose] = [jest.fn(), jest.fn()];
  await render(
    <OrderSheet
      visible
      items={[item("a"), item("b")]}
      marked="a"
      onOrder={onOrder}
      onBack={onBack}
      onClose={onClose}
    />,
  );
  await screen.findByLabelText("A, 3 sets, 1 of 2");
  await fireEvent(screen.root as never, "requestClose");
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

it.each(["ios", "android"] as const)(
  "says where two quick moves end on %s",
  async (platform) => {
    const say = jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
    const os = jest.replaceProperty(Platform, "OS", platform);
    await render(<List start={[item("a"), item("b"), item("c")]} />);
    // Sheets take turns there.
    await screen.findByLabelText("A, 3 sets, 1 of 3");
    say.mockClear();
    await moveTo("A", "down");
    await moveTo("A", "down");
    expect(say.mock.calls).toEqual([["2 of 3"], ["3 of 3"]]);
    os.restore();
    say.mockRestore();
  },
);
