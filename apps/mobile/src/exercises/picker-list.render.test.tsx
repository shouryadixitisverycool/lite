import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { mergeExerciseCatalog } from "@lite/core";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type ComponentProps, useSyncExternalStore } from "react";
import ExercisePickerScreen from "@/app/exercises/index";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { RoutineExercisePicker } from "@/routines/exercise-picker";

const mockItems = mergeExerciseCatalog([], { includeArchived: true });
const mockCatalog: ExerciseCatalog = {
  ready: true,
  items: mockItems,
  custom: [],
  customById: new Map(),
  recentIds: mockItems.slice(100, 103).map((e) => e.id),
  refresh: async () => {},
};
/** The rows and headers drawn, and how long each row takes. */
const mockDrawn = { rows: 0, headers: [] as string[], rowMs: 0 };

jest.mock("@/exercises/use-exercise-catalog", () => ({
  useExerciseCatalog: () => mockCatalog,
}));
jest.mock("@/data/app-store", () => ({ useAppStore: () => ({}) }));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: () => {} }),
  useLocalSearchParams: () => ({ workoutId: "workout" }),
}));
jest.mock("@/exercises/components", () => {
  const real = jest.requireActual<typeof import("@/exercises/components")>(
    "@/exercises/components",
  );
  return {
    ...real,
    ListHeader: (props: ComponentProps<typeof real.ListHeader>) => {
      mockDrawn.headers.push(props.title);
      return <real.ListHeader {...props} />;
    },
    ExerciseRow: (props: ComponentProps<typeof real.ExerciseRow>) => {
      mockDrawn.rows++;
      const until = performance.now() + mockDrawn.rowMs;
      while (performance.now() < until);
      return <real.ExerciseRow {...props} />;
    },
  };
});

/** Something else on the screen that draws at once, as a press does. */
let presses = 0;
let pressed = () => {};
const subscribe = (changed: () => void) => {
  pressed = changed;
  return () => {};
};
function Elsewhere() {
  useSyncExternalStore(subscribe, () => presses);
  return null;
}

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
let actEnv: boolean | undefined;
let errors: string[] = [];

beforeEach(() => {
  actEnv = env.IS_REACT_ACT_ENVIRONMENT;
  errors = [];
  jest.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = actEnv;
  mockDrawn.rowMs = 0;
  jest.restoreAllMocks();
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(done: () => boolean) {
  for (let i = 0; i < 5000 && !done(); i++)
    await new Promise<void>((next) => setImmediate(next));
  expect(done()).toBe(true);
}
const search = () => screen.getByLabelText("Search exercises");
const list = () => {
  const [found, ...others] = screen.container.queryAll(
    (n) => !!n.props.getItemCount,
  );
  if (!found || others.length > 0) throw new Error("Expected one list");
  return found;
};
const headers = () =>
  screen.queryAllByRole("header").map((h) => h.props.children);

/** Gives the list and the cells it drew a size, which Jest doesn't. */
const layOut = () =>
  act(async () => {
    const event = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 360, height } },
    });
    const cells = list().queryAll((n) => !!n.props.onLayout && n !== list());
    list().props.onLayout(event(0, 640));
    list().props.onContentSizeChange(360, 60_000);
    for (const [i, cell] of cells.entries())
      cell.props.onLayout(event(i * 64, 64));
  });

/**
 * Types `text`, and while React is partway through drawing the results,
 * scrolls the list and presses something else. React only pauses a render
 * outside act(), so this runs without it.
 */
async function typeAndInterrupt(text: string, before: string[]) {
  env.IS_REACT_ACT_ENVIRONMENT = false;
  mockDrawn.rowMs = 20;
  mockDrawn.headers = [];
  search().props.onChangeText(text);
  // The list fills in its next rows first. The new results start after that.
  await until(() => mockDrawn.headers.some((h) => !before.includes(h)));
  const { rows } = mockDrawn;
  await until(() => mockDrawn.rows > rows + 1);
  list().props.onScroll({
    timeStamp: 1000,
    nativeEvent: {
      contentOffset: { x: 0, y: 3000 },
      contentSize: { width: 360, height: 60_000 },
      layoutMeasurement: { width: 360, height: 640 },
    },
  });
  await pause(70); // Past the list's own 50 ms timer, so its update is waiting.
  expect(headers()).toEqual(before);
  presses++;
  pressed();
  await pause(50);
  mockDrawn.rowMs = 0;
  // Until the results or an error show up, however slow the machine is.
  for (
    let i = 0;
    i < 200 && errors.length === 0 && headers().join() === before.join();
    i++
  )
    await pause(20);
  env.IS_REACT_ACT_ENVIRONMENT = actEnv;
}

const PICKERS = {
  "the workout's picker": () => <ExercisePickerScreen />,
  "the routine's picker": () => (
    <RoutineExercisePicker
      catalog={mockCatalog}
      remaining={9}
      onAdd={() => {}}
      onCancel={() => {}}
    />
  ),
};

for (const [name, Picker] of Object.entries(PICKERS)) {
  it(`${name} keeps working when a search is interrupted`, async () => {
    await render(
      <>
        <Picker />
        <Elsewhere />
      </>,
    );
    await layOut();
    await typeAndInterrupt("dumbbell shoulder press", [
      "Recent",
      "All exercises",
    ]);
    expect(errors).toEqual([]);
    expect(headers()).toEqual(["19 exercises"]);
    expect(
      screen.getByRole("button", { name: /^Dumbbell Shoulder Press, / }),
    ).toBeTruthy();
  });

  it(`${name} keeps working when deleting a letter is interrupted`, async () => {
    await render(
      <>
        <Picker />
        <Elsewhere />
      </>,
    );
    await fireEvent.changeText(search(), "row b");
    await layOut();
    const before = headers();
    await typeAndInterrupt("row", before);
    expect(errors).toEqual([]);
    expect(before).toEqual(["51 exercises"]);
    expect(headers()).toEqual(["54 exercises"]);
  });
}
