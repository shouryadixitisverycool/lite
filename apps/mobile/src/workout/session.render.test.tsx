// The rest timer has to keep running, knock and post its notification from any screen, not just the workout.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { startRest } from "@lite/core";
import { act, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";
import { getSession, RestKeeper, setSession, useSession } from "./session";

jest.mock("@/ui/haptic", () => ({
  Haptic: { ready: jest.fn(), over: jest.fn() },
}));
jest.mock("@/ui/rest-notification", () => ({
  showRestNotification: jest.fn(),
  hideRestNotification: jest.fn(),
}));

const phases = () =>
  jest.mocked(showRestNotification).mock.calls.map(([, phase]) => phase);
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  setSession({ parked: false, rest: null, running: null });
});
afterEach(() => {
  jest.useRealTimers();
});

let renders = 0;
function Probe() {
  renders++;
  return <Text>{useSession().running?.exercise ?? "none"}</Text>;
}

describe("RestKeeper", () => {
  it("knocks once when rest is up and once when it is over", async () => {
    await render(<RestKeeper />);
    await act(async () => setSession({ rest: startRest(Date.now(), 90) }));
    expect(phases()).toEqual(["resting"]);
    expect(Haptic.ready).not.toHaveBeenCalled();
    await pass(91_000);
    expect(phases()).toEqual(["resting", "ready"]);
    expect(Haptic.ready).toHaveBeenCalledTimes(1);
    await pass(100_000);
    expect(phases()).toEqual(["resting", "ready", "over"]);
    expect(Haptic.over).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(Haptic.ready).toHaveBeenCalledTimes(1);
    expect(Haptic.over).toHaveBeenCalledTimes(1);
  });

  it("reposts without a knock when you add time", async () => {
    await render(<RestKeeper />);
    const rest = startRest(Date.now(), 90);
    await act(async () => setSession({ rest }));
    await act(async () =>
      setSession({ rest: { ...rest, endsAt: rest.endsAt + 30_000 } }),
    );
    expect(phases()).toEqual(["resting", "resting"]);
    expect(Haptic.ready).not.toHaveBeenCalled();
    await pass(91_000);
    expect(Haptic.ready).not.toHaveBeenCalled();
  });

  it("clears a leftover notification at start and its own when rest is skipped", async () => {
    await render(<RestKeeper />);
    expect(hideRestNotification).toHaveBeenCalledTimes(1);
    await act(async () => setSession({ rest: startRest(Date.now(), 90) }));
    await act(async () => setSession({ rest: null }));
    expect(hideRestNotification).toHaveBeenCalledTimes(2);
  });
});

describe("session", () => {
  it("keeps the rest running when the workout is parked", () => {
    const rest = startRest(Date.now(), 90);
    setSession({ rest });
    setSession({ parked: true });
    expect(getSession()).toMatchObject({ parked: true, rest });
  });

  it("does not re-render for a change that changes nothing", async () => {
    renders = 0;
    const running = {
      workoutId: "w1",
      exercise: "Bench Press",
      equipment: "barbell",
      grams: 80_000,
      reps: 8,
      done: 1,
      total: 3,
    };
    const { getByText } = await render(<Probe />);
    await act(async () => setSession({ running }));
    getByText("Bench Press");
    const n = renders;
    await act(async () => setSession({ running: { ...running } }));
    expect(renders).toBe(n);
  });
});
