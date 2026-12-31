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
  getLibraryExercise,
  type LiveSocket,
  libraryExerciseId,
  mergeExerciseCatalog,
  muscleLabel,
  PROTOCOL_VERSION,
  type PullCustomExercise,
  type PullResponse,
  type PullRoutine,
  type PullWorkout,
  type PushRequest,
  type PushResponse,
  searchExercises,
  type Uuid,
} from "@lite/core";
import { router as expoRouter } from "expo-router";
import {
  act,
  cleanup,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { AccessibilityInfo, Alert, AppState } from "react-native";
import { WORKOUT_FINISHED_TITLE } from "@/exercises/alerts";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => {
    if (!mockSqliteDb) throw new Error("test database not initialized");
    const { fakeExpoDatabase } = require("@/data/fake-expo-database");
    return fakeExpoDatabase(mockSqliteDb);
  }),
}));

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockKvStore.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockKvStore.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockKvStore.delete(key);
    }),
  },
}));

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(
    async (key: string) => mockSecureStore.get(key) ?? null,
  ),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock("expo-crypto", () => ({
  getRandomBytes: (count: number) => {
    const { randomBytes } = require("node:crypto");
    return new Uint8Array(randomBytes(count));
  },
}));

jest.mock("expo-haptics", () => ({
  AndroidHaptics: {
    Segment_Tick: "Segment_Tick",
    Clock_Tick: "Clock_Tick",
    Virtual_Key: "Virtual_Key",
    Confirm: "Confirm",
    Long_Press: "Long_Press",
  },
  ImpactFeedbackStyle: { Light: "Light", Medium: "Medium", Heavy: "Heavy" },
  NotificationFeedbackType: {
    Success: "Success",
    Warning: "Warning",
    Error: "Error",
  },
  performAndroidHapticsAsync: jest.fn(async () => {}),
  notificationAsync: jest.fn(async () => {}),
  impactAsync: jest.fn(async () => {}),
  selectionAsync: jest.fn(async () => {}),
}));

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const SERVER_URL = "https://lite.example.test";
const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const BENCH_ID = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const BENCH = getLibraryExercise(BENCH_ID);
if (!BENCH) throw new Error("library changed");

interface FakeSocket extends LiveSocket {
  closed: boolean;
}

// One class for the whole file: app-store.tsx reads globalThis.WebSocket once.
const sockets: FakeSocket[] = [];
class FakeWebSocket implements FakeSocket {
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() {
    sockets.push(this);
    queueMicrotask(() => {
      if (!this.closed) this.onopen?.();
    });
  }
  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.({ code, reason });
  }
}

/** A server that accepts every push. Pulls return `customExercises`, which a test can set. */
function installFakeServer() {
  let rev = 0;
  sockets.length = 0;
  const unhandled: string[] = [];
  const pushed: PushRequest["ops"] = [];
  const state = {
    customExercises: [] as PullCustomExercise[],
    workouts: [] as PullWorkout[],
    routines: [] as PullRoutine[],
  };
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const json = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });
  globalThis.fetch = jest.fn(
    async (input: string, init?: { method?: string; body?: string }) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      if (url.origin === SERVER_URL && url.pathname === "/v1/meta")
        return json(200, {
          version: "test",
          commit: "test",
          protocolVersion: PROTOCOL_VERSION,
          minProtocolVersion: PROTOCOL_VERSION,
        });
      if (url.pathname === "/v1/sync/push" && method === "POST") {
        const req = JSON.parse(init?.body ?? "{}") as PushRequest;
        pushed.push(...req.ops);
        // Applies patches to rows the server holds, so the next pull doesn't undo them.
        for (const op of req.ops) {
          if (op.entity === "set" && "fields" in op)
            for (const { entries } of state.workouts)
              for (const { sets } of entries)
                Object.assign(
                  sets.find((x) => x.id === op.id) ?? {},
                  op.fields,
                );
          if (op.entity === "routine" && "fields" in op)
            Object.assign(
              state.routines.find((x) => x.id === op.id) ?? {},
              op.fields,
            );
          if (op.entity !== "customExercise" || !("fields" in op)) continue;
          state.customExercises = state.customExercises.map((row) =>
            row.id === op.id
              ? { ...row, ...op.fields, updatedAt: new Date().toISOString() }
              : row,
          );
        }
        const res: PushResponse = {
          rev: ++rev,
          results: req.ops.map((op) => ({ opId: op.opId, status: "applied" })),
        };
        return json(200, res);
      }
      if (url.pathname === "/v1/sync/pull") {
        const res: PullResponse = {
          serverTime: new Date().toISOString(),
          owners: [
            {
              userId: USER_ID,
              self: true,
              displayName: "alex",
              friendsSince: null,
            },
          ],
          profile: null,
          workouts: state.workouts,
          customExercises: state.customExercises,
          routines: state.routines,
          routineFolders: [],
          bodyWeights: [],
          people: [],
          deleted: [],
          cursor: String(++rev),
          hasMore: false,
          reset: false,
        };
        return json(200, res);
      }
      unhandled.push(`${method} ${input}`);
      throw new Error(`Unhandled fetch ${method} ${input}`);
    },
  ) as unknown as typeof globalThis.fetch;
  globalThis.WebSocket =
    FakeWebSocket as unknown as typeof globalThis.WebSocket;
  return {
    pushed,
    unhandled,
    state,
    /** The server tells the app an owner changed something, as /v1/live does. */
    async changed(owner: Uuid) {
      const socket = sockets.filter((x) => !x.closed).at(-1);
      if (!socket) throw new Error("no open live socket");
      await act(async () => {
        socket.onmessage?.({ data: JSON.stringify({ t: "changed", owner }) });
      });
      await act(() => jest.advanceTimersByTimeAsync(1_500));
    },
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
    },
  };
}

const customRows = () =>
  mockSqliteDb
    ?.prepare(
      "SELECT id, name, kind, equipment, primary_muscles_json, archived, sides FROM custom_exercises",
    )
    .all() as {
    id: string;
    name: string;
    kind: string;
    equipment: string | null;
    primary_muscles_json: string;
    archived: number;
    sides: number;
  }[];

const entryRows = () =>
  mockSqliteDb?.prepare("SELECT id FROM exercise_entries").all() ?? [];

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const findButton = (name: string | RegExp) =>
  screen.findByRole("button", { name });
/** A picker row: its label starts with the name, then muscles and equipment. */
const row = (name: string) =>
  new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `);
/**
 * Two taps that land before React re-renders, so both run the handler the
 * first render made. fireEvent wraps each press in its own act(), which lets
 * the re-render in between and can't reproduce this.
 */
const doubleTap = (element: ReturnType<typeof button>) =>
  act(async () => {
    const click = element.props.onClick as (e: unknown) => void;
    click({ nativeEvent: {} });
    click({ nativeEvent: {} });
  });
const selected = (name: string) =>
  button(name).props.accessibilityState?.selected === true;

describe("exercise picker and custom exercises", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockSecureStore.clear();
    mockKvStore.clear();
    mockSecureStore.set(
      "session",
      JSON.stringify({
        serverUrl: SERVER_URL,
        user: {
          id: USER_ID,
          username: "alex",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        deviceId: DEVICE_ID,
        token: "test-token",
      }),
    );
    mockSqliteDb = new DatabaseSync(":memory:");
    net = installFakeServer();
    appStateBefore = AppState.currentState;
    (AppState as { currentState: unknown }).currentState = "active";
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    consoleErrors = [];
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      consoleErrors.push(format(...args));
    });
  });

  afterEach(async () => {
    let errors: string[] = [];
    let unhandled: string[] = [];
    try {
      await cleanup();
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      errors = [...consoleErrors];
      unhandled = [...net.unhandled];
      jest.restoreAllMocks();
      net.restore();
      (AppState as { currentState: unknown }).currentState = appStateBefore;
      mockSqliteDb?.close();
      mockSqliteDb = null;
      jest.useRealTimers();
    }
    if (errors.length > 0)
      throw new Error(`Unexpected console.error:\n${errors.join("\n")}`);
    if (unhandled.length > 0)
      throw new Error(`Unhandled fetches:\n${unhandled.join("\n")}`);
  });

  async function startWorkout() {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await fireEvent.press(await findButton("Choose a workout"));
    await fireEvent.press(button("Empty workout"));
    expect(await screen.findByLabelText(/no sets yet/)).toBeTruthy();
    return router;
  }

  async function openPicker() {
    // Once the workout has exercises, Add exercise is in the header's menu.
    if (!screen.queryByRole("button", { name: "Add exercise" }))
      await fireEvent.press(button("Workout options"));
    await fireEvent.press(button("Add exercise"));
    return screen.findByLabelText("Search exercises");
  }

  it("says an exercise to edit isn't there, with a way back", async () => {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", {
      initialUrl: "/exercises/edit?id=0193c8a1-0000-7000-8000-0000000000ff",
    });
    expect(await screen.findByText("Exercise not found")).toBeTruthy();
    expect(screen.getByText("It isn't on this phone.")).toBeTruthy();
    await fireEvent.press(button("Back"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("opens the library from home, where a row shows details instead of adding", async () => {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await fireEvent.press(await findButton("Exercises"));
    const search = await screen.findByLabelText("Search exercises");
    expect(router.getPathname()).toBe("/exercises");
    await fireEvent.changeText(search, "barbell squat");
    await fireEvent.press(await findButton(row("Barbell Squat")));
    expect(await screen.findByText("No sessions yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add to workout" })).toBeNull();
  });

  it("searches, filters, shows details, adds a library exercise and remembers it as recent", async () => {
    const router = await startWorkout();
    const search = await openPicker();
    expect(router.getPathname()).toBe("/exercises");
    expect(screen.getByText("All exercises")).toBeTruthy();
    expect(screen.queryByText("Recent")).toBeNull();

    // Partial and multi-token queries.
    await fireEvent.changeText(search, "bench");
    const all = mergeExerciseCatalog([]);
    const benchCount = searchExercises(all, { query: "bench" }).length;
    expect(await screen.findByText(`${benchCount} exercises`)).toBeTruthy();
    await fireEvent.changeText(search, "pull up");
    expect(await findButton("Pullups, Lats, Bodyweight")).toBeTruthy();

    // Muscle and equipment filters stack with the query.
    await fireEvent.changeText(search, "bench");
    await fireEvent.press(button("Muscle: Any"));
    await fireEvent.press(button("Chest"));
    expect(button("Muscle: Chest")).toBeTruthy();
    await fireEvent.press(button("Equipment: Any"));
    await fireEvent.press(button("Barbell"));
    const filtered = searchExercises(all, {
      query: "bench",
      muscle: "chest",
      equipment: "barbell",
    });
    expect(
      await screen.findByText(`${filtered.length} exercises`),
    ).toBeTruthy();
    expect(filtered.length).toBeLessThan(benchCount);
    expect(await findButton(row(BENCH.name))).toBeTruthy();

    // ⓘ opens details without adding anything.
    await fireEvent.press(button(`Details for ${BENCH.name}`));
    expect(
      await screen.findByText(BENCH.primaryMuscles.map(muscleLabel).join(", ")),
    ).toBeTruthy();
    expect(screen.queryByText("How to do it")).toBeNull();
    expect(screen.getByText("Weight & Reps")).toBeTruthy();
    expect(button("Edit")).toBeTruthy();

    await fireEvent.press(button("Add to workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/ 0 of 1 set done/)).toBeTruthy();
    expect(screen.getByText(BENCH.name)).toBeTruthy();
    expect(screen.getByText("Barbell, Chest")).toBeTruthy();

    // The deck has a 20 kg bar to load, so equipment resolved.
    expect(screen.getByText("20 kg bar")).toBeTruthy();
    // A new exercise has no last time, so it needs reps before it can be ticked.
    await fireEvent(
      screen.getByRole("adjustable", { name: "Reps" }),
      "accessibilityAction",
      { nativeEvent: { actionName: "increment" } },
    );
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    expect(await screen.findByLabelText(/ 1 of 1 set done/)).toBeTruthy();

    // The next time the picker opens, the exercise is in Recent.
    await openPicker();
    expect(await screen.findByText("Recent")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: row(BENCH.name) }),
    ).toHaveLength(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  const radio = (name: string) => screen.getByRole("radio", { name });
  const TOGETHER = "Both sides together. Like a barbell. Counts once.";
  const EACH = "The same on each side. Like two dumbbells. Counts twice.";
  const LEFT_RIGHT = "Left, then right. You log each side.";
  const settingRow = () =>
    mockSqliteDb?.prepare("SELECT done_as FROM exercise_settings").get()?.[
      "done_as"
    ];

  it("sets how you do a custom exercise, when creating and editing", async () => {
    const router = await startWorkout();
    const search = await openPicker();
    await fireEvent.changeText(search, "Suitcase row");
    await fireEvent.press(await findButton('Create "Suitcase row"'));

    // Not for a timed kind, and counting twice needs a weight.
    await fireEvent.press(button("Duration"));
    expect(screen.queryByText("How you do it")).toBeNull();
    await fireEvent.press(button("What you log: Bodyweight"));
    expect(radio("Both sides together")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: EACH })).toBeNull();
    await fireEvent.press(button("Weight & Reps"));
    expect(radio(TOGETHER).props.accessibilityState).toMatchObject({
      checked: true,
    });
    await fireEvent.press(radio(LEFT_RIGHT));
    await fireEvent.press(button("Save and add to workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(
      await screen.findByRole("radio", { name: "Left side" }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Right side" })).toBeTruthy();
    expect(customRows()[0]).toMatchObject({ sides: 2 });
    expect(settingRow()).toBe("leftRight");

    await fireEvent.press(button("Suitcase row options"));
    await fireEvent.press(
      await screen.findByRole("link", { name: "Suitcase row" }),
    );
    await fireEvent.press(await findButton("Edit"));
    await screen.findByLabelText("Exercise name");
    expect(radio(LEFT_RIGHT).props.accessibilityState).toMatchObject({
      checked: true,
    });
    await fireEvent.press(radio("One side only. Counts once."));
    await fireEvent.press(radio("Right"));
    await fireEvent.press(button("Save changes"));
    await waitFor(() => expect(settingRow()).toBe("right"));
    // Finished workouts count by the exercise's default, so that stays.
    expect(customRows()[0]).toMatchObject({ sides: 2 });
    await act(() => expoRouter.back());
    expect(await screen.findByLabelText("Right side only")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Left side" })).toBeNull();
  });

  it("sets how you do a built-in exercise, and the running workout follows", async () => {
    await startWorkout();
    await fireEvent.changeText(await openPicker(), BENCH.name);
    await fireEvent.press(await findButton(row(BENCH.name)));
    // Together: nothing about sides in the workout.
    await findButton(BENCH.name);
    expect(screen.queryByRole("radio", { name: "Left side" })).toBeNull();
    expect(screen.queryByText("×1")).toBeNull();

    await fireEvent.press(button(`${BENCH.name} options`));
    await fireEvent.press(
      await screen.findByRole("link", { name: BENCH.name }),
    );
    await fireEvent.press(await findButton("Edit"));
    await fireEvent.press(
      await screen.findByRole("radio", { name: LEFT_RIGHT }),
    );
    await fireEvent.press(button("Save changes"));
    await waitFor(() => expect(settingRow()).toBe("leftRight"));
    await act(() => expoRouter.back());
    expect(
      await screen.findByRole("radio", { name: "Left side" }),
    ).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("creates a custom exercise from a search, adds it, edits it, archives and unarchives it", async () => {
    const router = await startWorkout();
    const search = await openPicker();

    await fireEvent.changeText(search, "Nordic curl");
    expect(
      await screen.findByText('Nothing matches "Nordic curl".'),
    ).toBeTruthy();
    await fireEvent.press(button('Create "Nordic curl"'));
    expect(router.getPathname()).toBe("/exercises/edit");
    expect(screen.getByLabelText("Exercise name").props.value).toBe(
      "Nordic curl",
    );

    // Kind is chosen once; equipment and muscles are chips.
    await fireEvent.press(button("What you log: Bodyweight"));
    expect(selected("What you log: Bodyweight")).toBe(true);
    await fireEvent.press(button("Bodyweight"));
    await fireEvent.press(button("Primary muscles: Hamstrings"));
    await fireEvent.press(button("Secondary muscles: Glutes"));
    await fireEvent.press(button("Save and add to workout"));

    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/ 0 of 1 set done/)).toBeTruthy();
    expect(screen.getByText("Nordic curl")).toBeTruthy();
    expect(screen.getByText("Bodyweight, Hamstrings")).toBeTruthy();
    expect(customRows()).toEqual([
      expect.objectContaining({
        name: "Nordic curl",
        kind: "repsOnly",
        equipment: "bodyweight",
        archived: 0,
      }),
    ]);
    // It syncs, so friends can see its name.
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(net.pushed.map((op) => op.entity)).toContain("customExercise");

    // Its menu in the workout has its details.
    await fireEvent.press(button("Nordic curl options"));
    await fireEvent.press(
      await screen.findByRole("link", { name: "Nordic curl" }),
    );
    expect(await screen.findByText("Custom")).toBeTruthy();
    await fireEvent.press(button("Edit"));
    expect(await screen.findByLabelText("Exercise name")).toBeTruthy();
    // Kind can't change after creation.
    expect(button("Weight & Reps").props.accessibilityState?.disabled).toBe(
      true,
    );
    await fireEvent.changeText(
      screen.getByLabelText("Exercise name"),
      "Nordic drop",
    );
    await fireEvent.press(button("None"));
    await fireEvent.press(button("Save changes"));
    expect(await screen.findByText("Nordic drop")).toBeTruthy();
    // No equipment says nothing, not "None".
    expect(screen.queryByText("None")).toBeNull();
    expect(customRows()[0]).toMatchObject({
      name: "Nordic drop",
      kind: "repsOnly",
      equipment: null,
    });

    // Archive hides it from the picker; it moves to Custom → Archived.
    await fireEvent.press(button("Archive"));
    expect(await findButton("Unarchive")).toBeTruthy();
    expect(customRows()[0]?.archived).toBe(1);
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    const again = await openPicker();
    await fireEvent.changeText(again, "nordic");
    expect(await screen.findByText("0 exercises")).toBeTruthy();
    await fireEvent.changeText(again, "");
    await fireEvent.press(button("Mine, only my custom exercises"));
    expect(await screen.findByText("Archived")).toBeTruthy();
    expect(screen.getByText("0 custom exercises")).toBeTruthy();

    // Tapping an archived one opens details instead of adding it.
    await fireEvent.press(button(row("Nordic drop")));
    await fireEvent.press(await findButton("Unarchive"));
    expect(await findButton("Archive")).toBeTruthy();
    expect(customRows()[0]?.archived).toBe(0);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("won't save a duplicate name and offers to unarchive the archived one", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Farmer hold",
    );
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    expect(customRows()).toHaveLength(1);

    // Archive it from its details.
    await fireEvent.press(await findButton("Mine, only my custom exercises"));
    await fireEvent.press(await findButton("Details for Farmer hold"));
    await fireEvent.press(await findButton("Archive"));
    await waitFor(() => expect(customRows()[0]?.archived).toBe(1));
    await act(() => expoRouter.back());

    // The same name again, in other case and spacing.
    await fireEvent.press(await findButton("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "  farmer   HOLD ",
    );
    await fireEvent.press(button("Save"));
    expect(
      await screen.findByText(
        '"Farmer hold" is in your archived exercises. Unarchive it instead?',
      ),
    ).toBeTruthy();
    await fireEvent.press(button('Unarchive "Farmer hold"'));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    expect(customRows()).toEqual([
      expect.objectContaining({ name: "Farmer hold", archived: 0 }),
    ]);
  });
  it("saves only the fields the user changed when another phone edited the exercise meanwhile", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Zercher carry",
    );
    await fireEvent.press(button("Barbell"));
    await fireEvent.press(button("Primary muscles: Quadriceps"));
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    const [row] = customRows();
    if (!row) throw new Error("not created");

    // Open the form on the exercise as it is now.
    await fireEvent.press(await findButton("Mine, only my custom exercises"));
    await fireEvent.press(await findButton("Details for Zercher carry"));
    await fireEvent.press(await findButton("Edit"));
    const nameField = await screen.findByLabelText("Exercise name");
    await fireEvent.changeText(nameField, "Typed before sync");

    // Another phone changes equipment and muscles; the next pull brings it.
    net.state.customExercises = [
      {
        id: row.id,
        ownerId: USER_ID,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        name: "Zercher carry",
        kind: "weightReps",
        equipment: "kettlebell",
        primaryMuscles: ["forearms"],
        secondaryMuscles: ["traps"],
        archived: false,
      },
    ];
    await net.changed(USER_ID);
    await waitFor(() =>
      expect(customRows()[0]).toMatchObject({ equipment: "kettlebell" }),
    );
    // The form keeps what was typed through the sync.
    expect(screen.getByLabelText("Exercise name").props.value).toBe(
      "Typed before sync",
    );

    // The user only renames it.
    const pushedBefore = net.pushed.length;
    await fireEvent.changeText(nameField, "Zercher walk");
    await fireEvent.press(button("Save changes"));
    await waitFor(() =>
      expect(customRows()[0]).toMatchObject({ name: "Zercher walk" }),
    );
    expect(customRows()[0]).toMatchObject({
      equipment: "kettlebell",
      primary_muscles_json: JSON.stringify(["forearms"]),
    });
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(
      net.pushed
        .slice(pushedBefore)
        .map((op) => ("fields" in op ? op.fields : null)),
    ).toEqual([{ name: "Zercher walk" }]);
    expect(alertSpy).not.toHaveBeenCalled();
  });
  it("adds once when Add to workout is tapped twice before the screen updates", async () => {
    const router = await startWorkout();
    const search = await openPicker();
    await fireEvent.changeText(search, "bench press medium");
    await fireEvent.press(await findButton(`Details for ${BENCH.name}`));
    const add = await findButton("Add to workout");
    await doubleTap(add);
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/ 0 of 1 set done/)).toBeTruthy();
    expect(entryRows()).toHaveLength(1);
  });

  it("creates once when Save is tapped twice before the screen updates", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Nordic curl",
    );
    const save = button("Save and add to workout");
    await doubleTap(save);
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(customRows()).toHaveLength(1);
    expect(entryRows()).toHaveLength(1);
  });

  it("says so instead of adding when the workout was finished on another device", async () => {
    const router = await startWorkout();
    const search = await openPicker();
    // Another phone finished the workout; a pull wrote it here.
    mockSqliteDb
      ?.prepare("UPDATE workouts SET finished_at = ?")
      .run(new Date().toISOString());
    await fireEvent.changeText(search, "barbell squat");
    await fireEvent.press(await findButton(row("Barbell Squat")));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(alertSpy).toHaveBeenCalledWith(
      WORKOUT_FINISHED_TITLE,
      "It was finished on another device, so nothing was added.",
    );
    expect(entryRows()).toHaveLength(0);
    expect(await findButton("Choose a workout")).toBeTruthy();
  });

  it("keeps the exercise but skips the add when Save and add meets a finished workout", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Nordic curl",
    );
    mockSqliteDb
      ?.prepare("UPDATE workouts SET finished_at = ?")
      .run(new Date().toISOString());
    await fireEvent.press(button("Save and add to workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(alertSpy).toHaveBeenCalledWith(
      WORKOUT_FINISHED_TITLE,
      'Saved "Nordic curl". The workout was finished on another device, so it wasn\'t added.',
    );
    expect(customRows()).toEqual([
      expect.objectContaining({ name: "Nordic curl" }),
    ]);
    expect(entryRows()).toHaveLength(0);
  });

  it("doesn't offer to unarchive another exercise while editing one", async () => {
    const router = await startWorkout();
    await openPicker();
    for (const name of ["Farmer hold", "Suitcase carry"]) {
      await fireEvent.press(await findButton("New exercise"));
      await fireEvent.changeText(
        await screen.findByLabelText("Exercise name"),
        name,
      );
      await fireEvent.press(button("Save"));
      await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    }
    await fireEvent.press(await findButton("Mine, only my custom exercises"));
    await fireEvent.press(await findButton("Details for Farmer hold"));
    await fireEvent.press(await findButton("Archive"));
    await waitFor(() =>
      expect(customRows().find((r) => r.name === "Farmer hold")?.archived).toBe(
        1,
      ),
    );
    await act(() => expoRouter.back());

    // Rename the other one to the archived name.
    await fireEvent.press(await findButton("Details for Suitcase carry"));
    await fireEvent.press(await findButton("Edit"));
    await fireEvent.press(await findButton("Primary muscles: Forearms"));
    await fireEvent.changeText(
      screen.getByLabelText("Exercise name"),
      "Farmer hold",
    );
    await fireEvent.press(button("Save changes"));
    expect(
      await screen.findByText(
        'You already have an archived exercise called "Farmer hold".',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Unarchive/ })).toBeNull();
    // Still on the form, with the edit intact.
    expect(router.getPathname()).toBe("/exercises/edit");
    expect(selected("Primary muscles: Forearms")).toBe(true);
  });

  it("reads muscles, equipment and custom out on picker rows", async () => {
    await startWorkout();
    await openPicker();
    await fireEvent.press(button("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Nordic curl",
    );
    await fireEvent.press(button("Bodyweight"));
    await fireEvent.press(button("Primary muscles: Hamstrings"));
    await fireEvent.press(button("Save"));
    await fireEvent.press(await findButton("Mine, only my custom exercises"));
    expect(
      await findButton("Nordic curl, custom exercise, Hamstrings, Bodyweight"),
    ).toBeTruthy();
  });

  it("puts the bodyweight kinds under one chip, as three pictures", async () => {
    await startWorkout();
    await openPicker();
    await fireEvent.press(button("New exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Machine dip",
    );
    const card = (name: string) => screen.getByRole("radio", { name });
    expect(screen.queryByRole("radio", { name: "Help" })).toBeNull();
    await fireEvent.press(button("What you log: Bodyweight"));
    expect(card("Just you").props.accessibilityState.checked).toBe(true);
    await fireEvent.press(card("Help"));
    expect(card("Help").props.accessibilityState.checked).toBe(true);
    // The chip stays on, and a second tap keeps your card.
    expect(selected("What you log: Bodyweight")).toBe(true);
    await fireEvent.press(button("What you log: Bodyweight"));
    expect(card("Help").props.accessibilityState.checked).toBe(true);
    await fireEvent.press(button("Save"));
    await waitFor(() =>
      expect(customRows()).toEqual([
        expect.objectContaining({
          name: "Machine dip",
          kind: "assistedBodyweight",
        }),
      ]),
    );

    // Saved, so the other cards are off.
    await fireEvent.press(await findButton("Mine, only my custom exercises"));
    await fireEvent.press(await findButton("Details for Machine dip"));
    await fireEvent.press(await findButton("Edit"));
    await screen.findByLabelText("Exercise name");
    expect(card("Help").props.accessibilityState).toMatchObject({
      checked: true,
      disabled: false,
    });
    expect(card("Added").props.accessibilityState.disabled).toBe(true);
  });

  describe("old help that was typed as added weight", () => {
    const BAND_ID = libraryExerciseId("Band_Assisted_Pull-Up");
    const setId = (n: number): Uuid =>
      `0193c8a1-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;
    const at = (daysAgo: number) =>
      new Date(NOW - daysAgo * 24 * 3_600_000).toISOString();
    const workout = (n: number, kg: number): PullWorkout => ({
      id: `0193c8a1-0000-7000-8000-0000000002${String(n).padStart(2, "0")}`,
      ownerId: USER_ID,
      updatedAt: at(n),
      title: "Pull",
      notes: null,
      startedAt: at(n),
      finishedAt: at(n),
      routineId: null,
      source: "app",
      private: false,
      reactions: [],
      comments: [],
      entries: [
        {
          id: `0193c8a1-0000-7000-8000-0000000003${String(n).padStart(2, "0")}`,
          exerciseId: BAND_ID,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sets: [
            {
              id: setId(n),
              position: 0,
              type: "normal",
              weightG: kg * 1000,
              reps: 8,
              durationS: null,
              distanceM: null,
              rpe: null,
              completedAt: at(n),
              prKinds: [],
            },
          ],
        },
      ],
    });
    const weights = () =>
      mockSqliteDb
        ?.prepare("SELECT weight_g FROM sets ORDER BY id")
        .all()
        .map((r) => (r as { weight_g: number }).weight_g);
    const openExercise = async (...kg: number[]) => {
      jest.useFakeTimers({ now: NOW });
      net.state.workouts = kg.map((w, i) => workout(i + 1, w));
      const router = await renderRouter("./src/app", {
        initialUrl: `/exercises/${BAND_ID}`,
      });
      await screen.findByText("Band Assisted Pull-Up");
      await waitFor(() => expect(weights()).toHaveLength(kg.length));
      await act(() => jest.advanceTimersByTimeAsync(1_500));
      return router;
    };
    const box = (name: string) => screen.getByRole("checkbox", { name });
    const OF_20 = "20 kg × 8, becomes 20 kg\u00a0help × 8";
    const OF_30 = "30 kg × 8, becomes 30 kg\u00a0help × 8";

    it("changes only the sets you tick, and undoes it", async () => {
      const router = await openExercise(30, 20);
      await fireEvent.press(await findButton("Check sets"));
      await waitFor(() =>
        expect(router.getPathname()).toBe("/exercises/old-help"),
      );
      await screen.findByRole("checkbox", { name: OF_20 });
      // Nothing is ticked for you, so there's nothing to save yet.
      for (const name of [OF_20, OF_30])
        expect(box(name).props.accessibilityState.checked).toBe(false);
      expect(screen.queryByRole("button", { name: /^Change/ })).toBeNull();

      await fireEvent.press(box(OF_20));
      await fireEvent.press(button("Change 1 set to help"));
      await screen.findByText("1 set changed");
      expect(weights()).toEqual([30_000, -20_000]);
      expect(screen.queryByRole("checkbox", { name: OF_20 })).toBeNull();
      expect(box(OF_30)).toBeTruthy();
      await act(() => jest.advanceTimersByTimeAsync(3_000));
      expect(net.pushed).toContainEqual(
        expect.objectContaining({
          entity: "set",
          id: setId(2),
          fields: expect.objectContaining({ weightG: -20_000 }),
        }),
      );

      await fireEvent.press(button("Undo"));
      await screen.findByRole("checkbox", { name: OF_20 });
      expect(weights()).toEqual([30_000, 20_000]);
    });

    const routine = (n: number, name: string, kg: number[]): PullRoutine => ({
      id: `0193c8a1-0000-7000-8000-0000000004${String(n).padStart(2, "0")}`,
      ownerId: USER_ID,
      updatedAt: at(1),
      name,
      folderId: null,
      position: n,
      notes: null,
      exercises: [
        {
          exerciseId: BAND_ID,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sets: kg.map((w) => ({
            type: "normal",
            weightG: w * 1000,
            reps: 8,
            durationS: null,
            distanceM: null,
          })),
        },
      ],
      weekdays: [],
      rightSides: [],
    });
    const planned = () =>
      mockSqliteDb
        ?.prepare("SELECT exercises_json FROM routines ORDER BY id")
        .all()
        .map((r) =>
          (
            JSON.parse(String(r.exercises_json)) as PullRoutine["exercises"]
          ).flatMap((e) => e.sets.map((s) => s.weightG)),
        );
    /** The headers and rows of the screen, top to bottom. */
    const listed = () =>
      screen
        .getAllByText(/^Planned in|days ago$|^Yesterday$|^\d+ kg × 8$/)
        .map((x) => x.props.children);

    it("lists planned sets first, and changes and undoes both kinds", async () => {
      net.state.routines = [
        routine(1, "Pull", [20, 25]),
        routine(2, "Upper", [20]),
      ];
      const router = await openExercise(30, 20);
      await fireEvent.press(await findButton("Check sets"));
      await waitFor(() =>
        expect(router.getPathname()).toBe("/exercises/old-help"),
      );
      await screen.findByRole("checkbox", { name: OF_30 });
      expect(listed()).toEqual([
        "Planned in Pull",
        "20 kg × 8",
        "25 kg × 8",
        "Planned in Upper",
        "20 kg × 8",
        "Yesterday",
        "30 kg × 8",
        "2 days ago",
        "20 kg × 8",
      ]);
      const plannedBoxes = screen.getAllByRole("checkbox", {
        name: `Planned, ${OF_20}`,
      });
      expect(plannedBoxes).toHaveLength(2);
      for (const x of screen.getAllByRole("checkbox"))
        expect(x.props.accessibilityState.checked).toBe(false);

      await fireEvent.press(button("Tick all sets"));
      button("Change 5 sets to help");
      await fireEvent.press(button("Untick all sets"));
      expect(screen.queryByRole("button", { name: /^Change/ })).toBeNull();

      const [first] = screen.getAllByRole("checkbox", {
        name: `Planned, ${OF_20}`,
      });
      if (!first) throw new Error("expected a planned set");
      await fireEvent.press(first);
      await fireEvent.press(box(OF_20));
      await fireEvent.press(button("Change 2 sets to help"));
      await screen.findByText("2 sets changed");
      expect(planned()).toEqual([[-20_000, 25_000], [20_000]]);
      expect(weights()).toEqual([30_000, -20_000]);
      await act(() => jest.advanceTimersByTimeAsync(3_000));
      expect(net.pushed).toContainEqual(
        expect.objectContaining({
          entity: "routine",
          id: net.state.routines[0]?.id,
          fields: { exercises: routine(1, "Pull", [-20, 25]).exercises },
        }),
      );

      await fireEvent.press(button("Undo"));
      await screen.findByRole("checkbox", { name: OF_20 });
      expect(planned()).toEqual([[20_000, 25_000], [20_000]]);
      expect(weights()).toEqual([30_000, 20_000]);
    });

    it("offers a check when only a routine has added weight", async () => {
      net.state.routines = [routine(1, "Pull", [20])];
      await openExercise();
      // The question fits sets you haven't done yet.
      expect(
        await screen.findByText(
          "Some sets say added weight. Is that help from a band or machine?",
        ),
      ).toBeTruthy();
      await fireEvent.press(await findButton("Don't ask again"));
      await fireEvent.press(await findButton("Check sets for help"));
      await fireEvent.press(
        await screen.findByRole("checkbox", { name: `Planned, ${OF_20}` }),
      );
      await fireEvent.press(button("Change 1 set to help"));
      await screen.findByText("1 set changed");
      expect(planned()).toEqual([[-20_000]]);
      await act(() => expoRouter.back());
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Check sets for help" }),
        ).toBeNull(),
      );
    });

    it("asks no more once you close it, and keeps a way back", async () => {
      const router = await openExercise(20);
      await fireEvent.press(await findButton("Don't ask again"));
      const back = await findButton("Check sets for help");
      expect(screen.queryByRole("button", { name: "Check sets" })).toBeNull();
      expect(weights()).toEqual([20_000]);
      await fireEvent.press(back);
      await waitFor(() =>
        expect(router.getPathname()).toBe("/exercises/old-help"),
      );
      await act(() => expoRouter.back());
      await findButton("Check sets for help");
      expect(screen.queryByRole("button", { name: "Check sets" })).toBeNull();
    });

    it("offers nothing when every set is help already", async () => {
      await openExercise(-20);
      expect(screen.queryByRole("button", { name: /^Check/ })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Don't ask again" }),
      ).toBeNull();
    });
  });
});
