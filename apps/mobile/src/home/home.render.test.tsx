import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { format } from "node:util";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";
import {
  AccessibilityInfo,
  AppState,
  Dimensions,
  ScrollView,
  StyleSheet,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { expoSqliteDriver } from "@/data/expo-sqlite-driver";
import { fakeExpoDatabase } from "@/data/fake-expo-database";
import { seedBodyBinary } from "@/stage/body/body-binary";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import { forgetStills } from "@/stage/stills";
import type { ConnectionState } from "@/sync/connection";
import { changeAppearance } from "@/ui/appearance";
import { Haptic } from "@/ui/haptic";
import { glyphs } from "@/ui/icon-glyphs";
import { PALETTES } from "@/ui/palettes";
import { DEFAULT_APPEARANCE } from "@/ui/themes";
import {
  BENCH,
  CURL,
  homeFixture,
  kg,
  ME,
  PLANK,
  PUSHUPS,
} from "./home.testing";
import { HomeScreen } from "./home-screen";

// Local time on purpose: Wednesday 17 June 2026, 18:00.
const NOW = new Date(2026, 5, 17, 18).getTime();
/** The test window's width, one page of lifts. */
const PAGE = 750;
const WINDOW = Dimensions.get("window");

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => "/",
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void) =>
    require("react").useEffect(effect, [effect]),
  Stack: { Screen: () => null },
  router: {},
}));
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));
let mockApp: unknown;
let mockConnection: ConnectionState | null = null;
jest.mock("@/data/app-store", () => ({ useAppStore: () => mockApp }));
// The start button has its own test.
jest.mock("@/workout/start-button", () => ({
  useStartButton: () => ({ label: "Start", spoken: "Start", sheet: null }),
}));

const BODY = new Uint8Array(
  fs.readFileSync(path.join(__dirname, "../../assets/stage/body.bin")),
);
// Only an APK has the equipment's file, so the weights are the simple ones.
jest.mock("@/iron/pack", () => ({
  ...jest.requireActual<object>("@/iron/pack"),
  loadIron: () => Promise.reject(new Error("no file")),
}));
// The pictures' own context says yes to everything, or isn't there at all.
let mockPictures = 0;
let mockNoStudio = false;
jest.mock("@/stage/studio", () => ({
  openStudio: async () => {
    if (mockNoStudio) return null;
    return {
      gl: new Proxy(
        {},
        { get: (_, key) => (/^[A-Z_\d]+$/.test(String(key)) ? 1 : () => ({})) },
      ),
      ready: async () => {},
      begin: () => {},
      develop: async () => `file:///picture-${++mockPictures}.png`,
      close: async () => {},
    };
  },
}));

let raw: DatabaseSync;
let t: Awaited<ReturnType<typeof homeFixture>>;
let errors: string[] = [];

const home = (running = false) => (
  <SafeAreaProvider
    initialMetrics={{
      frame: { x: 0, y: 0, width: PAGE, height: 1334 },
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
    }}
  >
    <HomeScreen running={running} />
  </SafeAreaProvider>
);
const open = async (running = false) => {
  const view = await render(home(running));
  await act(() => jest.advanceTimersByTimeAsync(50));
  return view;
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const swipeTo = (page: number) =>
  fireEvent.scroll(screen.getByTestId("home-lifts"), {
    nativeEvent: { contentOffset: { x: page * PAGE, y: 0 } },
  });

beforeEach(async () => {
  forgetStills();
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  errors = [];
  jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(format(...args));
  });
  raw = new DatabaseSync(":memory:");
  t = await homeFixture(expoSqliteDriver(fakeExpoDatabase(raw)), NOW);
  mockApp = {
    store: t.store,
    ownerId: ME,
    weightUnit: "kg",
    sync: {
      engine: { subscribe: () => () => {} },
      connection: {
        get: () => mockConnection,
        subscribe: () => () => {},
        syncedAt: () => null,
      },
    },
  };
});

afterEach(async () => {
  await cleanup();
  mockConnection = null;
  changeAppearance(DEFAULT_APPEARANCE);
  Dimensions.set({ window: WINDOW });
  forgetGlFailure();
  jest.restoreAllMocks();
  jest.useRealTimers();
  raw.close();
  expect(errors).toEqual([]);
});

describe("Home", () => {
  it("shows today's routine, and a swipe or a tap on a line changes the lift", async () => {
    await t.routine(
      "Push",
      [3],
      [
        [BENCH, [kg(80, 5), kg(80, 6)]],
        [CURL, [kg(30, 10)]],
      ],
    );
    const tick = jest.spyOn(Haptic, "tick");
    await open();
    expect(screen.getByRole("header", { name: "Push" })).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
    const selected = () =>
      screen
        .getAllByRole("button", { name: /^Show / })
        .map((b) => b.props.accessibilityState.selected);
    expect(selected()).toEqual([true, false]);
    await swipeTo(1);
    expect(selected()).toEqual([false, true]);
    expect(tick).toHaveBeenCalledTimes(1);
    // The same page again says nothing new.
    await swipeTo(1);
    expect(tick).toHaveBeenCalledTimes(1);

    await fireEvent.press(button("Barbell Curl, 30 kg, 1 set of 10"));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/exercises/[id]",
      params: { id: CURL },
    });
    await fireEvent.press(button("Edit Push"));
    expect(mockPush).toHaveBeenLastCalledWith(
      expect.objectContaining({ pathname: "/routines/edit" }),
    );
  });

  // Android cuts off what's outside a line, and a browser doesn't.
  it.each([
    [0.85, 0.85],
    [1, 1],
    [1.3, 1.3],
    [2, 1.3],
  ])(
    "gives the big words a line as tall as their letters at %sx text",
    async (fontScale, grows) => {
      Dimensions.set({ window: { ...WINDOW, fontScale } });
      await t.routine("Leg day", [3], [[BENCH, [kg(80, 5)]]]);
      await open();
      // Archivo's descent, and how far its "g" and "Å" go, in parts of the size.
      const [ascent, descent, g, ring] = [0.878, 0.21, 0.198, 0.931];
      for (const words of ["Leg day", "80 kg"]) {
        const { props } = screen.getByText(words);
        const { fontSize, lineHeight } = StyleSheet.flatten(props.style);
        // Android would let the line grow past where the letters stop.
        expect(props.allowFontScaling).toBe(false);
        expect(fontSize).toBeCloseTo(64 * grows);
        expect(lineHeight).toBeCloseTo(78 * grows);
        // Android takes half of what's missing from each side.
        const half = (lineHeight / fontSize - ascent - descent) / 2;
        expect(descent + half).toBeGreaterThan(g);
        expect(ascent + half).toBeGreaterThan(ring);
      }
    },
  );

  it("has a tap for each of several routines today, and one Start", async () => {
    await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    await t.routine("Core", [3], [[PLANK, [{ durationS: 60 }]]]);
    changeAppearance({ ...DEFAULT_APPEARANCE, nav: "material" });
    await open();
    const tab = (name: string) => screen.getByRole("tab", { name });
    expect(tab("Push").props.accessibilityState.selected).toBe(true);
    await fireEvent.press(tab("Core"));
    expect(tab("Core").props.accessibilityState.selected).toBe(true);
    expect(button("Plank, 1 set of 1:00")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Bench/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Start/ })).toHaveLength(1);
  });

  it("leaves Start to the floating bar with One UI", async () => {
    await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    changeAppearance({ ...DEFAULT_APPEARANCE, nav: "one-ui" });
    await open();
    expect(screen.queryByRole("button", { name: /^Start/ })).toBeNull();
  });

  it("has the connection in its head, and a tap says more", async () => {
    mockConnection = {
      id: "offline",
      network: false,
      waiting: 0,
      refused: 0,
      since: 0,
      askedAt: null,
    };
    await t.routine("Push", [3], [[BENCH, [{ weightG: 100_000, reps: 5 }]]]);
    await open();
    expect(screen.getByText("Offline")).toBeTruthy();
    await fireEvent.press(button("You're offline"));
    expect(screen.getByText(/^This phone has no connection/)).toBeTruthy();
    expect(screen.getByText(/stays on this phone until it syncs/)).toBeTruthy();
  });

  it("shows pounds when that's your unit", async () => {
    mockApp = { ...(mockApp as object), weightUnit: "lb" };
    await t.routine("Push", [3], [[BENCH, [{ weightG: 102_058, reps: 5 }]]]);
    await open();
    expect(button(/Bench Press.*, 225 lb, 1 set of 5$/)).toBeTruthy();
  });

  it("shows bodyweight and timed lifts, and one with no weights yet, also without 3D", async () => {
    await t.routine(
      "Mixed",
      [3],
      [
        [PUSHUPS, [{ reps: 12 }, { reps: 12 }]],
        [PLANK, [{ durationS: 45 }]],
        [BENCH, [{}, {}, {}]],
        [CURL, []],
      ],
    );
    await open();
    const all = () => {
      expect(button("Pushups, 2 sets of 12")).toBeTruthy();
      expect(button("Plank, 1 set of 45 s")).toBeTruthy();
      expect(button(/Bench Press.*, 3 sets$/)).toBeTruthy();
      expect(button("Barbell Curl, 0 sets")).toBeTruthy();
    };
    all();
    for (const page of [1, 2, 3]) await swipeTo(page);
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await act(async () => glFailed(new Error("no GL")));
    all();
    for (const page of [2, 1, 0]) await swipeTo(page);
  });

  it("draws the flat bar's name on the page's own colour", async () => {
    await t.routine("Push", [3], [[BENCH, [kg(17.5, 5)]]]);
    jest.spyOn(console, "warn").mockImplementation(() => {});
    glFailed(new Error("no GL"));
    await open();
    expect(
      StyleSheet.flatten(screen.getByText("15 kg bar").props.style),
    ).toMatchObject({ backgroundColor: PALETTES.lite.light.background });
  });

  it("opens a running workout on the lift you're on, and has no second way back to it", async () => {
    await t.workout(
      "Push",
      [-1],
      [
        [BENCH, [kg(80, 5)]],
        [CURL, [kg(30, 10), kg(30, 10, { done: false })]],
      ],
    );
    // With One UI, Home never has a button of its own.
    changeAppearance({ ...DEFAULT_APPEARANCE, nav: "material" });
    await open(true);
    expect(screen.getByText("Training now")).toBeTruthy();
    expect(
      button("Show Barbell Curl, 2 of 2").props.accessibilityState.selected,
    ).toBe(true);
    expect(button(/^Show Barbell Bench.*, 1 of 2, done$/)).toBeTruthy();
    // Hidden under the workout it couldn't scroll there, so it does once it has a size.
    const { scrollTo } = ScrollView.prototype as unknown as {
      scrollTo: jest.Mock;
    };
    scrollTo.mockClear();
    await fireEvent(screen.getByTestId("home-lifts"), "layout");
    expect(scrollTo).toHaveBeenLastCalledWith({ x: PAGE, animated: false });
    for (const name of [/^Edit/, /^Start/, /^(back|open|see).*workout$/i])
      expect(screen.queryAllByRole("button", { name })).toHaveLength(0);
    // The lift goes to the workout too, not to its own page.
    const lift = screen.getAllByRole("button", {
      name: /^Barbell Curl, .*, opens the workout$/,
    });
    expect(lift).toHaveLength(1);
    await fireEvent.press(lift[0] as (typeof lift)[number]);
    expect(mockPush.mock.calls).toEqual([["/workout"]]);
  });

  it("moves on to the next lift while Home stays open under the workout", async () => {
    const appState = jest.spyOn(AppState, "addEventListener");
    await t.workout(
      "Push",
      [-1],
      [
        [BENCH, [kg(80, 5, { done: false })]],
        [CURL, [kg(30, 10, { done: false })]],
      ],
    );
    await open(true);
    const on = () =>
      screen
        .getAllByRole("button", { name: /^Show / })
        .findIndex((b) => b.props.accessibilityState.selected);
    expect(on()).toBe(0);
    await swipeTo(1);
    await swipeTo(0);
    raw
      .prepare(
        "UPDATE sets SET completed_at = ? WHERE id = (SELECT id FROM sets ORDER BY id LIMIT 1)",
      )
      .run(new Date(NOW).toISOString());
    // Home reads again when you come back to it.
    const comeBack = () =>
      act(async () => {
        for (const [, changed] of appState.mock.calls) changed("active");
        await jest.advanceTimersByTimeAsync(50);
      });
    await comeBack();
    expect(on()).toBe(1);
    // A lift you swipe to stays until you finish another.
    await swipeTo(0);
    await comeBack();
    expect(on()).toBe(0);
    // With all of them done, it's the last.
    raw
      .prepare("UPDATE sets SET completed_at = ?")
      .run(new Date(NOW).toISOString());
    await swipeTo(1);
    await comeBack();
    expect(on()).toBe(1);
  });

  it("stays on your lift when an earlier one is removed", async () => {
    const appState = jest.spyOn(AppState, "addEventListener");
    await t.workout(
      "Push",
      [-1],
      [
        [BENCH, [kg(80, 5)]],
        [CURL, [kg(30, 10, { done: false })]],
        [PLANK, [{ durationS: 60, done: false }]],
      ],
    );
    await open(true);
    expect(
      button("Show Barbell Curl, 2 of 3").props.accessibilityState.selected,
    ).toBe(true);
    raw.exec(
      "DELETE FROM sets WHERE entry_id = (SELECT id FROM exercise_entries ORDER BY position LIMIT 1); DELETE FROM exercise_entries WHERE position = 0",
    );
    await act(async () => {
      for (const [, changed] of appState.mock.calls) changed("active");
      await jest.advanceTimersByTimeAsync(50);
    });
    expect(
      button("Show Barbell Curl, 1 of 2").props.accessibilityState.selected,
    ).toBe(true);
  });

  it("shows what you did today, and opens it", async () => {
    const id = await t.workout("Push", [-2, -1], [[BENCH, [kg(80, 5)]]]);
    await open();
    expect(screen.getByText("Done today")).toBeTruthy();
    await fireEvent.press(button("See the workout"));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/history/[id]",
      params: { id },
    });
    // The day in the strip goes there too, and so does its row.
    await fireEvent.press(button("Wednesday 17, today, trained"));
    await fireEvent.press(button("Push, Wednesday, 1 lift, done"));
    expect(mockPush.mock.calls).toEqual(
      Array(3).fill([{ pathname: "/history/[id]", params: { id } }]),
    );
  });

  it("names the next day's routine on a rest day, and marks the days that are planned", async () => {
    await t.workout("Old", [-30, -29], [[BENCH, [kg(80, 5)]]]);
    await t.routine("Legs", [1, 5], [[BENCH, [kg(100, 5)]]]);
    await open();
    expect(screen.getByRole("header", { name: "Legs" })).toBeTruthy();
    expect(screen.getByText("Next, on Friday")).toBeTruthy();
    expect(screen.getByLabelText("Friday 19, Legs planned")).toBeTruthy();
    // Monday went by without it, and that's fine.
    expect(screen.getByLabelText("Monday 15")).toBeTruthy();
  });

  it("names the drawer's next one when no routine has a day", async () => {
    const push = await t.routine("Push", [], [[BENCH, [kg(80, 5)]]]);
    await open();
    expect(screen.getByText("First on your list")).toBeTruthy();
    await cleanup();
    await t.workout("Push", [-30, -29], [[BENCH, [kg(80, 5)]]], push);
    await open();
    expect(screen.getByText("Up next")).toBeTruthy();
  });

  it("starts someone new off with an empty bar and four ways on", async () => {
    await open();
    expect(screen.getByText("Load your first bar")).toBeTruthy();
    for (const [name, path] of [
      ["Make a routine", "/routines/edit"],
      ["Import from Hevy", "/settings/import-hevy"],
      ["Exercises", "/exercises"],
      ["Invite a friend", "/add-friend"],
    ] as const) {
      await fireEvent.press(button(name));
      expect(mockPush).toHaveBeenLastCalledWith(path);
    }
    expect(screen.queryByText("This week")).toBeNull();
    // No workouts, so no month to look back on.
    expect(screen.getByRole("header", { name: "Wednesday" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "June" })).toBeNull();
  });

  it("lists this week with its count, and each row opens what it is", async () => {
    const push = await t.routine("Push", [1, 5], [[BENCH, [kg(80, 5)]]]);
    const did = await t.workout(
      "Push",
      [-56, -55],
      [
        [BENCH, [kg(80, 5)]],
        [CURL, [kg(30, 8)]],
      ],
      push,
    );
    for (const weeks of [1, 2, 3])
      await t.workout(
        `Old ${weeks}`,
        [-168 * weeks, -168 * weeks + 1],
        [[BENCH, [kg(80, 5)]]],
      );
    await open();
    expect(
      screen.getByRole("header", { name: "4 weeks in a row" }),
    ).toBeTruthy();
    expect(screen.getByText("1 of 2 complete")).toBeTruthy();
    await fireEvent.press(button("Push, Monday, 2 lifts, done"));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/history/[id]",
      params: { id: did },
    });
    await fireEvent.press(button("Push, Friday, 1 lift, planned"));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/routines/edit",
      params: { id: push },
    });
    // The two before Monday, and the rest behind the link.
    expect(screen.getByRole("header", { name: "Earlier" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Old \d, / })).toHaveLength(
      2,
    );
    expect(button("All workouts")).toBeTruthy();
    await fireEvent.press(button("June"));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/recap",
      params: { year: 2026, month: 6 },
    });
  });

  it("counts without a total when no routine has a day, and has no empty Earlier", async () => {
    await t.workout("Push", [-9, -8], [[BENCH, [kg(80, 5)]]]);
    await open();
    expect(screen.getByText("1 complete")).toBeTruthy();
    expect(screen.queryByText("Earlier")).toBeNull();
    expect(button("All workouts")).toBeTruthy();
  });

  it("draws each picture once, after the page, and shows an icon when it can't", async () => {
    const pictures = () =>
      JSON.stringify(screen.toJSON()).match(/picture-\d+/g) ?? [];
    mockPictures = 0;
    seedBodyBinary(BODY);
    await t.workout("Push", [-34, -33], [[BENCH, [kg(80, 5)]]]);
    await t.workout("Again", [-9, -8], [[BENCH, [kg(80, 5)]]]);
    await t.workout("Arms", [-6, -5], [[CURL, [kg(30, 8)]]]);
    await open();
    expect(pictures()).toEqual([]);
    await act(() => jest.advanceTimersByTimeAsync(3000));
    expect(pictures()).toEqual(["picture-1", "picture-1", "picture-2"]);
    await cleanup();
    // Kept for the next time Home shows.
    await open();
    expect(pictures()).toHaveLength(3);
    expect(mockPictures).toBe(2);
    await cleanup();

    mockNoStudio = true;
    await t.workout("Core", [-4, -3], [[PLANK, [{ durationS: 60 }]]]);
    await open();
    const icon = String.fromCharCode(glyphs.fitness_center);
    const icons = () => JSON.stringify(screen.toJSON()).split(icon).length - 1;
    const before = icons();
    await act(() => jest.advanceTimersByTimeAsync(3000));
    expect(icons()).toBe(before + 1);
    mockNoStudio = false;
    seedBodyBinary(null);
  });

  it("has workouts but no routines", async () => {
    await t.workout("Old", [-30, -29], [[BENCH, [kg(80, 5)]]]);
    await open();
    expect(screen.getByText("Nothing planned")).toBeTruthy();
    expect(button("Make a routine")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Import from Hevy" }),
    ).toBeNull();
    expect(screen.getByText("This week")).toBeTruthy();
    expect(button("Old, Tuesday, 1 lift, done")).toBeTruthy();
  });

  it("moves on to the next day's routine at midnight", async () => {
    await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    await t.routine("Pull", [4], [[CURL, [kg(30, 10)]]]);
    await open();
    expect(screen.getByRole("header", { name: "Push" })).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(6 * 3_600_000 + 1000));
    expect(screen.getByRole("header", { name: "Pull" })).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
  });

  it("says it when the first read fails, and tries again", async () => {
    await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    jest.spyOn(console, "warn").mockImplementation(() => {});
    raw.exec("ALTER TABLE routines RENAME TO routines_away");
    await open();
    expect(screen.getByText("Couldn't load home")).toBeTruthy();
    raw.exec("ALTER TABLE routines_away RENAME TO routines");
    await fireEvent.press(button("Try again"));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(screen.getByRole("header", { name: "Push" })).toBeTruthy();
    expect(screen.queryByText("Couldn't load home")).toBeNull();
  });

  it("fills in the next achievement after the rest, and only once history is here", async () => {
    for (let day = 1; day <= 9; day++)
      await t.workout(
        "Push",
        [-24 * day, -24 * day + 1],
        [[CURL, [kg(20, 5)]]],
      );
    await open();
    await act(() => jest.advanceTimersByTimeAsync(1000));
    // The first sync isn't done.
    expect(button("Achievements")).toBeTruthy();
    await cleanup();
    raw.exec("UPDATE sync_meta SET first_sync_done = 1");
    await open();
    expect(button("Achievements")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(1000));
    await fireEvent.press(button(/^Achievements\. Next, .+/));
    expect(mockPush).toHaveBeenLastCalledWith("/achievements");
  });
});
