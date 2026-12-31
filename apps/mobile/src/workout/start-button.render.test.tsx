import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import { Haptic } from "@/ui/haptic";
import { glyphs, type IconName } from "@/ui/icon-glyphs";
import { FloatingBar } from "./floating-bar";

// Monday, 18:00.
const NOW = new Date(2026, 5, 15, 18).getTime();
const HOUR = 3_600_000;

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  router: {},
}));
let mockState: { workout: unknown; routines: unknown };
const mockRefresh = jest.fn(async () => {});
const mockOpen = jest.fn();
jest.mock("./active-workout", () => ({
  useActiveWorkout: () => ({ ...mockState, refresh: mockRefresh }),
  useOpenWorkout: () => mockOpen,
}));
const mockEmpty = jest.fn(async () => {});
jest.mock("./use-start-workout", () => ({ useStartWorkout: () => mockEmpty }));
const mockStart = jest.fn(async (_: { name: string }) => {});
jest.mock("@/routines/actions", () => ({
  useRoutineActions: () => ({ busy: null, start: mockStart }),
}));

const routine = (name: string, ...weekdays: number[]) => ({
  id: name,
  name,
  folderId: null,
  weekdays,
});
const routines = (
  list: ReturnType<typeof routine>[],
  finished: Record<string, number> = {},
) => ({
  list: { folders: [], routines: list },
  finishedMs: new Map(Object.entries(finished)),
});

const bar = () => (
  <FloatingBar active="workout" bottomInset={0} onRoom={() => {}} />
);
const action = () => screen.getByTestId("floating-action");
const button = (name: string) => screen.getByRole("button", { name });
const shows = (icon: IconName) =>
  screen.queryByText(String.fromCharCode(glyphs[icon]), {
    includeHiddenElements: true,
  }) !== null;
const started = () => mockStart.mock.calls.map(([r]) => r.name);
/** The drawer's rows, top to bottom. */
const rows = () =>
  screen
    .getAllByRole("button")
    .map((b) => String(b.props.accessibilityLabel))
    .slice(2); // The start button, and the sheet's dim.

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  mockState = { workout: null, routines: routines([]) };
});

describe("the start button", () => {
  it("is off, with no icon, until it knows what a tap does", async () => {
    mockState = { workout: undefined, routines: null };
    const view = await render(bar());
    for (const icon of ["add", "play_arrow", "keyboard_return"] as const)
      expect(shows(icon)).toBe(false);
    await fireEvent.press(action());
    expect(screen.queryByTestId("start-sheet")).toBeNull();
    mockState = { workout: null, routines: routines([routine("Push", 1)]) };
    await view.rerender(bar());
    expect(shows("play_arrow")).toBe(true);
  });

  it("goes back to a running workout, also when held", async () => {
    mockState = { workout: { id: "w" }, routines: null };
    await render(bar());
    expect(shows("keyboard_return")).toBe(true);
    await fireEvent.press(button("Back to workout"));
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(action().props.accessibilityActions).toBeUndefined();
    await fireEvent(action(), "longPress");
    expect(screen.queryByTestId("start-sheet")).toBeNull();
  });

  it("starts the one planned today, and opens the drawer when held", async () => {
    mockState.routines = routines([
      routine("Pull", 2),
      routine("Core", 1),
      routine("Push", 1),
    ]);
    const view = await render(bar());
    expect(button("Choose a workout, 2 planned today")).toBeTruthy();
    expect(shows("play_arrow")).toBe(true);
    // One of the two is done.
    mockState.routines = routines(
      [routine("Pull", 2), routine("Core", 1), routine("Push", 1)],
      { Core: NOW - HOUR },
    );
    await view.rerender(bar());
    await fireEvent.press(button("Start Push"));
    expect(started()).toEqual(["Push"]);

    const tap = jest.spyOn(Haptic, "tap");
    await fireEvent(action(), "longPress");
    expect(tap).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([
      "Push, Today",
      "Pull",
      "Core, Done today",
      "Empty workout",
    ]);
    await fireEvent.press(button("Close"));
    expect(screen.queryByTestId("start-sheet")).toBeNull();
    // A screen reader can't hold it.
    expect(action().props.accessibilityActions).toEqual([
      { name: "longpress", label: "Choose a workout" },
    ]);
    await fireEvent(action(), "accessibilityAction", {
      nativeEvent: { actionName: "longpress" },
    });
    await fireEvent.press(button("Pull"));
    expect(started()).toEqual(["Push", "Pull"]);
    expect(screen.queryByTestId("start-sheet")).toBeNull();
  });

  it("opens the drawer on a day with nothing planned, with the next one on top", async () => {
    mockState.routines = routines(
      [routine("Push"), routine("Pull"), routine("Legs"), routine("Arms")],
      {
        Push: NOW - 48 * HOUR,
        Pull: NOW - 24 * HOUR,
        Legs: NOW - 96 * HOUR,
      },
    );
    await render(bar());
    expect(shows("add")).toBe(true);
    await fireEvent.press(button("Choose a workout"));
    expect(rows()).toEqual([
      "Legs, Up next, 4 days ago",
      "Push, 2 days ago",
      "Pull, Yesterday",
      "Arms",
      "Empty workout",
    ]);
    await fireEvent.press(button("Empty workout"));
    expect(mockEmpty).toHaveBeenCalledTimes(1);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("offers to make a routine when there are none", async () => {
    await render(bar());
    await fireEvent.press(button("Choose a workout"));
    expect(rows()).toEqual(["New routine", "Empty workout"]);
    await fireEvent.press(button("New routine"));
    expect(mockPush).toHaveBeenCalledWith("/routines/edit");
  });

  it("still starts an empty workout when the routines can't be read, and tries again", async () => {
    mockState.routines = null;
    const view = await render(bar());
    await fireEvent.press(button("Choose a workout"));
    expect(screen.getByText("Couldn't load your routines")).toBeTruthy();
    expect(rows()).toEqual(["Empty workout"]);
    expect(mockRefresh).toHaveBeenCalled();
    mockState.routines = routines([routine("Push", 1)]);
    await view.rerender(bar());
    expect(rows()[0]).toContain("Push");
    // From then on it holds still, like any open drawer.
    mockState.routines = routines([routine("Pull", 1)]);
    await view.rerender(bar());
    expect(rows()[0]).toContain("Push");
  });

  it("does what it said when the finger landed, whatever a sync brings", async () => {
    mockState.routines = routines([routine("Push", 1), routine("Pull", 2)]);
    const view = await render(bar());
    await fireEvent(action(), "pressIn");
    mockState.routines = routines([routine("Push", 2), routine("Pull", 1)]);
    await view.rerender(bar());
    await fireEvent.press(button("Start Push"));
    await fireEvent(action(), "pressOut");
    expect(started()).toEqual(["Push"]);
    expect(button("Start Pull")).toBeTruthy();
  });

  it("still does what it shows on a second quick tap", async () => {
    mockState.routines = routines([routine("Push", 1), routine("Pull", 2)]);
    const view = await render(bar());
    await fireEvent(action(), "pressIn");
    mockState.routines = routines([routine("Push", 2), routine("Pull", 1)]);
    await view.rerender(bar());
    // React Native drops the first tap's late pressOut when the second one lands.
    await fireEvent(action(), "pressIn");
    await fireEvent.press(button("Start Push"));
    expect(started()).toEqual(["Push"]);
  });

  it("follows the phone's day past midnight", async () => {
    jest.setSystemTime(new Date(2026, 5, 15, 23, 59));
    mockState.routines = routines([routine("Push", 1), routine("Pull", 2)]);
    await render(bar());
    expect(button("Start Push")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(61_000));
    expect(button("Start Pull")).toBeTruthy();
  });
});
