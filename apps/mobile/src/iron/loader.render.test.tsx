import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { forgetBars, loadGym, setSize } from "./gym";
import { type LoaderProps, useLoader } from "./loader";
import { toScreen } from "./math";
import { trayFit } from "./scene";
import { EYE, stage } from "./stage";

const mockKvStore = new Map<string, string>();
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockKvStore.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockKvStore.set(key, value);
    },
    removeItem: async (key: string) => {
      mockKvStore.delete(key);
    },
  },
}));

const BOX = { width: 360, height: 300 };

function Shelf(p: Partial<LoaderProps>) {
  const origin = useRef({ x: 0, y: 0 });
  const { nodes, controls } = useLoader({
    exerciseId: "curl",
    id: "set",
    equipment: "dumbbell",
    kind: "weightReps",
    unit: "kg",
    grams: 20_000,
    lastGrams: null,
    ownGrams: [],
    racked: false,
    box: BOX,
    origin,
    onLive: () => {},
    onWeight: async () => true,
    ...p,
  });
  useEffect(() => stage.set(nodes), [nodes]);
  return controls;
}

/** A finger that comes down at 200 and slides sideways along the shelf. */
function finger() {
  let at = 0;
  let last = 200;
  return (x: number) => {
    at += 16;
    const from = last;
    last = x;
    return {
      nativeEvent: { pageX: x, pageY: 60, touches: [{}] },
      touchHistory: {
        touchBank: [
          {
            touchActive: true,
            startPageX: 200,
            startPageY: 60,
            startTimeStamp: 0,
            previousPageX: from,
            previousPageY: 60,
            previousTimeStamp: at - 16,
            currentPageX: x,
            currentPageY: 60,
            currentTimeStamp: at,
          },
        ],
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: at,
      },
    };
  };
}

describe("loading a weight", () => {
  it("keeps the weight under a finger when a sync adds one to the shelf", async () => {
    const onLive = jest.fn();
    const view = await render(<Shelf ownGrams={[]} onLive={onLive} />);
    const touch = finger();
    const area = () => screen.getByLabelText("Weight").props;
    await act(async () => {
      area().onStartShouldSetResponder(touch(200));
      area().onResponderGrant(touch(200));
      for (const x of [230, 280, 330]) area().onResponderMove(touch(x));
    });
    const picked = onLive.mock.lastCall?.[0] as number;
    expect(picked).toBeLessThan(20_000);
    await view.rerender(<Shelf ownGrams={[1_300]} onLive={onLive} />);
    await act(async () => area().onResponderRelease(touch(330)));
    expect(onLive.mock.lastCall).toEqual([picked]);
    expect(area().accessibilityValue.text).toBe(`${picked / 1000} kg`);
  });

  it("saves the weight under a finger once when you leave the app mid-slide", async () => {
    const listen = jest.mocked(AppState.addEventListener);
    listen.mockClear();
    const onLive = jest.fn();
    const onWeight = jest.fn(async () => true);
    await render(<Shelf onLive={onLive} onWeight={onWeight} />);
    const touch = finger();
    const area = () => screen.getByLabelText("Weight").props;
    await act(async () => {
      area().onStartShouldSetResponder(touch(200));
      area().onResponderGrant(touch(200));
      for (const x of [230, 280, 330]) area().onResponderMove(touch(x));
    });
    const picked = onLive.mock.lastCall?.[0] as number;
    expect(picked).toBeLessThan(20_000);
    await act(async () => {
      for (const [, changed] of listen.mock.calls) changed("background");
    });
    expect(onWeight.mock.calls).toEqual([[picked]]);
    await act(async () => area().onResponderTerminate(touch(330)));
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(onWeight).toHaveBeenCalledTimes(1);
    expect(area().accessibilityValue.text).toBe(`${picked / 1000} kg`);
  });

  it("turns the bar with a drag beside the plates, and pulls a plate off with one on it", async () => {
    const set = jest.spyOn(stage, "set");
    const onLive = jest.fn();
    await render(<Bar grams={60_000} onLive={onLive} />);
    stage.turn.forget();
    let at = 0;
    const drag = async (x0: number, y0: number, dx: number, dy: number) => {
      const on = screen.getByLabelText("Weight").props;
      let last = { x: x0, y: y0 };
      const touch = (x: number, y: number) => {
        at += 16;
        const before = last;
        last = { x, y };
        return {
          nativeEvent: { pageX: x, pageY: y, touches: [{}] },
          touchHistory: {
            touchBank: [
              {
                touchActive: true,
                startPageX: x0,
                startPageY: y0,
                startTimeStamp: 0,
                previousPageX: before.x,
                previousPageY: before.y,
                previousTimeStamp: at - 16,
                currentPageX: x,
                currentPageY: y,
                currentTimeStamp: at,
              },
            ],
            numberActiveTouches: 1,
            indexOfSingleActiveTouch: 0,
            mostRecentTimeStamp: at,
          },
        };
      };
      await act(async () => {
        on.onStartShouldSetResponder(touch(x0, y0));
        on.onResponderGrant(touch(x0, y0));
        for (const k of [0.25, 0.5, 0.75, 1])
          on.onResponderMove(touch(x0 + dx * k, y0 + dy * k));
        on.onResponderRelease(touch(x0 + dx, y0 + dy));
      });
    };
    await drag(180, 12, 90, 20);
    expect(stage.turn.yaw).toBeGreaterThan(0.5);
    expect(stage.turn.tilt).toBeGreaterThan(0.05);
    expect(onLive).not.toHaveBeenCalled();
    const { yaw, tilt } = stage.turn;
    // Where a plate shows once it's on the bar. No frame is drawn here, so it's still on its way.
    const plate = set.mock.lastCall?.[0].find(
      (n) => n.model.kind === "plate" && n.turntable,
    );
    if (!plate) throw new Error("no plate");
    const p = toScreen(
      stage.view().turned(plate.pos),
      BOX.width,
      BOX.height,
      EYE,
    );
    await drag(p.x, p.y, 0, 100);
    expect(stage.turn.yaw).toBe(yaw);
    expect(stage.turn.tilt).toBe(tilt);
    expect(onLive).toHaveBeenCalledTimes(1);
    stage.turn.forget();
  });

  /** Taps the 3D here, the way a finger does. */
  const tap = async (x: number, y: number) => {
    const on = screen.getByLabelText("Weight").props;
    const at = {
      nativeEvent: { pageX: x, pageY: y, touches: [{}] },
      touchHistory: {
        touchBank: [
          {
            touchActive: true,
            startPageX: x,
            startPageY: y,
            startTimeStamp: 0,
            previousPageX: x,
            previousPageY: y,
            previousTimeStamp: 0,
            currentPageX: x,
            currentPageY: y,
            currentTimeStamp: 16,
          },
        ],
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: 16,
      },
    };
    await act(async () => {
      on.onTouchStart(at);
      on.onStartShouldSetResponder(at);
      on.onResponderGrant(at);
      on.onResponderRelease(at);
    });
  };

  it("takes a turned stack back with a double tap on it, at the weight it had", async () => {
    const onLive = jest.fn();
    const set = jest.spyOn(stage, "set");
    await render(<Bar equipment="cable" grams={40_000} onLive={onLive} />);
    await act(async () => stage.turn.forget());
    const text = () =>
      screen.getByLabelText("Weight").props.accessibilityValue.text;
    expect(text()).toBe("40 kg");
    await act(async () => stage.turning.by(Math.PI / 4, 0));
    expect(text()).toBe("40 kg, turned 45° right");
    const slab = set.mock.lastCall?.[0].find((n) => n.model.kind === "slab");
    if (!slab) throw new Error("no slab");
    const { x, y } = toScreen(
      stage.view().turned(slab.pos),
      BOX.width,
      BOX.height,
      EYE,
    );
    await tap(x, y);
    expect(onLive).toHaveBeenCalledTimes(1);
    expect(text()).not.toMatch(/^40 kg/);
    await tap(x, y);
    expect(text()).toBe("40 kg");
    expect(stage.turn.touched).toBe(false);
  });

  it("takes a turned bar back with a double tap on its plates, and leaves them on", async () => {
    const set = jest.spyOn(stage, "set");
    await render(<Bar grams={100_000} />);
    const text = () =>
      screen.getByLabelText("Weight").props.accessibilityValue.text;
    await act(async () => {
      stage.turn.forget();
      stage.turning.by(0.95, 0);
    });
    const plate = set.mock.lastCall?.[0].find(
      (n) => n.model.kind === "plate" && n.turntable,
    );
    if (!plate) throw new Error("no plate");
    const { x, y } = toScreen(
      stage.view().turned(plate.pos),
      BOX.width,
      BOX.height,
      EYE,
    );
    await tap(x, y);
    expect(text()).not.toMatch(/^100 kg/);
    await tap(x, y);
    expect(text()).toBe("100 kg");
    expect(stage.turn.touched).toBe(false);
  });

  it("stops a glide as soon as a finger lands", async () => {
    await render(<Bar grams={60_000} />);
    await act(async () => {
      stage.turning.by(0.5, 0);
      stage.turning.let(5, 0);
      screen.getByLabelText("Weight").props.onTouchStart();
    });
    const { yaw } = stage.turn;
    stage.turn.step(0.1, false);
    expect(stage.turn.yaw).toBe(yaw);
    stage.turn.forget();
  });

  it("gives a weight a place on the shelf while you type it, and keeps only the last one", async () => {
    const set = jest.spyOn(stage, "set");
    const has = (kg: number) =>
      set.mock.lastCall?.[0].some((n) => n.id === `pick-dumbbell-${kg}`);
    const text = () =>
      screen.getByLabelText("Weight").props.accessibilityValue.text;
    const view = await render(<Shelf />);
    await view.rerender(<Shelf grams={1_300} typing />);
    expect(text()).toBe("1.3 kg");
    expect(has(1.3)).toBe(true);
    await view.rerender(<Shelf grams={13_300} typing />);
    expect(text()).toBe("13.3 kg");
    expect([has(1.3), has(13.3)]).toEqual([false, true]);
    await view.rerender(<Shelf grams={13_300} />);
    await view.rerender(<Shelf grams={14_000} />);
    expect([has(1.3), has(13.3)]).toEqual([false, true]);
    set.mockRestore();
  });
});

function Bar(p: Partial<LoaderProps>) {
  const origin = useRef({ x: 0, y: 0 });
  const { nodes, controls } = useLoader({
    exerciseId: "curl",
    id: "set",
    equipment: "barbell",
    kind: "weightReps",
    unit: "kg",
    grams: 20_000,
    lastGrams: null,
    ownGrams: [],
    racked: false,
    box: BOX,
    origin,
    onLive: () => {},
    onWeight: async () => true,
    ...p,
  });
  useEffect(() => stage.set(nodes), [nodes]);
  return controls;
}
describe("loading a bar", () => {
  const button = (name: string) => screen.getByRole("button", { name });
  const press = (name: string) => fireEvent.press(button(name));
  const plates = () =>
    screen
      .getAllByRole("button", { name: /^Add .* each side$/ })
      .map((b) => b.props.accessibilityLabel.split(" ")[1]);

  afterEach(async () => {
    mockKvStore.clear();
    await forgetBars();
    await act(async () => loadGym());
  });

  it("prints fractional sizes on their existing tray buttons in either unit", async () => {
    const onLive = jest.fn();
    const view = await render(<Bar grams={20_000} onLive={onLive} />);
    expect(screen.getByText("1.25")).toBeTruthy();
    await press("Add 1.25 kg each side");
    expect(onLive.mock.lastCall).toEqual([22_500]);
    await view.rerender(<Bar unit="lb" grams={20_412} id="pounds" />);
    expect(screen.getByText("2.5")).toBeTruthy();
    expect(screen.queryByText("1.25")).toBeNull();
  });

  it("brings back the bar you picked, also after a restart", async () => {
    const onLive = jest.fn();
    const first = await render(<Bar onLive={onLive} />);
    await press("20 kg bar");
    await press("15 kg bar");
    await press("Add 5 kg each side");
    expect(onLive.mock.lastCall).toEqual([20_000]);
    await first.unmount();
    // What's on the phone, read as at launch.
    await loadGym();
    const again = await render(<Bar />);
    expect(button("10 kg bar")).toBeTruthy();
    // Another exercise with the same weight has its own bar.
    await again.rerender(<Bar exerciseId="squat" id="other" />);
    expect(button("20 kg bar")).toBeTruthy();
    await again.rerender(<Bar />);
    expect(button("10 kg bar")).toBeTruthy();
    // Pounds have their own.
    await again.rerender(<Bar unit="lb" grams={20_412} />);
    expect(button("45 lb bar")).toBeTruthy();
  });

  it("remembers a light bar you loaded without swapping to it", async () => {
    const first = await render(<Bar grams={10_000} />);
    await press("Add 5 kg each side");
    await first.unmount();
    const again = await render(<Bar grams={20_000} />);
    expect(button("10 kg bar")).toBeTruthy();
    // Heavier sets are still on the usual bar.
    await again.rerender(<Bar grams={60_000} id="next" />);
    expect(button("20 kg bar")).toBeTruthy();
  });

  it("keeps the bar you picked after a warm-up it was too heavy for", async () => {
    const view = await render(<Bar grams={60_000} />);
    for (const bar of [20, 15, 10]) await press(`${bar} kg bar`);
    await view.rerender(<Bar grams={15_000} id="warm-up" />);
    await press("Add 5 kg each side");
    expect(button("15 kg bar")).toBeTruthy();
    await view.rerender(<Bar grams={60_000} id="next" />);
    expect(button("20 kg bar")).toBeTruthy();
    // The warm-up is as you left it.
    await view.rerender(<Bar grams={25_000} id="warm-up" />);
    expect(button("15 kg bar")).toBeTruthy();
  });

  it("keeps a plate that isn't saved yet when your plates change", async () => {
    await render(<Bar grams={10_000} />);
    await press("Add 5 kg each side");
    await act(async () => {
      setSize("kg", "plates", 25, false);
    });
    expect(screen.getByLabelText("Weight").props.accessibilityValue.text).toBe(
      "20 kg",
    );
    // On the bar it's on.
    expect(button("10 kg bar")).toBeTruthy();
  });

  it("goes on saving a plate when your plates change meanwhile", async () => {
    let save = (_: boolean) => {};
    const onWeight = jest.fn(
      () =>
        new Promise<boolean>((resolve) => {
          save = resolve;
        }),
    );
    const view = await render(<Bar onWeight={onWeight} />);
    const weight = () =>
      screen.getByLabelText("Weight").props.accessibilityValue.text;
    await press("Add 5 kg each side");
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(onWeight.mock.calls).toEqual([[30_000]]);
    await act(async () => {
      setSize("kg", "plates", 25, false);
    });
    expect(weight()).toBe("30 kg");
    await view.rerender(<Bar onWeight={onWeight} grams={30_000} />);
    await act(async () => save(true));
    expect(weight()).toBe("30 kg");
    // A change from elsewhere still shows.
    await view.rerender(<Bar onWeight={onWeight} grams={40_000} />);
    expect(weight()).toBe("40 kg");
    expect(onWeight).toHaveBeenCalledTimes(1);
  });

  it("saves a plate once, as soon as you leave the app", async () => {
    const listen = jest.mocked(AppState.addEventListener);
    listen.mockClear();
    const onWeight = jest.fn(async () => true);
    await render(<Bar onWeight={onWeight} />);
    const leave = () =>
      act(async () => {
        for (const [, changed] of listen.mock.calls) changed("background");
      });
    await leave();
    expect(onWeight).not.toHaveBeenCalled();
    await press("Add 5 kg each side");
    await leave();
    expect(onWeight.mock.calls).toEqual([[30_000]]);
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(onWeight).toHaveBeenCalledTimes(1);
  });

  it("remembers a bar for the weight you saved, not for the ones on the way", async () => {
    const view = await render(<Bar grams={10_000} />);
    await press("Add 10 kg each side");
    await press("Add 5 kg each side");
    await view.rerender(<Bar grams={30_000} id="next" />);
    expect(button("20 kg bar")).toBeTruthy();
    await view.rerender(<Bar grams={40_000} id="set" />);
    expect(button("10 kg bar")).toBeTruthy();
  });

  it("goes back to the bar you picked when you turn off a lighter one", async () => {
    const view = await render(<Bar />);
    await press("20 kg bar");
    await view.rerender(<Bar grams={10_000} id="warm-up" />);
    await press("Add 5 kg each side");
    await view.rerender(<Bar id="next" />);
    expect(button("10 kg bar")).toBeTruthy();
    await act(async () => {
      setSize("kg", "barbell", 10, false);
    });
    expect(button("15 kg bar")).toBeTruthy();
  });

  it("names your only bar, with nothing to swap", async () => {
    await act(async () => {
      for (const size of [20, 15]) setSize("kg", "barbell", size, false);
    });
    await render(<Bar />);
    expect(screen.getByLabelText("10 kg bar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "10 kg bar" })).toBeNull();
  });

  it("follows your bars and plates without touching the weight", async () => {
    const onLive = jest.fn();
    const onWeight = jest.fn(async () => true);
    await render(<Bar grams={63_000} onLive={onLive} onWeight={onWeight} />);
    expect(plates()).toEqual(["25", "20", "15", "10", "5", "2.5", "1.25"]);
    await act(async () => {
      for (const size of [25, 15, 5, 2.5, 1.25])
        setSize("kg", "plates", size, false);
      setSize("kg", "barbell", 12, true);
      setSize("kg", "barbell", 20, false);
      setSize("lb", "plates", 100, true);
    });
    expect(plates()).toEqual(["20", "10"]);
    expect(screen.getByLabelText("Weight").props.accessibilityValue.text).toBe(
      "63 kg",
    );
    expect(onLive).not.toHaveBeenCalled();
    expect(onWeight).not.toHaveBeenCalled();
  });

  it("slides a full tray sideways, and picks up the plate under the finger", async () => {
    const onLive = jest.fn();
    await act(async () => {
      for (const size of [50, 2, 1, 0.5]) setSize("kg", "plates", size, true);
    });
    await render(<Bar onLive={onLive} />);
    let list = button("Add 50 kg each side").parent;
    while (list && list.type !== "RCTScrollView") list = list.parent;
    if (!list) throw new Error("the tray doesn't slide");
    let tray = list.parent;
    while (tray && !tray.props.onMoveShouldSetResponder) tray = tray.parent;
    const drag = tray?.props as Record<string, (e: unknown) => unknown>;
    let at = 0;
    const from = { x: 300, y: 270 };
    let last = from;
    const touch = (x: number, y: number) => {
      at += 16;
      const before = last;
      last = { x, y };
      return {
        nativeEvent: { pageX: x, pageY: y, touches: [{}] },
        touchHistory: {
          touchBank: [
            {
              touchActive: true,
              startPageX: from.x,
              startPageY: from.y,
              startTimeStamp: 0,
              previousPageX: before.x,
              previousPageY: before.y,
              previousTimeStamp: at - 16,
              currentPageX: x,
              currentPageY: y,
              currentTimeStamp: at,
            },
          ],
          numberActiveTouches: 1,
          indexOfSingleActiveTouch: 0,
          mostRecentTimeStamp: at,
        },
      };
    };
    const { step } = trayFit(11, BOX);
    await fireEvent.scroll(list, {
      nativeEvent: { contentOffset: { x: step * 4, y: 0 } },
    });
    drag.onStartShouldSetResponderCapture?.(touch(300, 270));
    const claims = (x: number, y: number) => {
      const move = touch(x, y);
      drag.onMoveShouldSetResponderCapture?.(move);
      return drag.onMoveShouldSetResponder?.(move);
    };
    expect(claims(270, 265)).toBe(false);
    expect(claims(298, 240)).toBe(true);
    await act(async () => {
      drag.onResponderGrant?.(touch(298, 230));
      drag.onResponderMove?.(touch(290, 120));
      drag.onResponderRelease?.(touch(290, 120));
    });
    const plate = [50, 25, 20, 15, 10, 5, 2.5, 2, 1.25, 1, 0.5][
      Math.floor((298 - 16) / step + 4)
    ] as number;
    expect(onLive.mock.lastCall).toEqual([20_000 + plate * 2000]);
    // Other plates start at the left again, in 3D and under the finger.
    await act(async () => {
      setSize("kg", "plates", 50, false);
    });
    tray = button("Add 25 kg each side").parent;
    while (tray && !tray.props.onMoveShouldSetResponder) tray = tray.parent;
    const now = tray?.props as typeof drag;
    now.onStartShouldSetResponderCapture?.(touch(300, 270));
    onLive.mockClear();
    await act(async () => {
      now.onResponderGrant?.(touch(298, 230));
      now.onResponderMove?.(touch(290, 120));
      now.onResponderRelease?.(touch(290, 120));
    });
    const next = [25, 20, 15, 10, 5, 2.5, 2, 1.25, 1, 0.5][
      Math.floor((298 - 16) / trayFit(10, BOX).step)
    ] as number;
    expect(onLive.mock.lastCall).toEqual([20_000 + (plate + next) * 2000]);
  });

  it("remembers the bar when the plates come back to the saved weight", async () => {
    const onWeight = jest.fn(async () => true);
    const view = await render(<Bar grams={22_500} onWeight={onWeight} />);
    const lighter = () =>
      fireEvent(screen.getByLabelText("Weight"), "accessibilityAction", {
        nativeEvent: { actionName: "decrement" },
      });
    await lighter();
    await lighter();
    await press("Add 2.5 kg each side");
    expect(button("15 kg bar")).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(onWeight).not.toHaveBeenCalled();
    await view.rerender(<Bar grams={60_000} id="next" />);
    await view.rerender(<Bar grams={22_500} id="set" />);
    expect(button("15 kg bar")).toBeTruthy();
  });

  it("keeps the last of each", () => {
    expect(setSize("kg", "ez", 10, false)).toBe(true);
    expect(setSize("kg", "ez", 7.5, false)).toBe(false);
  });

  it("starts from the usual lists when the saved ones are broken", async () => {
    mockKvStore.set(
      "gym",
      '{"kg":{"plates":["x",-5,0],"barbell":7},"lb":null}',
    );
    mockKvStore.set("exerciseBars", '{"kg":{"curl":5},"lb":7}');
    await loadGym();
    await render(<Bar />);
    expect(plates()).toHaveLength(7);
    expect(button("20 kg bar")).toBeTruthy();
  });
});
