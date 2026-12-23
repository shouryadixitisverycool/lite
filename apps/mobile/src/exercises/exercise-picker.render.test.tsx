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
import { AccessibilityInfo, AppState } from "react-native";
import { WORKOUT_FINISHED_TITLE } from "@/exercises/alerts";
import { exerciseA11yLabel } from "@/exercises/logic";
import { tell } from "@/iron/sheet";
import { setSession } from "@/workout/session";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;

// When set, the exercise list can't read, so a test can see it say so.
let mockFailCatalog = false;

jest.mock("@/exercises/data", () => {
  const actual =
    jest.requireActual<typeof import("@/exercises/data")>("@/exercises/data");
  return {
    ...actual,
    readExerciseCatalog: async (
      ...args: Parameters<typeof actual.readExerciseCatalog>
    ) => {
      if (mockFailCatalog) throw new Error("disk I/O error");
      return actual.readExerciseCatalog(...args);
    },
  };
});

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

// The app's own message still shows. This only counts them.
jest.mock("@/iron/sheet", () => {
  const actual =
    jest.requireActual<typeof import("@/iron/sheet")>("@/iron/sheet");
  return { ...actual, tell: jest.fn(actual.tell) };
});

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
  const state = { customExercises: [] as PullCustomExercise[] };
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
          workouts: [],
          customExercises: state.customExercises,
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          reactions: [],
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
      "SELECT id, name, kind, equipment, primary_muscles_json, secondary_muscles_json, archived FROM custom_exercises",
    )
    .all() as {
    id: string;
    name: string;
    kind: string;
    equipment: string | null;
    primary_muscles_json: string;
    secondary_muscles_json: string;
    archived: number;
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
/** What the picker lists, top to bottom, as a screen reader reads it. */
const listed = () =>
  screen
    .getAllByRole("button")
    .filter((b) => b.props.accessibilityHint === "Adds it to the workout")
    .map((b) => b.props.accessibilityLabel as string);

describe("exercise picker and custom exercises", () => {
  let consoleErrors: string[] = [];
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
    jest.mocked(tell).mockClear();
    // It outlives the screen, so a rest from the last test would still run.
    setSession({ parked: false, rest: null, running: null });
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
    await fireEvent.press(await findButton("Start empty workout"));
    // The big plus of a workout with nothing in it.
    expect(await screen.findByText("Exercise")).toBeTruthy();
    return router;
  }

  async function openPicker() {
    // An empty workout has two: the small plus at the top and the big one.
    const [add] = screen.getAllByRole("button", { name: "Add exercise" });
    if (!add) throw new Error("no way to add an exercise");
    await fireEvent.press(add);
    return screen.findByLabelText("Search exercises");
  }

  it.each([
    ["/", "Couldn't load your workout", "Start empty workout"],
    ["/exercises", "Couldn't load exercises", "New custom exercise"],
  ])(
    "offers another go when %s can't read the exercises",
    async (url, title, then) => {
      jest.useFakeTimers({ now: NOW });
      mockFailCatalog = true;
      try {
        await renderRouter("./src/app", { initialUrl: url });
        expect(await screen.findByText(title)).toBeTruthy();
      } finally {
        mockFailCatalog = false;
      }
      await fireEvent.press(button("Try again"));
      expect(await screen.findByRole("button", { name: then })).toBeTruthy();
      expect(screen.queryByText(title)).toBeNull();
    },
  );

  it("searches, filters, shows instructions, adds a library exercise and remembers it as recent", async () => {
    const router = await startWorkout();
    const search = await openPicker();
    expect(router.getPathname()).toBe("/exercises");
    expect(screen.getByRole("header", { name: "A–Z" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Recent" })).toBeNull();

    // Partial and multi-token queries.
    await fireEvent.changeText(search, "bench");
    const all = mergeExerciseCatalog([]);
    const benches = searchExercises(all, { query: "bench" });
    await waitFor(() => {
      const names = listed();
      expect(names.length).toBeGreaterThan(5);
      expect(names).toEqual(
        benches.slice(0, names.length).map(exerciseA11yLabel),
      );
    });
    await fireEvent.changeText(search, "pull up");
    expect(await findButton("Pullups, Lats, Bodyweight")).toBeTruthy();

    // Muscle and equipment filters stack with the query.
    await fireEvent.changeText(search, "bench");
    await fireEvent.press(button("Muscle: Any"));
    await fireEvent.press(button("Chest"));
    expect(button("Muscle: Chest")).toBeTruthy();
    await fireEvent.press(button("Barbell"));
    const filtered = searchExercises(all, {
      query: "bench",
      muscle: "chest",
      equipment: "barbell",
    });
    expect(button("Barbell")).toBeSelected();
    expect(filtered.length).toBeLessThan(benches.length);
    await waitFor(() => {
      const names = listed();
      expect(names.length).toBeGreaterThan(5);
      expect(names).toEqual(
        filtered.slice(0, names.length).map(exerciseA11yLabel),
      );
    });
    expect(await findButton(row(BENCH.name))).toBeTruthy();

    // ⓘ opens details without adding anything.
    await fireEvent.press(button(`Details for ${BENCH.name}`));
    await fireEvent.press(await findButton("How to do it"));
    expect(screen.getByText(BENCH.instructions[0] ?? "")).toBeTruthy();
    // Taps above the drawer. iOS screen readers can't reach that, so it counts as hidden.
    await fireEvent.press(
      screen.getByRole("button", {
        name: "Close",
        includeHiddenElements: true,
      }),
    );
    expect(
      screen.getByLabelText(
        `Primary muscles: ${BENCH.primaryMuscles.map(muscleLabel).join("\u2003")}`,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(entryRows()).toHaveLength(0);

    await fireEvent.press(button("Add to workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton(BENCH.name)).toBeTruthy();
    expect(entryRows()).toHaveLength(1);

    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
    // Plates go on in pairs, so equipment resolved.
    await fireEvent.press(button("Add 20 kg each side"));
    // Never done before, so it has no reps yet, and none can't be logged.
    await fireEvent.press(button("Set 1 done"));
    expect(announce).toHaveBeenCalledWith("Set the reps first");
    expect(screen.queryByRole("button", { name: "Set 1 not done" })).toBeNull();
    await fireEvent.press(button("One rep more"));
    await fireEvent.press(button("Set 1 done"));
    expect(await findButton("Set 1 not done")).toBeTruthy();
    await fireEvent.press(button("Workout options"));
    expect(await screen.findByLabelText("1 of 1 sets done")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", {
        name: "Close",
        includeHiddenElements: true,
      }),
    );

    // The next time the picker opens, the exercise is in Recent.
    await openPicker();
    expect(await screen.findByRole("header", { name: "Recent" })).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: row(BENCH.name) }),
    ).toHaveLength(1);
    expect(tell).not.toHaveBeenCalled();
  });

  it("goes to the exercise you add once the one before it is done", async () => {
    await startWorkout();
    const add = async (name: string) => {
      await fireEvent.changeText(await openPicker(), name);
      await fireEvent.press(await findButton(row(name)));
      expect(await screen.findByRole("tab", { name })).toBeSelected();
      expect(button("Set 1 done")).toBeTruthy();
    };
    await add(BENCH.name);
    await fireEvent.press(button("One rep more"));
    await fireEvent.press(button("Set 1 done"));
    await findButton("Set 1 not done");
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    await add("Barbell Squat");
  });

  it("creates a custom exercise from a search, adds it, edits it, archives and unarchives it", async () => {
    const router = await startWorkout();
    const search = await openPicker();

    await fireEvent.changeText(search, "Nordic curl");
    expect(await screen.findByText('No "Nordic curl"')).toBeTruthy();
    await fireEvent.press(button('Create "Nordic curl"'));
    expect(router.getPathname()).toBe("/exercises/edit");
    expect(screen.getByLabelText("Exercise name").props.value).toBe(
      "Nordic curl",
    );

    // Kind is chosen once. A muscle pressed once is a main one, twice a helper.
    await fireEvent.press(button("Bodyweight Reps"));
    expect(button("Bodyweight Reps")).toBeSelected();
    await fireEvent.press(button("Bodyweight"));
    await fireEvent.press(button("Hamstrings, not used"));
    expect(button("Hamstrings, primary")).toBeSelected();
    await fireEvent.press(button("Glutes, not used"));
    await fireEvent.press(button("Glutes, primary"));
    expect(button("Glutes, secondary")).toBeSelected();
    await fireEvent.press(button("Save and add to workout"));

    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton("Nordic curl")).toBeTruthy();
    expect(entryRows()).toHaveLength(1);
    // Bodyweight hangs plates from a belt, one at a time, so equipment resolved.
    expect(button("Add 20 kg")).toBeTruthy();
    expect(customRows()).toEqual([
      expect.objectContaining({
        name: "Nordic curl",
        kind: "repsOnly",
        equipment: "bodyweight",
        primary_muscles_json: JSON.stringify(["hamstrings"]),
        secondary_muscles_json: JSON.stringify(["glutes"]),
        archived: 0,
      }),
    ]);
    // It syncs, so friends can see its name.
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(net.pushed.map((op) => op.entity)).toContain("customExercise");

    // Tapping the name in the workout opens its details.
    await fireEvent.press(button("Nordic curl"));
    expect(await screen.findByText(/\bCustom$/)).toBeTruthy();
    expect(screen.getByLabelText("Primary muscles: Hamstrings")).toBeTruthy();
    expect(screen.getByLabelText("Secondary muscles: Glutes")).toBeTruthy();
    await fireEvent.press(button("Edit"));
    expect(await screen.findByLabelText("Exercise name")).toBeTruthy();
    // Kind can't change after creation.
    expect(button("Weight & Reps")).toBeDisabled();
    await fireEvent.changeText(
      screen.getByLabelText("Exercise name"),
      "Nordic drop",
    );
    // Pressing the chosen equipment again leaves none.
    await fireEvent.press(button("Bodyweight"));
    expect(button("Bodyweight")).not.toBeSelected();
    await fireEvent.press(button("Save changes"));
    expect(
      await screen.findByRole("header", { name: "Nordic drop" }),
    ).toBeTruthy();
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
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    const again = await openPicker();
    await fireEvent.changeText(again, "nordic");
    expect(await screen.findByText('No "nordic"')).toBeTruthy();
    expect(listed()).toEqual([]);
    await fireEvent.changeText(again, "");
    await fireEvent.press(button("Only my custom exercises"));
    expect(
      await screen.findByRole("header", { name: "Archived" }),
    ).toBeTruthy();
    // It's the only one, and it isn't offered for adding.
    expect(listed()).toEqual([]);

    // Tapping an archived one opens details instead of adding it.
    await fireEvent.press(button(row("Nordic drop")));
    await fireEvent.press(await findButton("Unarchive"));
    expect(await findButton("Archive")).toBeTruthy();
    expect(customRows()[0]?.archived).toBe(0);
    expect(tell).not.toHaveBeenCalled();
  });

  it("won't save a duplicate name and offers to unarchive the archived one", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New custom exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Farmer hold",
    );
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    expect(customRows()).toHaveLength(1);

    // Archive it from its details.
    await fireEvent.press(await findButton("Only my custom exercises"));
    await fireEvent.press(await findButton("Details for Farmer hold"));
    await fireEvent.press(await findButton("Archive"));
    await waitFor(() => expect(customRows()[0]?.archived).toBe(1));
    await act(() => expoRouter.back());

    // The same name again, in other case and spacing.
    await fireEvent.press(await findButton("New custom exercise"));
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
    await fireEvent.press(button("New custom exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Zercher carry",
    );
    await fireEvent.press(button("Barbell"));
    await fireEvent.press(button("Quadriceps, not used"));
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    const [row] = customRows();
    if (!row) throw new Error("not created");

    // Open the form on the exercise as it is now.
    await fireEvent.press(await findButton("Only my custom exercises"));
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
    expect(tell).not.toHaveBeenCalled();
  });
  it("adds once when Add to workout is tapped twice before the screen updates", async () => {
    const router = await startWorkout();
    const search = await openPicker();
    await fireEvent.changeText(search, "bench press medium");
    await fireEvent.press(await findButton(`Details for ${BENCH.name}`));
    const add = await findButton("Add to workout");
    await doubleTap(add);
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton(BENCH.name)).toBeTruthy();
    expect(entryRows()).toHaveLength(1);
  });

  it("creates once when Save is tapped twice before the screen updates", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New custom exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Nordic curl",
    );
    const save = button("Save and add to workout");
    await doubleTap(save);
    await waitFor(() => expect(router.getPathname()).toBe("/"));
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
    expect(
      screen.getByRole("alert", {
        name: `${WORKOUT_FINISHED_TITLE}. It was finished on another device, so nothing was added.`,
      }),
    ).toBeTruthy();
    expect(entryRows()).toHaveLength(0);
    expect(await findButton("Start empty workout")).toBeTruthy();
  });

  it("keeps the exercise but skips the add when Save and add meets a finished workout", async () => {
    const router = await startWorkout();
    await openPicker();
    await fireEvent.press(button("New custom exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Nordic curl",
    );
    mockSqliteDb
      ?.prepare("UPDATE workouts SET finished_at = ?")
      .run(new Date().toISOString());
    await fireEvent.press(button("Save and add to workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(
      screen.getByRole("alert", {
        name: `${WORKOUT_FINISHED_TITLE}. Saved "Nordic curl". The workout was finished on another device, so it wasn't added.`,
      }),
    ).toBeTruthy();
    expect(customRows()).toEqual([
      expect.objectContaining({ name: "Nordic curl" }),
    ]);
    expect(entryRows()).toHaveLength(0);
  });

  it("doesn't offer to unarchive another exercise while editing one", async () => {
    const router = await startWorkout();
    await openPicker();
    for (const name of ["Farmer hold", "Suitcase carry"]) {
      await fireEvent.press(await findButton("New custom exercise"));
      await fireEvent.changeText(
        await screen.findByLabelText("Exercise name"),
        name,
      );
      await fireEvent.press(button("Save"));
      await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    }
    await fireEvent.press(await findButton("Only my custom exercises"));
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
    await fireEvent.press(await findButton("Forearms, not used"));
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
    expect(button("Forearms, primary")).toBeSelected();
  });

  it("reads muscles, equipment and custom out on picker rows", async () => {
    await startWorkout();
    await openPicker();
    await fireEvent.press(button("New custom exercise"));
    await fireEvent.changeText(
      await screen.findByLabelText("Exercise name"),
      "Nordic curl",
    );
    await fireEvent.press(button("Bodyweight"));
    await fireEvent.press(button("Hamstrings, not used"));
    await fireEvent.press(button("Save"));
    await fireEvent.press(await findButton("Only my custom exercises"));
    expect(
      await findButton("Nordic curl, custom exercise, Hamstrings, Bodyweight"),
    ).toBeTruthy();
  });
});
