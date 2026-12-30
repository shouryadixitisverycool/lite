import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { people } from "./engine";
import { castCrew } from "./people";
import { TurnArea } from "./turn-area";

const angle = () => people.angleOf("me") ?? Number.NaN;
const tilt = () => people.turn.tilt;

let clock = 0;
/** A finger that goes from one place to another, as the responder system tells it. */
function finger(x0: number, y0: number) {
  let last = { x: x0, y: y0 };
  return (x: number, y: number, ms = 16) => {
    clock += ms;
    jest.setSystemTime(clock);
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
            previousTimeStamp: clock - ms,
            currentPageX: x,
            currentPageY: y,
            currentTimeStamp: clock,
          },
        ],
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: clock,
      },
    };
  };
}
type Handlers = Record<string, (e: unknown) => unknown>;
const handlers = () => {
  let node = screen.getByLabelText("Your figure").parent;
  while (node && !node.props.onMoveShouldSetResponder) node = node.parent;
  if (!node) throw new Error("nothing to drag");
  return node.props as Handlers;
};
/** Whether a drag that goes this way first is taken from the page. */
const takes = (dx: number, dy: number) => {
  const on = handlers();
  const at = finger(200, 200);
  on.onStartShouldSetResponderCapture?.(at(200, 200));
  const move = at(200 + dx, 200 + dy);
  on.onMoveShouldSetResponderCapture?.(move);
  return on.onMoveShouldSetResponder?.(move) === true;
};
/** Drags through these places, and then lets go or has the touch taken away. */
const drag = async (
  places: [number, number][],
  end: "lets go" | "is taken" = "lets go",
  rests = 0,
) => {
  const on = handlers();
  const at = finger(200, 200);
  await act(async () => {
    on.onStartShouldSetResponderCapture?.(at(200, 200));
    const [first, ...more] = places;
    if (!first) return;
    on.onResponderGrant?.(at(...first));
    for (const p of more) on.onResponderMove?.(at(...p));
    const [x, y] = places.at(-1) ?? first;
    const up = at(x, y, rests || 1);
    if (end === "lets go") on.onResponderRelease?.(up);
    else on.onResponderTerminate?.(up);
  });
};
const run = (seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60)
    people.turn.step(1 / 60, people.calm);
};

beforeEach(async () => {
  jest.useFakeTimers();
  clock = 1_000_000;
  const person = castCrew("me", []).get("me");
  if (!person) throw new Error("nobody");
  people.setScene({
    figures: [{ id: "me", person, at: [0, 0], yaw: 0 }],
    camera: { at: [0, 1, 0], height: 2 },
    room: {
      dark: false,
      wall: "#FFFFFF",
      floor: "#EEEEEE",
      shadow: "#CCCCCC",
      ink: "#111111",
      hot: "#FF6A1A",
      hotter: "#FFB060",
    },
  });
});
afterEach(() => {
  people.reset();
  people.turn.forget();
  people.calm = false;
  jest.useRealTimers();
});

describe("a finger on a figure", () => {
  it("scrolls the page with an upright drag, and turns with a sideways one", async () => {
    await render(<TurnArea scrolls label="Your figure" />);
    expect(takes(2, 30)).toBe(false);
    expect(takes(14, 14)).toBe(false);
    expect(takes(30, 5)).toBe(true);
    expect(takes(3, 0)).toBe(false);
  });

  it("turns any way where nothing scrolls", async () => {
    await render(<TurnArea label="Your figure" />);
    expect(takes(2, 30)).toBe(true);
    expect(takes(30, 2)).toBe(true);
  });

  it("tilts too once it turns, also where the page scrolls", async () => {
    await render(<TurnArea scrolls label="Your figure" />);
    await drag(
      [
        [210, 200],
        [240, 210],
        [250, 260],
      ],
      "lets go",
      200,
    );
    expect(angle()).toBeCloseTo(0.5, 1);
    expect(tilt()).toBeCloseTo(0.54, 1);
    const rested = [angle(), tilt()];
    run(1);
    expect([angle(), tilt()]).toEqual(rested);
  });

  it("glides on after a flick, but not with motion reduced", async () => {
    await render(<TurnArea label="Your figure" />);
    const flick: [number, number][] = [
      [210, 200],
      [225, 200],
      [240, 200],
    ];
    await drag(flick);
    const left = angle();
    run(2);
    expect(angle()).toBeGreaterThan(left + 0.2);
    people.calm = true;
    await drag(flick);
    const still = angle();
    run(2);
    expect(angle()).toBe(still);
  });

  it("stays put, and turns again, after the touch is taken away", async () => {
    await render(<TurnArea label="Your figure" />);
    const way: [number, number][] = [
      [210, 200],
      [240, 200],
    ];
    await drag(way, "is taken");
    const left = angle();
    expect(left).toBeGreaterThan(0.2);
    run(1);
    expect(angle()).toBe(left);
    await drag(way, "lets go", 200);
    expect(angle()).toBeCloseTo(2 * left);
  });

  it("goes back after a double tap, and does nothing for one tap or two slow ones", async () => {
    await render(<TurnArea label="Your figure" />);
    people.hold().by(1, 0.2);
    const tap = async (ms: number) => {
      clock += ms;
      jest.setSystemTime(clock);
      await fireEvent.press(screen.getByLabelText("Your figure"), {
        nativeEvent: { pageX: 50, pageY: 50 },
      });
      run(2);
    };
    await tap(1000);
    await tap(600);
    expect(angle()).toBeCloseTo(1);
    await tap(150);
    expect(angle()).toBeCloseTo(0);
    expect(tilt()).toBe(0);
  });

  it("turns with a screen reader, and says what's in view", async () => {
    await render(<TurnArea label="Your figure" />);
    const area = () => screen.getByRole("adjustable", { name: "Your figure" });
    const say = () => area().props.accessibilityValue.text;
    const does = (actionName: string) =>
      fireEvent(area(), "accessibilityAction", { nativeEvent: { actionName } });
    expect(say()).toBe("front");
    await does("increment");
    await does("increment");
    expect(say()).toBe("right");
    await does("decrement");
    expect(say()).toBe("front right");
    await does("above");
    expect(say()).toBe("front right, from above");
    await does("start");
    expect(say()).toBe("front");
  });
});
