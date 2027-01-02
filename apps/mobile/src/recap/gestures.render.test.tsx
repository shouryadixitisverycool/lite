// Dragging a recap to the next month, and along the year's bars.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { Swipe } from "./components";
import type { OwnData } from "./use-recaps";
import { Rail } from "./you";

let mockStill = true;
jest.mock("@/ui/reduce-motion", () => ({ useReduceMotion: () => mockStill }));

let clock = 1_000_000;
type Handlers = Record<string, (e: unknown) => unknown>;

/** Drags sideways from the middle of what has this text or label. */
async function drag(
  inside: ReturnType<typeof screen.getByText>,
  places: number[],
  { ms = 200, end = "lets go" as "lets go" | "is taken" | "still down" } = {},
) {
  let node: typeof inside | null = inside;
  while (node && !node.props.onMoveShouldSetResponder) node = node.parent;
  if (!node) throw new Error("nothing to drag");
  const on = node.props as Handlers;
  const start = places[0] ?? 0;
  let last = start;
  const at = (x: number) => {
    clock += ms;
    const before = last;
    last = x;
    return {
      nativeEvent: { pageX: x, pageY: 200, touches: [{}] },
      touchHistory: {
        touchBank: [
          {
            touchActive: true,
            startPageX: start,
            startPageY: 200,
            startTimeStamp: 0,
            previousPageX: before,
            previousPageY: 200,
            previousTimeStamp: clock - ms,
            currentPageX: x,
            currentPageY: 200,
            currentTimeStamp: clock,
          },
        ],
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: clock,
      },
    };
  };
  await act(async () => {
    on.onStartShouldSetResponderCapture?.(at(start));
    const [, first = start, ...more] = places;
    const move = at(first);
    on.onMoveShouldSetResponderCapture?.(move);
    if (on.onMoveShouldSetResponder?.(move) !== true) return;
    on.onResponderGrant?.(move);
    for (const x of more) on.onResponderMove?.(at(x));
    if (end === "still down") return;
    const up = at(last);
    if (end === "lets go") on.onResponderRelease?.(up);
    else on.onResponderTerminate?.(up);
  });
}

describe("a swipe", () => {
  /** How far the page is pulled aside. */
  const pulled = () => {
    let node: ReturnType<typeof screen.getByText> | null =
      screen.getByText("December");
    while (node) {
      const style = [node.props.style].flat(3).find((s) => s?.transform);
      if (style) return style.transform[0].translateX as number;
      node = node.parent;
    }
    throw new Error("nothing slides");
  };
  const onStep = jest.fn();
  const page = (at: string, can: (by: 1 | -1) => boolean = () => true) => (
    <Swipe at={at} can={can} onStep={onStep}>
      <Text>December</Text>
    </Swipe>
  );
  const setup = async (can?: (by: 1 | -1) => boolean) => {
    onStep.mockClear();
    await render(page("2026-12", can));
    return onStep;
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    mockStill = true;
    jest.useRealTimers();
  });

  it("goes to the next one when it's dragged far, and back the other way", async () => {
    const onStep = await setup();
    await drag(screen.getByText("December"), [300, 285, 240, 200]);
    expect(onStep).toHaveBeenLastCalledWith(1);
    await drag(screen.getByText("December"), [200, 215, 260, 300]);
    expect(onStep).toHaveBeenLastCalledWith(-1);
  });

  it("stays after a short drag, one the system takes, or with nothing there", async () => {
    const onStep = await setup((by) => by === -1);
    const text = screen.getByText("December");
    await drag(text, [200, 215, 230]);
    await drag(text, [200, 215, 300], { end: "is taken" });
    await drag(text, [300, 285, 200]);
    expect(onStep).not.toHaveBeenCalled();
    expect(pulled()).toBe(0);
  });

  it("slides back when the next one never comes", async () => {
    const onStep = await setup();
    await drag(screen.getByText("December"), [300, 285, 240, 200]);
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(pulled()).toBeLessThan(0);
    await act(async () => jest.advanceTimersByTime(1_000));
    expect(pulled()).toBe(0);
  });

  it("goes on a short, fast flick", async () => {
    const onStep = await setup();
    await drag(screen.getByText("December"), [300, 285, 260], { ms: 16 });
    expect(onStep).toHaveBeenLastCalledWith(1);
  });

  it("isn't pulled back in the middle of the next drag", async () => {
    await setup();
    const text = screen.getByText("December");
    await drag(text, [300, 285, 240, 200]);
    await act(async () => jest.advanceTimersByTime(900));
    await drag(text, [300, 285, 250], { end: "still down" });
    const held = pulled();
    expect(held).toBeLessThan(0);
    await act(async () => jest.advanceTimersByTime(500));
    expect(pulled()).toBe(held);
  });

  it("starts the next one on the side it comes from", async () => {
    mockStill = false;
    await setup();
    await drag(screen.getByText("December"), [300, 285, 240, 200]);
    await act(async () => screen.rerender(page("2027-1")));
    // The spring home is native, so it doesn't run here.
    expect(pulled()).toBeGreaterThan(0);
  });
});

it("follows a finger along the year, past the months without workouts", async () => {
  const month = (workouts: number) => ({ totals: { workouts } });
  const months = Array.from({ length: 12 }, (_, m) =>
    m === 5 ? null : month(m + 1),
  ) as unknown as OwnData["months"];
  const onPick = jest.fn();
  await render(
    <Rail
      data={{
        months,
        nowMs: new Date(2026, 11, 23).getTime(),
        recap: { period: { kind: "year", year: 2026 } },
      }}
      picked={null}
      hint="Tap a month to see it"
      onPick={onPick}
      onOpen={() => {}}
    />,
  );
  // The test screen is 750 wide, so a month is (750 - 32) / 12 = 59.8.
  const x = (m: number) => 16 + 59.8 * (m + 0.5);
  await drag(screen.getByLabelText("May, 5 workouts"), [
    x(4) - 20,
    x(4),
    x(4) + 1,
    x(4) + 2,
    x(5),
    x(6),
  ]);
  expect(onPick.mock.calls.map(([m]) => m)).toEqual([4, 6]);
  await fireEvent.press(screen.getByLabelText("May, 5 workouts"));
  expect(onPick).toHaveBeenLastCalledWith(4);
});
