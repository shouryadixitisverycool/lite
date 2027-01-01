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
  LIBRARY_EXERCISES,
  type LiveSocket,
  PROTOCOL_VERSION,
  type PullResponse,
  type PullRoutine,
  type PullRoutineFolder,
  type PushRequest,
  type PushResponse,
  type RoutineExerciseTemplate,
  type Uuid,
  type Weekday,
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
import {
  AccessibilityInfo,
  Alert,
  AppState,
  type AppStateStatus,
  DeviceEventEmitter,
  Dimensions,
  Keyboard,
  ScrollView,
  StyleSheet,
  TextInput,
} from "react-native";
import { createGestureController } from "react-native-gesture-handler/jest-utils";
import { changeAppearance } from "@/ui/appearance";

import { answerSheet, askedOnSheet } from "@/ui/confirm-sheet.testing";
import { Haptic } from "@/ui/haptic";
import { PALETTES } from "@/ui/palettes";
import { themeFaults } from "@/ui/theme-check";
import { DEFAULT_APPEARANCE } from "@/ui/themes";
import { movesOf, moveTo } from "@/workout/order.testing";

// When set, the routine reads fail, so a test can see the error states.
let mockFailRoutineReads = false;

jest.mock("@lite/core", () => {
  const actual = jest.requireActual<typeof import("@lite/core")>("@lite/core");
  const failing =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (mockFailRoutineReads) throw new Error("disk I/O error");
      return fn(...args);
    };
  return {
    ...actual,
    readRoutines: failing(actual.readRoutines),
    readRoutine: failing(actual.readRoutine),
  };
});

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
    getItemSync: (key: string) => mockKvStore.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      mockKvStore.set(key, value);
    },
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

jest.mock("@/ui/system-colors", () => ({
  readSystemColors: () => require("@/ui/wallpaper-colors").WALLPAPER,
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

// Monday noon in the local time zone, wherever the tests run.
const NOW = new Date(2026, 5, 15, 12).getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const SERVER_URL = "https://lite.example.test";
const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const PPL: Uuid = "0193c8a1-0000-7000-8000-0000000000f1";
const EMPTY_FOLDER: Uuid = "0193c8a1-0000-7000-8000-0000000000f2";
const PUSH: Uuid = "0193c8a1-0000-7000-8000-0000000000a1";
const PULL: Uuid = "0193c8a1-0000-7000-8000-0000000000a2";
const TRAVEL: Uuid = "0193c8a1-0000-7000-8000-0000000000a3";

const exerciseId = (name: string) => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise ${name}`);
  return e.id;
};
const BENCH = "Barbell Bench Press - Medium Grip";
const DB_BENCH = "Dumbbell Bench Press";
const ROW = "Bent Over Barbell Row";
const SQUAT = "Barbell Squat";

const planned = (
  name: string,
  sets: [number | null, number | null][],
  over: Partial<RoutineExerciseTemplate> = {},
): RoutineExerciseTemplate => ({
  exerciseId: exerciseId(name),
  supersetGroup: null,
  restSeconds: null,
  notes: null,
  sets: sets.map(([kg, reps]) => ({
    type: "normal",
    weightG: kg === null ? null : kg * 1000,
    reps,
    durationS: null,
    distanceM: null,
  })),
  ...over,
});

function seededRows() {
  const routineFolders: PullRoutineFolder[] = [
    { id: PPL, ownerId: USER_ID, updatedAt: ago(60), name: "PPL", position: 0 },
    {
      id: EMPTY_FOLDER,
      ownerId: USER_ID,
      updatedAt: ago(60),
      name: "Accessories",
      position: 1,
    },
  ];
  const routines: PullRoutine[] = [
    {
      id: PUSH,
      ownerId: USER_ID,
      updatedAt: ago(50),
      name: "Push",
      folderId: PPL,
      position: 0,
      notes: "Heavy first.\nThen accessories.",
      exercises: [
        planned(BENCH, [
          [60, 8],
          [60, 8],
          [60, 8],
        ]),
        planned(DB_BENCH, [
          [22.5, 10],
          [22.5, 10],
        ]),
      ],
    },
    {
      id: PULL,
      ownerId: USER_ID,
      updatedAt: ago(50),
      name: "Pull",
      folderId: PPL,
      position: 1,
      notes: null,
      exercises: [planned(ROW, [[60, 8]])],
    },
    {
      id: TRAVEL,
      ownerId: USER_ID,
      updatedAt: ago(50),
      name: "Travel",
      folderId: null,
      position: 0,
      notes: null,
      exercises: [planned(SQUAT, [[null, 12]])],
    },
  ];
  return { routineFolders, routines };
}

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

/**
 * A server that accepts every push and applies routine and folder ops to the
 * rows it holds, so later pulls agree with what the app wrote.
 */
function installFakeServer() {
  let rev = 0;
  sockets.length = 0;
  const unhandled: string[] = [];
  const pushed: PushRequest["ops"] = [];
  const deleted: PullResponse["deleted"] = [];
  const state = {
    routines: [] as PullRoutine[],
    routineFolders: [] as PullRoutineFolder[],
  };
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const json = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });
  const apply = <T extends { id: Uuid }>(
    rows: T[],
    op: PushRequest["ops"][number],
  ): T[] => {
    if (op.kind === "delete") return rows.filter((r) => r.id !== op.id);
    const at = new Date().toISOString();
    const found = rows.some((r) => r.id === op.id);
    if (found)
      return rows.map((r) =>
        r.id === op.id ? { ...r, ...op.fields, updatedAt: at } : r,
      );
    return [
      ...rows,
      {
        id: op.id,
        ownerId: USER_ID,
        updatedAt: at,
        ...op.fields,
      } as unknown as T,
    ];
  };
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
        for (const op of req.ops) {
          if (op.entity === "routine")
            state.routines = apply(state.routines, op);
          if (op.entity === "routineFolder")
            state.routineFolders = apply(state.routineFolders, op);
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
          customExercises: [],
          routines: state.routines,
          routineFolders: state.routineFolders,
          bodyWeights: [],
          people: [],
          deleted,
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
    /** Rows another device deleted, for the next pull. */
    deleted,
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

interface RoutineRow {
  id: string;
  name: string;
  folder_id: string | null;
  notes: string | null;
  exercises_json: string;
}
const routineRows = () =>
  (mockSqliteDb
    ?.prepare(
      "SELECT id, name, folder_id, notes, exercises_json FROM routines ORDER BY folder_id, position, id",
    )
    .all() ?? []) as unknown as RoutineRow[];
const routineRow = (name: string) => {
  const r = routineRows().find((x) => x.name === name);
  if (!r) throw new Error(`no routine row ${name}`);
  return {
    ...r,
    exercises: JSON.parse(r.exercises_json) as RoutineExerciseTemplate[],
  };
};
const rightSides = (name: string) => {
  const row = mockSqliteDb
    ?.prepare("SELECT right_sides_json FROM routines WHERE name = ?")
    .get(name) as { right_sides_json: string };
  return JSON.parse(row.right_sides_json);
};
const folderRows = () =>
  (mockSqliteDb
    ?.prepare("SELECT id, name FROM routine_folders ORDER BY position, id")
    .all() ?? []) as { id: string; name: string }[];
const openWorkouts = () =>
  (mockSqliteDb
    ?.prepare(
      "SELECT id, title, routine_id FROM workouts WHERE finished_at IS NULL",
    )
    .all() ?? []) as { id: string; title: string; routine_id: string | null }[];
const plannedSets = (workoutId: string) =>
  (mockSqliteDb
    ?.prepare(
      "SELECT weight_g, reps, completed_at FROM sets WHERE workout_id = ? ORDER BY entry_id, position",
    )
    .all(workoutId) ?? []) as {
    weight_g: number | null;
    reps: number | null;
    completed_at: string | null;
  }[];

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const findButton = (name: string | RegExp) =>
  screen.findByRole("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
/** The bar's container isn't an accessibility element, so look for its tabs. */
const tabBarShown = () => screen.queryAllByRole("tab").length === 4;
const tabSelected = (name: string) =>
  tab(name).props.accessibilityState?.selected === true;
/** A picker row: its label starts with the name, then muscles and equipment. */
const pickerRow = (name: string) =>
  new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `);
/**
 * Two taps that land before React re-renders, so both run the handler the
 * first render made (see exercise-picker.render.test.tsx).
 */
const doubleTap = (element: ReturnType<typeof button>) =>
  act(async () => {
    const click = element.props.onClick as (e: unknown) => void;
    click({ nativeEvent: {} });
    click({ nativeEvent: {} });
  });
/** Lets queued sync pushes and pulls run. */
const settle = () => act(() => jest.advanceTimersByTimeAsync(2_000));

describe("routines, folders and the tab bar", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;
  const appStateListeners = new Set<(s: AppStateStatus) => void>();

  beforeEach(() => {
    mockFailRoutineReads = false;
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
    appStateListeners.clear();
    jest.spyOn(AppState, "addEventListener").mockImplementation(((
      type: string,
      listener: (s: AppStateStatus) => void,
    ) => {
      if (type === "change") appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    }) as unknown as typeof AppState.addEventListener);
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

  /** Opens the app with the seeded folders and routines already on the server. */
  async function openRoutines({
    seeded = true,
    rows = seededRows(),
  }: {
    seeded?: boolean;
    rows?: ReturnType<typeof seededRows>;
  } = {}) {
    if (seeded) Object.assign(net.state, rows);
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await findButton("Choose a workout");
    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    if (seeded) await findButton(/^Push, /);
    else await screen.findByText("Plan your first routine");
    return router;
  }

  it("shows the tab bar on the four tabs, swaps tabs without stacking them, and hides it on pushed screens", async () => {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await findButton("Choose a workout");
    expect(tabBarShown()).toBe(true);
    expect(tabSelected("Workout")).toBe(true);
    expect(tabSelected("Routines")).toBe(false);

    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(tabSelected("Routines")).toBe(true);
    expect(await screen.findByText("Plan your first routine")).toBeTruthy();
    // Home stays underneath, so back goes there.
    expect(expoRouter.canGoBack()).toBe(true);

    await fireEvent.press(tab("Friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(tabSelected("Friends")).toBe(true);
    expect(await screen.findByText("Train with a friend")).toBeTruthy();
    // Friends replaced Routines rather than stacking on it: back is home.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(expoRouter.canGoBack()).toBe(false);
    await fireEvent.press(tab("Friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));

    // Tapping the selected tab does nothing.
    await fireEvent.press(tab("Friends"));
    expect(router.getPathname()).toBe("/friends");

    await fireEvent.press(tab("Workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton("Choose a workout")).toBeTruthy();

    // A pushed screen hides the bar; going back shows it again.
    await act(() => expoRouter.push("/exercises"));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(tabBarShown()).toBe(true);

    await fireEvent.press(tab("Routines"));
    await fireEvent.press(await findButton("New routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(tabBarShown()).toBe(true);

    // Settings loads devices from the server, which this fake doesn't serve,
    // so check the tab asks for its path rather than opening it.
    const replace = jest
      .spyOn(expoRouter, "replace")
      .mockImplementation(() => {});
    await fireEvent.press(tab("Settings"));
    expect(replace).toHaveBeenCalledWith("/settings");
  });

  it("shows each routine's days, with today's marked, and moves on at midnight and on return", async () => {
    const rows = seededRows();
    const days: Record<Uuid, Weekday[]> = {
      [PUSH]: [1, 4],
      [PULL]: [2],
      [TRAVEL]: [1, 2, 3, 4, 5, 6, 7],
    };
    Object.assign(net.state, {
      ...rows,
      routines: rows.routines.map((r) => ({ ...r, weekdays: days[r.id] })),
    });
    // A minute before Monday ends.
    const late = new Date(NOW).setHours(23, 59, 0, 0);
    jest.useFakeTimers({ now: late });
    await renderRouter("./src/app", { initialUrl: "/routines" });
    expect(
      await findButton("Push, Monday, Thursday, today, 2 exercises, 5 sets"),
    ).toBeTruthy();
    expect(button("Pull, Tuesday, 1 exercise, 1 set")).toBeTruthy();
    expect(button("Travel, Every day, today, 1 exercise, 1 set")).toBeTruthy();
    const hidden = { includeHiddenElements: true };
    const color = (text: string) =>
      StyleSheet.flatten(screen.getByText(text, hidden).props.style).color;
    const plain = color("Thu");
    // Pull's Tuesday is tomorrow, Push's Monday and Travel's every day are today.
    expect(color("Tue")).toBe(plain);
    expect(color("Mon")).not.toBe(plain);
    expect(color("Every day")).toBe(color("Mon"));

    await act(() => jest.advanceTimersByTimeAsync(61_000));
    expect(button("Push, Monday, Thursday, 2 exercises, 5 sets")).toBeTruthy();
    expect(button("Pull, Tuesday, today, 1 exercise, 1 set")).toBeTruthy();
    expect(color("Mon")).toBe(plain);
    expect(color("Tue")).not.toBe(plain);

    // Timers don't run in the background, so coming back on Thursday has to do it.
    jest.setSystemTime(late + 3 * 24 * 60 * 60_000);
    await act(async () => {
      for (const listener of [...appStateListeners]) listener("active");
    });
    expect(
      button("Push, Monday, Thursday, today, 2 exercises, 5 sets"),
    ).toBeTruthy();
  });

  describe("the accent Start", () => {
    /** Opens Routines at a time on Monday, with these days planned. */
    const openPlanned = async (
      days: Partial<Record<Uuid, Weekday[]>>,
      now = NOW,
    ) => {
      const rows = seededRows();
      Object.assign(net.state, {
        ...rows,
        routines: rows.routines.map((r) => ({
          ...r,
          weekdays: days[r.id] ?? [],
        })),
      });
      jest.useFakeTimers({ now });
      const router = await renderRouter("./src/app", {
        initialUrl: "/routines",
      });
      await findButton("Start Push");
      return router;
    };
    const look = (name: string) =>
      StyleSheet.flatten(button(`Start ${name}`).props.style);
    /**
     * The routines with an accent Start. The others have to be the outlined
     * button in light mode and the filled one in dark, all the same size.
     */
    const accented = (mode: "light" | "dark" = "light") => {
      const c = PALETTES.lite[mode];
      return ["Push", "Pull", "Travel"].filter((name) => {
        const s = look(name);
        const outline = Number(s.borderWidth ?? 0);
        expect(s.minHeight).toBe(56);
        expect(Number(s.paddingHorizontal) + outline).toBe(20);
        if (s.backgroundColor === c.accent) return true;
        if (mode === "dark") expect(s.backgroundColor).toBe(c.secondary);
        else expect([outline, s.borderColor]).toEqual([1.5, c.text]);
        return false;
      });
    };

    it("is on the one routine planned for today, at the size of the others", async () => {
      const router = await openPlanned({ [PUSH]: [1, 4], [PULL]: [2] });
      expect(accented()).toEqual(["Push"]);
      await act(async () =>
        changeAppearance({ ...DEFAULT_APPEARANCE, mode: "dark" }),
      );
      try {
        expect(accented("dark")).toEqual(["Push"]);
      } finally {
        await act(async () => changeAppearance(DEFAULT_APPEARANCE));
      }
      expect(await themeFaults()).toEqual([]);

      // The quieter one still starts its routine.
      await fireEvent.press(button("Start Pull"));
      await waitFor(() => expect(router.getPathname()).toBe("/workout"));
      await settle();
      expect(openWorkouts()).toMatchObject([{ routine_id: PULL }]);
    });

    it("is on both of two planned for today, in a folder or out of one", async () => {
      await openPlanned({ [PUSH]: [1], [PULL]: [2], [TRAVEL]: [1] });
      expect(accented()).toEqual(["Push", "Travel"]);
    });

    it("is on none when nothing is planned for today", async () => {
      await openPlanned({ [PULL]: [2] });
      expect(accented()).toEqual([]);
      expect(await themeFaults()).toEqual([]);
    });

    it("moves on at midnight and when the app comes back", async () => {
      const late = new Date(NOW).setHours(23, 59, 0, 0);
      await openPlanned({ [PUSH]: [1], [PULL]: [2], [TRAVEL]: [4] }, late);
      expect(accented()).toEqual(["Push"]);
      await act(() => jest.advanceTimersByTimeAsync(61_000));
      expect(accented()).toEqual(["Pull"]);

      jest.setSystemTime(late + 3 * 24 * 60 * 60_000);
      await act(async () => {
        for (const listener of [...appStateListeners]) listener("active");
      });
      expect(accented()).toEqual(["Travel"]);
    });
  });

  it("plans days in the editor, and sends them on their own", async () => {
    const router = await openRoutines();
    const tick = jest.spyOn(Haptic, "tick");
    const day = (name: string) => screen.getByRole("checkbox", { name });
    const on = () =>
      screen
        .getAllByRole("checkbox")
        .filter((d) => d.props.accessibilityState?.checked)
        .map((d) => d.props.accessibilityLabel);
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    expect(
      screen
        .getAllByRole("checkbox")
        .map((d) => d.props.accessibilityLabel as string),
    ).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);
    expect(on()).toEqual([]);

    // On and off again is no change, so leaving asks nothing.
    await fireEvent.press(day("Friday"));
    await fireEvent.press(day("Friday"));
    expect(tick).toHaveBeenCalledTimes(2);
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(alertSpy).not.toHaveBeenCalled();

    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    // Both land before a re-render, and both count.
    const [thursday, monday] = [day("Thursday"), day("Monday")];
    await act(async () => {
      for (const d of [thursday, monday])
        (d.props.onClick as (e: unknown) => void)({ nativeEvent: {} });
    });
    expect(on()).toEqual(["Monday", "Thursday"]);
    await settle();
    net.pushed.length = 0;
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(
      await findButton("Push, Monday, Thursday, today, 2 exercises, 5 sets"),
    ).toBeTruthy();
    await settle();
    expect(net.pushed).toMatchObject([
      { entity: "routine", id: PUSH, fields: { weekdays: [1, 4] } },
    ]);

    // A copy keeps them.
    await fireEvent.press(button("More for Push"));
    await fireEvent.press(await findButton("Duplicate Push"));
    expect(
      await screen.findAllByRole("button", {
        name: /^Push.*, Monday, Thursday, today, /,
      }),
    ).toHaveLength(2);

    // Clearing them all makes it unscheduled again.
    await fireEvent.press(
      button("Push, Monday, Thursday, today, 2 exercises, 5 sets"),
    );
    await screen.findByLabelText("Routine name");
    expect(on()).toEqual(["Monday", "Thursday"]);
    await fireEvent.press(day("Monday"));
    await fireEvent.press(day("Thursday"));
    await fireEvent.press(button("Save"));
    expect(await findButton("Push, 2 exercises, 5 sets")).toBeTruthy();
  });

  it("creates a routine with its days", async () => {
    const router = await openRoutines({ seeded: false });
    await fireEvent.press(button("New routine"));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Legs",
    );
    await fireEvent.press(screen.getByRole("checkbox", { name: "Sunday" }));
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await findButton("Legs, Sunday, 0 exercises, 0 sets")).toBeTruthy();
  });

  it("starts today's routine from Home, and hides it while a workout runs", async () => {
    const rows = seededRows();
    Object.assign(net.state, {
      ...rows,
      routines: rows.routines.map((r) => ({
        ...r,
        weekdays: r.id === PUSH ? [1] : r.id === PULL ? [2] : [],
      })),
    });
    const late = new Date(NOW).setHours(23, 58, 0, 0);
    jest.useFakeTimers({ now: late });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    // One Start, with the routine's name over its lifts.
    expect(
      await screen.findAllByRole("button", { name: "Start Push" }),
    ).toHaveLength(1);
    expect(screen.getByRole("header", { name: "Push" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start Pull" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start Travel" })).toBeNull();

    // Tuesday's takes over at midnight.
    await act(() => jest.advanceTimersByTimeAsync(121_000));
    expect(screen.queryByRole("button", { name: "Start Push" })).toBeNull();

    // A second tap before the first has saved does nothing.
    const start = screen.getByRole("button", { name: "Start Pull" });
    await act(async () => {
      for (let i = 0; i < 3; i++)
        (start.props.onClick as ((e: unknown) => void) | undefined)?.({
          nativeEvent: {},
        });
    });
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    await settle();
    expect(openWorkouts()).toMatchObject([{ title: "Pull", routine_id: PULL }]);
    expect(alertSpy).not.toHaveBeenCalled();

    // The workout opened on top of Home.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await screen.findByText("Training now")).toBeTruthy();
    expect(expoRouter.canGoBack()).toBe(false);
    expect(screen.queryByRole("button", { name: "Start Pull" })).toBeNull();
  });

  it("starts any routine from the drawer on Home, and one made just before", async () => {
    Object.assign(net.state, seededRows());
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await fireEvent.press(await findButton("Choose a workout"));
    for (const name of ["Push", "Pull", "Travel", "Empty workout"])
      expect(button(name)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New routine" })).toBeNull();
    await fireEvent.press(button("Close"));

    await fireEvent.press(tab("Routines"));
    await fireEvent.press(await findButton("More for Pull"));
    await fireEvent.press(button("Duplicate Pull"));
    await settle();
    await fireEvent.press(tab("Workout"));
    await fireEvent.press(await findButton("Choose a workout"));
    await fireEvent.press(await findButton("Pull (Copy)"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(openWorkouts()).toMatchObject([{ title: "Pull (Copy)" }]);
  });

  it("lists pulled folders and routines with previews and counts, and folds a folder away", async () => {
    await openRoutines();
    // Folder headers with their counts, then unfiled routines.
    expect(button("PPL folder, 2 routines")).toBeTruthy();
    expect(button("Accessories folder, 0 routines")).toBeTruthy();
    expect(screen.getByText("My routines 1")).toBeTruthy();
    expect(button("Push, 2 exercises, 5 sets")).toBeTruthy();
    expect(screen.getByText(`${BENCH}, ${DB_BENCH}`)).toBeTruthy();
    // Only the first line of notes previews.
    expect(screen.getByText("Heavy first.")).toBeTruthy();
    expect(button("Pull, 1 exercise, 1 set")).toBeTruthy();
    expect(button("Travel, 1 exercise, 1 set")).toBeTruthy();
    expect(button("New routine in Accessories")).toBeTruthy();

    await fireEvent.press(button("PPL folder, 2 routines"));
    expect(screen.queryByRole("button", { name: /^Push, / })).toBeNull();
    expect(
      button("PPL folder, 2 routines").props.accessibilityState?.expanded,
    ).toBe(false);
    expect(button(/^Travel, /)).toBeTruthy();
    await fireEvent.press(button("PPL folder, 2 routines"));
    expect(button(/^Push, /)).toBeTruthy();

    // A routine edited on another device shows after the next pull.
    net.state.routines = net.state.routines.map((r) =>
      r.id === PULL
        ? { ...r, name: "Pull (heavy)", updatedAt: new Date().toISOString() }
        : r,
    );
    await net.changed(USER_ID);
    expect(await findButton(/^Pull \(heavy\), /)).toBeTruthy();
  });

  it("creates, renames and deletes folders, and deleting one keeps its routines", async () => {
    await openRoutines();

    await fireEvent.press(button("New folder"));
    const name = await screen.findByLabelText("Folder name");
    expect(button("Create").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(name, "  Arms  ");
    await fireEvent.press(button("Create"));
    expect(await findButton("Arms folder, 0 routines")).toBeTruthy();
    expect(folderRows().map((f) => f.name)).toEqual([
      "PPL",
      "Accessories",
      "Arms",
    ]);

    await fireEvent.press(button("More for Arms folder"));
    const wide = () =>
      StyleSheet.flatten(screen.getByTestId("popover").props.style).width;
    // No wider than its two buttons at Jest's 2x text, until the name is a field.
    expect(wide()).toBe(296);
    await fireEvent.press(button("Close"));
    expect(
      screen.queryByRole("button", { name: "Rename Arms folder" }),
    ).toBeNull();
    await fireEvent.press(button("More for Arms folder"));
    await fireEvent.press(button("Rename Arms folder"));
    const rename = await screen.findByLabelText("Folder name");
    expect(wide()).toBe(320);
    expect(rename.props.value).toBe("Arms");
    await fireEvent.changeText(rename, "Arms & abs");
    await fireEvent.press(button("Save"));
    expect(await findButton("Arms & abs folder, 0 routines")).toBeTruthy();
    expect(folderRows().map((f) => f.name)).toContain("Arms & abs");
    expect(screen.queryByLabelText("Folder name")).toBeNull();

    await fireEvent.press(button("More for PPL folder"));
    await fireEvent.press(button("Delete PPL folder"));
    expect(askedOnSheet()).toEqual({
      title: "Delete PPL?",
      message: "Its 2 routines move to My routines.",
    });
    await answerSheet("Delete folder");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^PPL folder/ })).toBeNull(),
    );
    expect(screen.getByText("My routines 3")).toBeTruthy();
    expect(button(/^Push, /)).toBeTruthy();
    expect(routineRows().map((r) => [r.name, r.folder_id])).toEqual(
      expect.arrayContaining([
        ["Push", null],
        ["Pull", null],
        ["Travel", null],
      ]),
    );
    expect(folderRows().map((f) => f.name)).toEqual([
      "Accessories",
      "Arms & abs",
    ]);
    await settle();
    expect(
      net.pushed
        .filter((op) => op.entity === "routineFolder")
        .map((op) => op.kind),
    ).toEqual(["upsert", "upsert", "delete"]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("creates a routine with picked exercises, set types, rest, notes and a new folder", async () => {
    const router = await openRoutines({ seeded: false });
    await fireEvent.press(button("New routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));

    // Nothing saves without a name.
    await fireEvent.press(button("Save"));
    expect(await screen.findByText("Give it a name.")).toBeTruthy();
    expect(screen.getByText("Fix the marked fields to save.")).toBeTruthy();
    expect(routineRows()).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText("Routine name"), "Push");
    expect(screen.queryByText("Give it a name.")).toBeNull();

    // A folder made here is picked for the routine.
    await fireEvent.press(button("Folder, none"));
    expect(
      (await findButton("No folder")).props.accessibilityState?.selected,
    ).toBe(true);
    await fireEvent.press(await findButton("New folder"));
    await fireEvent.changeText(
      await screen.findByLabelText("Folder name"),
      "PPL",
    );
    await fireEvent.press(button("Create"));
    expect(await findButton("Folder, PPL")).toBeTruthy();
    // It opens at the list again, not at the name.
    await fireEvent.press(button("Folder, PPL"));
    expect(await findButton("New folder")).toBeTruthy();
    expect(screen.queryByLabelText("Folder name")).toBeNull();
    await fireEvent.press(await findButton("PPL"));

    // The note field opens from its chip.
    expect(screen.queryByLabelText("Routine notes")).toBeNull();
    await fireEvent.press(button("Add a note"));
    await fireEvent.changeText(
      screen.getByLabelText("Routine notes"),
      "  Bench first.  ",
    );

    // Pick two exercises in order; the picker numbers them.
    await fireEvent.press(button("Add exercises"));
    const search = await screen.findByLabelText("Search exercises");
    expect(button("Select exercises").props.accessibilityState?.disabled).toBe(
      true,
    );
    await fireEvent.changeText(search, "bench press medium");
    await fireEvent.press(await findButton(pickerRow(BENCH)));
    expect(button(pickerRow(BENCH)).props.accessibilityHint).toBe(
      "Selected, number 1. Tap to unselect",
    );
    await fireEvent.changeText(search, "dumbbell bench press");
    await fireEvent.press(await findButton(pickerRow(DB_BENCH)));
    await fireEvent.press(button("Add 2 exercises"));

    expect(await screen.findByText(BENCH)).toBeTruthy();
    expect(screen.getByText(DB_BENCH)).toBeTruthy();

    // A typo is caught before saving and marked on its exercise.
    const weight = (n: number) =>
      screen.getByLabelText(`${BENCH} set ${n} weight in kg`);
    const reps = (n: number) => screen.getByLabelText(`${BENCH} set ${n} reps`);
    await fireEvent.changeText(weight(1), "4o");
    await fireEvent.press(button("Save"));
    expect(await screen.findByText("Weight must be a number.")).toBeTruthy();
    await fireEvent.changeText(weight(1), "40");
    await fireEvent.changeText(reps(1), "10");
    await fireEvent.changeText(weight(2), "62,5");
    await fireEvent.changeText(reps(2), "6");

    // Set 1 is a warm-up, set 3 goes, and the barbell rests 2 minutes.
    await fireEvent.press(button(`${BENCH} set 1, Normal`));
    await fireEvent.press(tab("Warm-up"));
    await waitFor(() => expect(button(`${BENCH} set 1, Warm-up`)).toBeTruthy());
    // The arrow beside "Add set" adds one of a type. A warm-up joins the first.
    await fireEvent.press(
      button(`Add a warm-up, drop or failure set to ${BENCH}`),
    );
    await fireEvent.press(await findButton("Warm-up"));
    await waitFor(() => expect(button(`${BENCH} set 2, Warm-up`)).toBeTruthy());
    await fireEvent.press(button(`${BENCH} set 2, Warm-up`));
    expect(tab("Warm-up").props.accessibilityState.selected).toBe(true);
    await fireEvent.press(await findButton("Remove set"));
    await fireEvent.press(button(`Remove the last set from ${BENCH}`));
    await fireEvent.press(button(`Add a note for ${BENCH}`));
    const benchBlock = screen.getByLabelText(`Notes for ${BENCH}`);
    await fireEvent.changeText(benchBlock, "Pause the last rep");
    await fireEvent.press(button(`Rest for ${BENCH}, Default`));
    expect(screen.getByText("Your default rest")).toBeTruthy();
    for (const _ of [105, 120])
      await fireEvent.press(await findButton("15 seconds more"));
    expect(screen.getByLabelText("Rest, 2 minutes")).toBeTruthy();
    await fireEvent.press(await findButton("Close"));
    expect(button(`Rest for ${BENCH}, 2:00`)).toBeTruthy();

    // Dumbbells first, then the barbell.
    await fireEvent.press(button(`Options for ${DB_BENCH}`));
    await fireEvent.press(await findButton("Move exercise, 2 of 2"));
    await moveTo(DB_BENCH, "up");
    expect(movesOf(DB_BENCH)).toEqual(["Move down"]);
    await fireEvent.press(await findButton("Back to the exercise's menu"));
    expect(button("Move exercise, 1 of 2")).toBeTruthy();
    await fireEvent.press(button("Close"));
    // A new set takes the last one's numbers.
    await fireEvent.press(button(`Add set to ${DB_BENCH}`));
    expect(
      screen.getByLabelText(`${DB_BENCH} set 4 weight in kg`).props.value,
    ).toBe("");

    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await findButton("Push, 2 exercises, 6 sets")).toBeTruthy();
    expect(button("PPL folder, 1 routine")).toBeTruthy();

    const row = routineRow("Push");
    expect(row.folder_id).toBe(folderRows()[0]?.id);
    expect(row.notes).toBe("Bench first.");
    expect(row.exercises.map((e) => e.exerciseId)).toEqual([
      exerciseId(DB_BENCH),
      exerciseId(BENCH),
    ]);
    expect(row.exercises[1]).toEqual({
      exerciseId: exerciseId(BENCH),
      supersetGroup: null,
      restSeconds: 120,
      notes: "Pause the last rep",
      sets: [
        {
          type: "warmup",
          weightG: 40000,
          reps: 10,
          durationS: null,
          distanceM: null,
        },
        {
          type: "normal",
          weightG: 62500,
          reps: 6,
          durationS: null,
          distanceM: null,
        },
      ],
    });
    expect(row.exercises[0]?.sets).toHaveLength(4);
    await settle();
    expect(net.pushed.some((op) => op.entity === "routine")).toBe(true);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("edits a routine, asks before dropping changes, and saves the new order", async () => {
    const router = await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    const name = await screen.findByLabelText("Routine name");
    expect(name.props.value).toBe("Push");
    expect(
      screen.getByLabelText(`${BENCH} set 1 weight in kg`).props.value,
    ).toBe("60");
    expect(button("Folder, PPL")).toBeTruthy();

    // Leaving untouched asks nothing.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(alertSpy).not.toHaveBeenCalled();

    await fireEvent.press(button(/^Push, /));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Push A",
    );
    await act(() => expoRouter.back());
    expect(askedOnSheet()).toEqual({ title: "Discard your changes?" });
    await answerSheet("Cancel");
    expect(askedOnSheet()).toBeNull();
    expect(router.getPathname()).toBe("/routines/edit");

    await fireEvent.press(button(`Options for ${BENCH}`));
    await fireEvent.press(await findButton("Move exercise, 1 of 2"));
    await moveTo(BENCH, "down");
    await fireEvent.press(button("Close"));
    await fireEvent.press(button(`${DB_BENCH} set 2, Normal`));
    await fireEvent.press(await findButton("Remove set"));
    await fireEvent.press(button("Folder, PPL"));
    await fireEvent.press(await findButton("No folder"));
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await findButton("Push A, 2 exercises, 4 sets")).toBeTruthy();
    expect(screen.getByText("My routines 2")).toBeTruthy();
    const row = routineRow("Push A");
    expect(row.folder_id).toBeNull();
    expect(row.exercises.map((e) => [e.exerciseId, e.sets.length])).toEqual([
      [exerciseId(DB_BENCH), 1],
      [exerciseId(BENCH), 3],
    ]);

    // Discarding really drops the change.
    await fireEvent.press(button(/^Push A, /));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Nope",
    );
    await act(() => expoRouter.back());
    await answerSheet("Discard");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Push A")).toBeTruthy();
  });

  it("fills the other sets from the first one as it's typed, and saves them", async () => {
    const router = await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    const weight = (n: number) =>
      screen.getByLabelText(`${BENCH} set ${n} weight in kg`);
    await screen.findByLabelText("Routine name");
    await fireEvent.changeText(weight(2), "55");
    await fireEvent.changeText(weight(1), "70");
    expect([1, 2, 3].map((n) => weight(n).props.value)).toEqual([
      "70",
      "55",
      "70",
    ]);
    await fireEvent.changeText(
      screen.getByLabelText(`${BENCH} set 1 reps`),
      "5",
    );
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(
      routineRow("Push").exercises[0]?.sets.map((s) => [s.weightG, s.reps]),
    ).toEqual([
      [70000, 5],
      [55000, 5],
      [70000, 5],
    ]);
  });

  it("plans help with the pill, and saves it below 0", async () => {
    const BAND = "Band Assisted Pull-Up";
    const rows = seededRows();
    const push = rows.routines.find((r) => r.name === "Push");
    const planned = push?.exercises[0];
    if (!planned) throw new Error("no exercise");
    planned.exerciseId = exerciseId(BAND);
    const router = await openRoutines({ rows });
    await fireEvent.press(button(/^Push, /));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    const weight = (n: number) =>
      screen.getByLabelText(`${BAND} set ${n} weight in kg`);
    await screen.findByLabelText("Routine name");
    // The plan it came with is added weight, and stays that until you switch it.
    // Clearing it to type another keeps it added.
    for (const typed of ["", "7"]) await fireEvent.changeText(weight(2), typed);
    expect(button(`${BAND} set 2, Added weight`)).toBeTruthy();
    await fireEvent.press(button(`${BAND} set 1, Added weight`));
    for (const typed of ["", "20"])
      await fireEvent.changeText(weight(1), typed);
    expect(weight(1).props.value).toBe("20");
    expect(button(`${BAND} set 1, Help`)).toBeTruthy();
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(
      routineRow("Push")
        .exercises[0]?.sets.map((s) => s.weightG)
        .slice(0, 2),
    ).toEqual([-20_000, 7_000]);
  });

  it("splits planned sets into left and right, saves both sides and joins them again", async () => {
    const router = await openRoutines();
    const open = async () => {
      await fireEvent.press(button(/^Push, /));
      await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
      await screen.findByLabelText("Routine name");
    };
    const save = async () => {
      await fireEvent.press(button("Save"));
      await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    };
    const field = (n: number, column: string) =>
      screen.getByLabelText(`${DB_BENCH} set ${n} ${column}`);
    const pickSides = async (n: number, name: string) => {
      await fireEvent.press(button(`${DB_BENCH} set ${n}, Normal`));
      await fireEvent.press(await findButton(name));
    };
    await open();
    await pickSides(2, "Split left and right");
    expect(field(1, "weight in kg").props.value).toBe("22.5");
    expect(field(2, "left weight in kg").props.value).toBe("22.5");
    await fireEvent.changeText(field(2, "right weight in kg"), "20");
    await fireEvent.changeText(field(2, "right reps"), "9");
    await fireEvent(field(2, "right reps"), "focus");
    expect(await themeFaults()).toEqual([]);
    await save();
    expect(rightSides("Push")).toEqual([
      {
        exerciseId: exerciseId(DB_BENCH),
        setNumber: 2,
        weightG: 22_500,
        reps: 10,
        rightWeightG: 20_000,
        rightReps: 9,
      },
    ]);

    await open();
    expect(field(2, "right weight in kg").props.value).toBe("20");
    await pickSides(2, "Join left and right");
    expect(field(2, "weight in kg").props.value).toBe("22.5");
    await save();
    expect(rightSides("Push")).toEqual([]);
  });

  it("keeps a split set's right side when you try Drop and go back", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    await fireEvent.press(button(`${DB_BENCH} set 2, Normal`));
    await fireEvent.press(button("Split left and right"));
    const right = () =>
      screen.queryByLabelText(`${DB_BENCH} set 2 right weight in kg`);
    await fireEvent.changeText(right() as never, "20");
    await fireEvent.press(button(`${DB_BENCH} set 2, Normal`));
    expect(await themeFaults()).toEqual([]);
    await fireEvent.press(tab("Drop set"));
    expect(right()).toBeNull();
    await fireEvent.press(tab("Normal"));
    expect(right()?.props.value).toBe("20");
  });

  it("starts a new exercise split when you do it left, then right", async () => {
    await openRoutines();
    mockSqliteDb
      ?.prepare(
        "INSERT INTO exercise_settings (id, owner_id, exercise_id, done_as) VALUES (?, ?, ?, 'leftRight')",
      )
      .run("0193c8a1-0000-7000-8000-00000000d0a5", USER_ID, exerciseId(SQUAT));
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    await fireEvent.press(button("Add exercises"));
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      SQUAT,
    );
    await fireEvent.press(await findButton(pickerRow(SQUAT)));
    await fireEvent.press(button("Add 1 exercise"));
    expect(
      await screen.findByLabelText(`${SQUAT} set 3 right weight in kg`),
    ).toBeTruthy();
    // The routine's own choice stays: this set is planned even.
    await fireEvent.press(button(`${SQUAT} set 3, Normal`));
    await fireEvent.press(await findButton("Join left and right"));
    expect(screen.getByLabelText(`${SQUAT} set 3 weight in kg`)).toBeTruthy();
  });

  it("says it kept the left's numbers when you join a set, and gives the right's back", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    const right = () =>
      screen.queryByLabelText(`${DB_BENCH} set 2 right weight in kg`);
    const KEPT = "Kept the left side. Split again to undo.";
    await fireEvent.press(button(`${DB_BENCH} set 2, Normal`));
    await fireEvent.press(button("Split left and right"));
    // The same on both sides, so joining has nothing to say.
    await fireEvent.press(button("Join left and right"));
    expect(screen.queryByText(KEPT)).toBeNull();
    await fireEvent.press(button("Split left and right"));
    await fireEvent.changeText(right() as never, "20");
    await fireEvent.press(button("Join left and right"));
    expect(right()).toBeNull();
    expect(screen.getByText(KEPT)).toBeTruthy();
    await fireEvent.press(button("Split left and right"));
    expect(right()?.props.value).toBe("20");
    expect(screen.queryByText(KEPT)).toBeNull();
    // A drop set can't split, so it doesn't offer to.
    await fireEvent.press(button("Join left and right"));
    await fireEvent.press(tab("Drop set"));
    expect(screen.queryByText(KEPT)).toBeNull();
  });

  it("keeps a split or a join when you pick a type after it", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    const right = () =>
      screen.queryByLabelText(`${DB_BENCH} set 2 right weight in kg`);
    await fireEvent.press(button(`${DB_BENCH} set 2, Normal`));
    await fireEvent.press(button("Split left and right"));
    await fireEvent.press(tab("Failure"));
    expect(right()).toBeTruthy();
    await fireEvent.press(tab("Drop set"));
    expect(right()).toBeNull();
    await fireEvent.press(tab("Normal"));
    expect(right()).toBeTruthy();
    await fireEvent.press(button("Join left and right"));
    await fireEvent.press(tab("Drop set"));
    await fireEvent.press(tab("Normal"));
    expect(right()).toBeNull();
  });

  describe("How you do it, in an exercise's menu", () => {
    const saved = () =>
      mockSqliteDb
        ?.prepare("SELECT done_as FROM exercise_settings WHERE exercise_id = ?")
        .get(exerciseId(DB_BENCH))?.done_as;
    const LEFT_RIGHT = "Left, then right. You log each side.";
    const ONCE = "Both sides together. Like a barbell. Counts once.";
    const radio = (name: string) => screen.getByRole("radio", { name });
    const openMenu = async () => {
      await fireEvent.press(button(/^Push, /));
      await screen.findByLabelText("Routine name");
      await fireEvent.press(button(`Options for ${DB_BENCH}`));
      await fireEvent.press(await findButton(/^How you do it, /));
      await screen.findByRole("radio", { name: LEFT_RIGHT });
    };
    const right = (n: number) =>
      screen.queryByLabelText(`${DB_BENCH} set ${n} right weight in kg`);

    it("changes the planned sets at once, and saves with the routine", async () => {
      const router = await openRoutines();
      await openMenu();
      await fireEvent.press(radio(LEFT_RIGHT));
      expect(right(1)).toBeTruthy();
      expect(
        screen.getByText("Each set here has a left and a right side."),
      ).toBeTruthy();
      expect(await themeFaults()).toEqual([]);
      // Nothing is saved until Save.
      expect(saved()).toBeUndefined();
      await fireEvent.press(button("Back to the exercise's menu"));
      expect(await findButton("How you do it, Left, then right")).toBeTruthy();
      await fireEvent.press(button("Close"));
      await fireEvent.press(button("Save"));
      await waitFor(() => expect(router.getPathname()).toBe("/routines"));
      expect(saved()).toBe("leftRight");
      expect(
        rightSides("Push").filter(
          (r: { exerciseId: string }) => r.exerciseId === exerciseId(DB_BENCH),
        ).length,
      ).toBeGreaterThan(0);
    });

    it("saves an answer that changes no set, and leaves the routine alone", async () => {
      const router = await openRoutines();
      const before = routineRow("Push");
      await openMenu();
      await fireEvent.press(radio(ONCE));
      await fireEvent.press(button("Close"));
      await fireEvent.press(button("Save"));
      await waitFor(() => expect(router.getPathname()).toBe("/routines"));
      expect(saved()).toBe("once");
      expect(routineRow("Push")).toEqual(before);
    });

    it("keeps the left's numbers, says so, and gives the right's back", async () => {
      await openRoutines();
      await openMenu();
      await fireEvent.press(radio(LEFT_RIGHT));
      await fireEvent.changeText(right(1) as never, "15");
      await fireEvent.press(radio(ONCE));
      expect(right(1)).toBeNull();
      expect(
        screen.getByText(
          'Kept the left\'s weight and reps. Pick "Left, then right" to undo.',
        ),
      ).toBeTruthy();
      await fireEvent.press(radio(LEFT_RIGHT));
      expect(right(1)?.props.value).toBe("15");
    });

    it("doesn't offer to undo for a set that's a drop now", async () => {
      await openRoutines();
      await openMenu();
      await fireEvent.press(radio(LEFT_RIGHT));
      const last = screen.getAllByLabelText(
        new RegExp(`^${DB_BENCH} set \\d+ right weight`),
      ).length;
      await fireEvent.changeText(right(last) as never, "15");
      await fireEvent.press(radio(ONCE));
      expect(screen.getByText(/^Kept the left's/)).toBeTruthy();
      await fireEvent.press(button("Close"));
      await fireEvent.press(button(`${DB_BENCH} set ${last}, Normal`));
      await fireEvent.press(tab("Drop set"));
      await fireEvent.press(button("Close"));
      await fireEvent.press(button(`Options for ${DB_BENCH}`));
      await fireEvent.press(await findButton(/^How you do it, /));
      await screen.findByRole("radio", { name: LEFT_RIGHT });
      expect(screen.queryByText(/^Kept the left's/)).toBeNull();
    });

    it("leaves a plan that differs when you tap the answer it already has", async () => {
      await openRoutines();
      await fireEvent.press(button(/^Push, /));
      await screen.findByLabelText("Routine name");
      await fireEvent.press(button(`${DB_BENCH} set 1, Normal`));
      await fireEvent.press(button("Split left and right"));
      await fireEvent.press(button("Close"));
      await fireEvent.press(button(`Options for ${DB_BENCH}`));
      await fireEvent.press(
        await findButton("How you do it, The same on each side"),
      );
      await fireEvent.press(
        await screen.findByRole("radio", { name: /^The same on each side/ }),
      );
      expect(right(1)).toBeTruthy();
      // The line goes by the sets, not by the answer.
      expect(
        screen.getByText("Each set here has a left and a right side."),
      ).toBeTruthy();
      // Android's back goes to the exercise's menu.
      let sheet = button("Back to the exercise's menu");
      while (sheet.type !== "Modal" && sheet.parent) sheet = sheet.parent;
      await fireEvent(sheet, "requestClose");
      expect(
        await findButton("How you do it, The same on each side"),
      ).toBeTruthy();
    });

    it("says so when it can't read the answer, and tries again", async () => {
      await openRoutines();
      await fireEvent.press(button(/^Push, /));
      await screen.findByLabelText("Routine name");
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      mockSqliteDb?.exec("ALTER TABLE exercise_settings RENAME TO gone");
      await fireEvent.press(button(`Options for ${DB_BENCH}`));
      const again = await findButton(
        "How you do it, Couldn't load it. Tap to retry",
      );
      mockSqliteDb?.exec("ALTER TABLE gone RENAME TO exercise_settings");
      warn.mockRestore();
      await fireEvent.press(again);
      expect(
        await findButton("How you do it, The same on each side"),
      ).toBeTruthy();
    });

    it("drops the answer when you discard your changes", async () => {
      const router = await openRoutines();
      await openMenu();
      await fireEvent.press(radio(ONCE));
      await fireEvent.press(button("Close"));
      await act(() => expoRouter.back());
      await answerSheet("Discard");
      await waitFor(() => expect(router.getPathname()).toBe("/routines"));
      expect(saved()).toBeUndefined();
    });
  });

  it("offers no sides for a drop set", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    await fireEvent.press(button(`${BENCH} set 3, Normal`));
    expect(button("Split left and right")).toBeTruthy();
    await fireEvent.press(tab("Drop set"));
    expect(button("Remove set")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Split left and right" }),
    ).toBeNull();
  });

  it("removes an exercise from its menu, and drops an emptied note field on blur", async () => {
    const router = await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");

    await fireEvent.press(button(`Add a note for ${BENCH}`));
    const note = () => screen.getByLabelText(`Notes for ${BENCH}`);
    await fireEvent(note(), "focus");
    await fireEvent.changeText(note(), "x");
    await fireEvent.changeText(note(), "");
    expect(note()).toBeTruthy();
    await fireEvent(note(), "blur");
    expect(button(`Add a note for ${BENCH}`)).toBeTruthy();

    await fireEvent.press(button(`Options for ${DB_BENCH}`));
    await fireEvent.press(await findButton(`Remove ${DB_BENCH}`));
    await waitFor(() => expect(screen.queryByText(DB_BENCH)).toBeNull());
    // One exercise left, so there's nowhere to move it.
    await fireEvent.press(button(`Options for ${BENCH}`));
    await findButton(`Remove ${BENCH}`);
    expect(screen.queryByText("Move exercise")).toBeNull();
    await fireEvent.press(button("Close"));

    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Push").exercises.map((e) => e.exerciseId)).toEqual([
      exerciseId(BENCH),
    ]);
  });

  it("goes back to the rest you picked for the exercise in a workout", async () => {
    mockKvStore.set(
      "restSettings",
      JSON.stringify({ exercises: { [exerciseId(DB_BENCH)]: 180 } }),
    );
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    await fireEvent.press(button(`Options for ${DB_BENCH}`));
    await fireEvent.press(await findButton("15 seconds more"));
    await fireEvent.press(await findButton("Back to yours, 3:00"));
    expect(screen.getByText("Your rest for this exercise")).toBeTruthy();
    expect(button(`Rest for ${DB_BENCH}, 3:00`)).toBeTruthy();
  });

  it("sets an exercise's rest to off, to a typed time and back to the default", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    // The dots and the rest chip open the same sheet.
    await fireEvent.press(button(`Options for ${DB_BENCH}`));
    for (let left = 6; left > 0; left--)
      await fireEvent.press(await findButton("15 seconds less"));
    expect(button(`Rest for ${DB_BENCH}, Off`)).toBeTruthy();
    expect(screen.getByText("Rest off")).toBeTruthy();

    await fireEvent.press(screen.getByLabelText("Rest, off"));
    await fireEvent.press(await findButton("4"));
    await fireEvent.press(await findButton("5"));
    await fireEvent.press(await findButton("Done"));
    expect(await findButton(`Rest for ${DB_BENCH}, 0:45`)).toBeTruthy();

    await fireEvent.press(await findButton("Back to default, 1:30"));
    expect(button(`Rest for ${DB_BENCH}, Default`)).toBeTruthy();
    // It's still open for the rest of the menu.
    expect(button(`Remove ${DB_BENCH}`)).toBeTruthy();
  });

  it("moves the keyboard's next key across a row, then down, and ends on the last field", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    const field = (n: number, column: string) =>
      screen.getByLabelText(`${BENCH} set ${n} ${column}`);
    // Jest's TextInput has one mock `focus` for every field.
    const focus = (TextInput as unknown as { prototype: { focus: jest.Mock } })
      .prototype.focus;
    const focused = () =>
      (
        focus.mock.contexts.at(-1) as
          | { props: { accessibilityLabel?: string } }
          | undefined
      )?.props.accessibilityLabel;
    await fireEvent(field(1, "weight in kg"), "submitEditing");
    expect(focused()).toBe(`${BENCH} set 1 reps`);
    await fireEvent(field(1, "reps"), "submitEditing");
    expect(focused()).toBe(`${BENCH} set 2 weight in kg`);
    expect(field(1, "reps").props.returnKeyType).toBe("next");
    expect(field(3, "reps").props.returnKeyType).toBe("done");
  });

  it("says where a refused save went wrong, with one reject and no keyboard", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    await fireEvent.changeText(
      screen.getByLabelText(`${BENCH} set 2 weight in kg`),
      "4o",
    );
    const reject = jest.spyOn(Haptic, "reject");
    const others = (["tap", "tick", "confirm"] as const).map((kind) =>
      jest.spyOn(Haptic, kind),
    );
    const say = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    await fireEvent.press(button("Save"));
    expect(reject).toHaveBeenCalledTimes(1);
    for (const other of others) expect(other).not.toHaveBeenCalled();
    expect(say).toHaveBeenCalledWith(
      `${BENCH}, set 2, Weight must be a number.`,
    );
    expect(dismiss).toHaveBeenCalled();
    expect(screen.getByText("Weight must be a number.")).toBeTruthy();
  });

  it("closes the keyboard before any sheet or menu opens", async () => {
    await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await screen.findByLabelText("Routine name");
    const dismiss = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {
      DeviceEventEmitter.emit("keyboardDidHide");
    });
    jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
    for (const [opener, close] of [
      [/^Folder, /, "Close"],
      [new RegExp(`^Rest for ${BENCH}`), "Close"],
      [new RegExp(`^${BENCH} set 1, `), "Close"],
      [`Options for ${BENCH}`, "Close"],
    ] as const) {
      dismiss.mockClear();
      await fireEvent.press(button(opener));
      expect(dismiss).toHaveBeenCalledTimes(1);
      await fireEvent.press(await findButton(close));
    }
  });

  it("hides the bottom bar while the keyboard is up on a short screen only", async () => {
    // KeyboardAvoidingView listens too, so keep every listener.
    const listeners = new Set<{ event: string; fn: (e: unknown) => void }>();
    const emit = (event: string) =>
      act(async () => {
        for (const l of [...listeners])
          if (l.event === event)
            l.fn({ endCoordinates: { screenY: 400, height: 240 } });
      });
    const add = jest
      .spyOn(Keyboard, "addListener")
      .mockImplementation((event, fn) => {
        const entry = { event, fn: fn as (e: unknown) => void };
        listeners.add(entry);
        return { remove: () => listeners.delete(entry) } as never;
      });
    const real = Dimensions.get;
    let height = 640;
    const get = jest.spyOn(Dimensions, "get").mockImplementation((of) => ({
      ...real.call(Dimensions, of),
      // Android may shrink the window for the keyboard. Only the screen counts.
      height: of === "screen" ? height : 400,
    }));
    try {
      await openRoutines();
      await fireEvent.press(button(/^Push, /));
      await screen.findByLabelText("Routine name");
      const save = () => screen.queryByRole("button", { name: "Save" });
      expect(save()).toBeTruthy();
      await emit("keyboardDidShow");
      expect(save()).toBeNull();
      await emit("keyboardDidHide");
      expect(save()).toBeTruthy();
      height = 900;
      await emit("keyboardDidShow");
      expect(save()).toBeTruthy();
    } finally {
      add.mockRestore();
      get.mockRestore();
    }
  });

  it("says why core refused a copy, and that nothing changed when the write fails", async () => {
    await openRoutines();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const duplicatePush = async () => {
      await fireEvent.press(button("More for Push"));
      await fireEvent.press(await findButton("Duplicate Push"));
    };
    const before = routineRows().length;

    mockSqliteDb?.exec(
      "CREATE TRIGGER full BEFORE INSERT ON routines BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await duplicatePush();
    await waitFor(() =>
      expect(alertSpy).toHaveBeenLastCalledWith(
        "Couldn't duplicate the routine",
        "Nothing changed. Try again.",
      ),
    );
    expect(warn).toHaveBeenCalledWith(
      "Couldn't duplicate the routine",
      expect.objectContaining({ message: expect.stringMatching(/disk full/) }),
    );
    mockSqliteDb?.exec("DROP TRIGGER full");

    mockSqliteDb
      ?.prepare("UPDATE routines SET notes = ? WHERE id = ?")
      .run("a".repeat(20_000), PUSH);
    await duplicatePush();
    await waitFor(() =>
      expect(alertSpy).toHaveBeenLastCalledWith(
        "Couldn't duplicate the routine",
        expect.stringMatching(/^Notes can be up to /),
      ),
    );
    expect(routineRows()).toHaveLength(before);
  });

  it("edits, duplicates, moves and deletes routines from the card menu", async () => {
    const router = await openRoutines();

    await fireEvent.press(button("More for Push"));
    await fireEvent.press(button("Edit Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    await act(() => expoRouter.back());

    await fireEvent.press(button("More for Push"));
    await fireEvent.press(button("Duplicate Push"));
    expect(
      await findButton(/^Push \(Copy\), 2 exercises, 5 sets/),
    ).toBeTruthy();
    expect(button("PPL folder, 3 routines")).toBeTruthy();
    expect(routineRow("Push (Copy)").exercises).toEqual(
      routineRow("Push").exercises,
    );

    await fireEvent.press(button("More for Push (Copy)"));
    expect(button("Folder, PPL").props.accessibilityState?.expanded).toBe(
      false,
    );
    await fireEvent.press(button("Folder, PPL"));
    expect(button("PPL").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(button("Accessories"));
    expect(await findButton("Accessories folder, 1 routine")).toBeTruthy();
    expect(routineRow("Push (Copy)").folder_id).toBe(EMPTY_FOLDER);

    await fireEvent.press(button("More for Travel"));
    await fireEvent.press(button("Delete Travel"));
    expect(askedOnSheet()?.title).toBe("Delete Travel?");
    await answerSheet("Cancel");
    expect(routineRows().map((r) => r.name)).toContain("Travel");
    await fireEvent.press(button("More for Travel"));
    await fireEvent.press(button("Delete Travel"));
    await answerSheet("Delete");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Travel, / })).toBeNull(),
    );
    expect(routineRows().map((r) => r.name)).not.toContain("Travel");
    expect(screen.queryByText(/^My routines/)).toBeNull();
    await settle();
    expect(
      net.pushed.filter(
        (op) => op.entity === "routine" && op.kind === "delete",
      ),
    ).toHaveLength(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  /**
   * Gives the list a layout, since Jest has none: a 600 pt tall view with PPL
   * at 70, Accessories at 400 and My routines at 500. Push starts 50 into PPL.
   */
  async function layOut() {
    const box = (id: string, y: number, height: number) =>
      fireEvent(screen.getByTestId(id), "layout", {
        nativeEvent: { layout: { x: 0, y, width: 358, height } },
      });
    await box("routine-list", 0, 600);
    await box(`section-${PPL}`, 70, 320);
    await box(`section-${EMPTY_FOLDER}`, 400, 90);
    if (screen.queryByTestId("section-unfiled"))
      await box("section-unfiled", 500, 180);
    if (screen.queryByTestId(`card-${PUSH}`))
      await box(`card-${PUSH}`, 50, 120);
  }
  const isUp = () =>
    StyleSheet.flatten(screen.getByTestId(`card-${PUSH}`).props.style)
      .zIndex === 1;
  const frames = (ms = 100) => act(() => jest.advanceTimersByTimeAsync(ms));
  /** Picks up Push with the finger 20 into the card, at 140 in the list. The list starts 100 down the screen. */
  async function pickUpPush() {
    const finger = createGestureController(`drag-${PUSH}`);
    await act(async () => {
      finger.begin({ y: 20, absoluteY: 240 });
      finger.activate({ y: 20, absoluteY: 240 });
    });
    await frames();
    expect(isUp()).toBe(true);
    return {
      /** Moves the finger to `y` in the visible list. */
      async to(y: number) {
        await act(async () => finger.update({ absoluteY: y + 100 }));
        await frames();
      },
      async drop() {
        await act(async () => finger.end());
        await frames(400);
      },
      async cancel() {
        await act(async () => finger.cancel());
        await frames(400);
      },
    };
  }
  const moves = () =>
    net.pushed.filter((op) => op.entity === "routine" && op.kind !== "delete");

  it("keeps drag sections and cards unflattened so Android doesn't cancel the touch at pick-up", async () => {
    await openRoutines();
    type Host = ReturnType<typeof screen.getByTestId>;
    const section = screen.getByTestId(`section-${PPL}`);
    const unfiled = screen.getByTestId("section-unfiled");
    const outerCard = screen.getByTestId(`card-${PUSH}`);
    const detector = outerCard.children[0] as Host;
    const innerCard = detector.children[0] as Host;
    expect(detector.props.handlerTags).toBeDefined();
    expect(section.props.collapsable).toBe(false);
    expect(unfiled.props.collapsable).toBe(false);
    expect(outerCard.props.collapsable).toBe(false);
    expect(innerCard.props.collapsable).toBe(false);
  });

  it("drags a routine into a folder, and out to My routines", async () => {
    await openRoutines();
    await layOut();
    let finger = await pickUpPush();
    await finger.to(430);
    expect(routineRow("Push").folder_id).toBe(PPL);
    await finger.drop();
    expect(await findButton("Accessories folder, 1 routine")).toBeTruthy();
    expect(button("PPL folder, 1 routine")).toBeTruthy();
    expect(routineRow("Push").folder_id).toBe(EMPTY_FOLDER);

    // It's in Accessories now, 50 into it. A finger 20 into the card is at 470.
    await layOut();
    finger = await pickUpPush();
    await finger.to(260);
    await finger.drop();
    expect(routineRow("Push").folder_id).toBeNull();
    expect(await screen.findByText("My routines 2")).toBeTruthy();
    await settle();
    expect(moves()).toHaveLength(2);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  const spyScrollTo = () =>
    jest
      .spyOn(
        ScrollView.prototype as unknown as {
          scrollTo: (opts?: { y?: number; animated?: boolean }) => void;
        },
        "scrollTo",
      )
      .mockImplementation(() => {});
  const scrollOffsets = (
    spy: jest.SpiedFunction<
      (opts?: { y?: number; animated?: boolean }) => void
    >,
  ) => spy.mock.calls.map((call) => call[0]?.y ?? 0);

  it("scrolls the list while the card is held near an edge", async () => {
    await openRoutines();
    await layOut();
    await fireEvent(
      screen.getByTestId("routine-list"),
      "contentSizeChange",
      358,
      1_000,
    );
    const scrolled = spyScrollTo();
    const finger = await pickUpPush();
    await finger.to(300);
    scrolled.mockClear();
    await frames(300);
    expect(scrolled).not.toHaveBeenCalled();
    await finger.to(590);
    expect(screen.getByText("Move to My routines")).toBeTruthy();
    await frames(300);
    const offsets = scrollOffsets(scrolled);
    expect(offsets.length).toBeGreaterThan(3);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    // It stops at the end of the content.
    await frames(2_000);
    expect(scrollOffsets(scrolled).at(-1)).toBe(400);
    // The target is what's under the finger now, before any scroll event says so.
    expect(screen.queryByText(/^Move to/)).toBeNull();
    // It stays right when the finger leaves the edge: 240 down is 640 in the content.
    await finger.to(240);
    expect(screen.getByText("Move to My routines")).toBeTruthy();
    await finger.cancel();
    scrolled.mockClear();
    await frames(300);
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("treats the top of the One UI bar as the end of the list", async () => {
    await openRoutines();
    await act(async () => changeAppearance({ nav: "one-ui" }));
    try {
      await layOut();
      await fireEvent(
        screen.getByTestId("routine-list"),
        "contentSizeChange",
        358,
        1_000,
      );
      const scrolled = spyScrollTo();
      const finger = await pickUpPush();
      scrolled.mockClear();
      // The bar covers the last 76 of 600. Scrolling starts 88 above it.
      await finger.to(430);
      await frames(300);
      expect(scrolled).not.toHaveBeenCalled();
      await finger.to(480);
      await frames(300);
      expect(scrolled.mock.calls.length).toBeGreaterThan(3);
      expect(screen.getByText(/^Move to/)).toBeTruthy();
      // Behind the bar there's nowhere to drop.
      await finger.to(560);
      expect(screen.queryByText(/^Move to/)).toBeNull();
      await finger.drop();
      expect(moves()).toHaveLength(0);
    } finally {
      await act(async () => changeAppearance({ nav: "material" }));
    }
  });

  it("scrolls the next drag from where the list is, not where the last drag left it", async () => {
    await openRoutines();
    await layOut();
    await fireEvent(
      screen.getByTestId("routine-list"),
      "contentSizeChange",
      358,
      1_000,
    );
    const scrolled = spyScrollTo();
    await fireEvent(screen.getByTestId("section-unfiled"), "layout", {
      nativeEvent: { layout: { x: 0, y: 500, width: 358, height: 500 } },
    });
    let finger = await pickUpPush();
    await finger.to(590);
    await frames(2_000);
    expect(scrollOffsets(scrolled).at(-1)).toBe(400);
    await finger.drop();
    expect(routineRow("Push").folder_id).toBeNull();

    // `scrollTo` is a mock, so the list is still at the top.
    await layOut();
    scrolled.mockClear();
    finger = await pickUpPush();
    await finger.to(590);
    expect(scrollOffsets(scrolled)[0]).toBeLessThan(50);
    await finger.cancel();
  });

  it("doesn't pick a card up while the app is in the background", async () => {
    await openRoutines();
    await layOut();
    const appState = (s: "background" | "active") =>
      act(async () => {
        for (const listener of appStateListeners) listener(s);
      });
    await appState("background");
    const finger = createGestureController(`drag-${PUSH}`);
    await act(async () => {
      finger.begin({ y: 20, absoluteY: 240 });
      finger.activate({ y: 20, absoluteY: 240 });
    });
    await frames(400);
    expect(isUp()).toBe(false);
    await act(async () => finger.end());
    await appState("active");
    await (await pickUpPush()).cancel();
    expect(moves()).toHaveLength(0);
  });

  it("keeps a saved card up until the list shows it moved, for a second at most", async () => {
    await openRoutines();
    await layOut();
    let finger = await pickUpPush();
    await finger.to(430);
    // The list can't be read again after the save.
    mockFailRoutineReads = true;
    await finger.drop();
    mockFailRoutineReads = false;
    expect(routineRow("Push").folder_id).toBe(EMPTY_FOLDER);
    expect(isUp()).toBe(true);
    await frames(1_000);
    expect(isUp()).toBe(false);
    expect(alertSpy).toHaveBeenCalledTimes(1);

    // The next drag works, and a good read puts the card down at once.
    finger = await pickUpPush();
    await finger.to(550);
    await finger.drop();
    expect(isUp()).toBe(false);
    expect(routineRow("Push").folder_id).toBeNull();
  });

  it("drags a routine whose folder is gone", async () => {
    await openRoutines();
    net.state.routineFolders = net.state.routineFolders.filter(
      (f) => f.id !== PPL,
    );
    net.deleted.push({ entity: "routineFolder", id: PPL, ownerId: USER_ID });
    await net.changed(USER_ID);
    expect(await screen.findByText("My routines 3")).toBeTruthy();
    expect(routineRow("Push").folder_id).toBe(PPL);
    const box = (id: string, y: number, height: number) =>
      fireEvent(screen.getByTestId(id), "layout", {
        nativeEvent: { layout: { x: 0, y, width: 358, height } },
      });
    await box("routine-list", 0, 600);
    await box(`section-${EMPTY_FOLDER}`, 70, 90);
    await box("section-unfiled", 200, 300);
    await box(`card-${PUSH}`, 50, 120);
    // The finger is at 270 in the list, so `to` is 130 out. This is 110.
    const finger = await pickUpPush();
    await finger.to(-20);
    await finger.drop();
    expect(routineRow("Push").folder_id).toBe(EMPTY_FOLDER);
  });

  it("drops on a collapsed folder", async () => {
    await openRoutines();
    await fireEvent.press(button("Accessories folder, 0 routines"));
    await layOut();
    const finger = await pickUpPush();
    // The card can hide a folded folder, so it names where it would go.
    expect(screen.queryByText(/^Move to/)).toBeNull();
    await finger.to(410);
    expect(screen.getByText("Move to Accessories")).toBeTruthy();
    await finger.to(300);
    expect(screen.queryByText(/^Move to/)).toBeNull();
    await finger.to(410);
    await finger.drop();
    expect(await findButton("Accessories folder, 1 routine")).toBeTruthy();
    expect(routineRow("Push").folder_id).toBe(EMPTY_FOLDER);
  });

  it("shows My routines to drop on when it has none", async () => {
    await openRoutines();
    await fireEvent.press(button("More for Travel"));
    await fireEvent.press(button("Delete Travel"));
    await answerSheet("Delete");
    await waitFor(() => expect(screen.queryByText(/^My routines/)).toBeNull());

    await layOut();
    const finger = await pickUpPush();
    expect(screen.getByText("My routines 0")).toBeTruthy();
    await layOut();
    await finger.to(550);
    await finger.drop();
    expect(routineRow("Push").folder_id).toBeNull();
    expect(await screen.findByText("My routines 1")).toBeTruthy();
  });

  it("puts the card back and writes nothing on its own folder, off the list, or when cancelled", async () => {
    await openRoutines();
    await layOut();
    let finger = await pickUpPush();
    await finger.to(300);
    await finger.drop();
    expect(isUp()).toBe(false);
    finger = await pickUpPush();
    await finger.to(640);
    await finger.drop();
    finger = await pickUpPush();
    await finger.to(430);
    await finger.cancel();
    // The app goes to the background with the card over another folder. Letting go after does nothing.
    finger = await pickUpPush();
    await finger.to(430);
    await act(async () => {
      for (const listener of appStateListeners) listener("inactive");
    });
    await finger.drop();

    await settle();
    expect(moves()).toHaveLength(0);
    expect(routineRow("Push").folder_id).toBe(PPL);
    // The card is down again, so a tap opens it.
    await frames(500);
    await fireEvent.press(button(/^Push, /));
    expect(await findButton("Save")).toBeTruthy();
  });

  it("writes nothing when a sync deletes the folder or the routine mid-drag", async () => {
    await openRoutines();
    await layOut();
    let finger = await pickUpPush();
    await finger.to(430);
    net.state.routineFolders = net.state.routineFolders.filter(
      (f) => f.id !== EMPTY_FOLDER,
    );
    net.deleted.push({
      entity: "routineFolder",
      id: EMPTY_FOLDER,
      ownerId: USER_ID,
    });
    await net.changed(USER_ID);
    expect(
      screen.queryByRole("button", { name: /^Accessories folder/ }),
    ).toBeNull();
    await finger.drop();
    expect(routineRow("Push").folder_id).toBe(PPL);

    finger = await pickUpPush();
    await finger.to(550);
    net.state.routines = net.state.routines.filter((r) => r.id !== PUSH);
    net.deleted.push({ entity: "routine", id: PUSH, ownerId: USER_ID });
    await net.changed(USER_ID);
    expect(screen.queryByRole("button", { name: /^Push, / })).toBeNull();
    await frames(400);
    await settle();
    expect(moves()).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("starts a workout from a routine, and offers the running one instead of a second", async () => {
    const router = await openRoutines();
    const [tap, confirm, reject] = (["tap", "confirm", "reject"] as const).map(
      (kind) => jest.spyOn(Haptic, kind),
    );

    await fireEvent.press(button("Start Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/ 0 of 5 sets done/)).toBeTruthy();
    // One haptic, from the result.
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(tap).not.toHaveBeenCalled();
    expect(screen.getByText(BENCH)).toBeTruthy();
    const [workout] = openWorkouts();
    expect(workout).toMatchObject({ title: "Push", routine_id: PUSH });
    expect(
      plannedSets(workout?.id ?? "").map((s) => [
        s.weight_g,
        s.reps,
        s.completed_at,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [60000, 8, null],
        [22500, 10, null],
      ]),
    );

    // The workout replaced Routines, so leaving it goes home.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await fireEvent.press(tab("Routines"));
    await fireEvent.press(await findButton("Start Pull"));
    await waitFor(() =>
      expect(askedOnSheet()).toEqual({
        title: "Go to your current workout?",
        message: "Finish or discard it before starting Pull.",
      }),
    );
    expect(openWorkouts()).toHaveLength(1);
    expect(reject).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(tap).not.toHaveBeenCalled();
    await answerSheet("Go to workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/ 0 of 5 sets done/)).toBeTruthy();
  });

  it("ignores a double tap on Start and on Save", async () => {
    const router = await openRoutines();
    await doubleTap(button("Start Travel"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(openWorkouts()).toHaveLength(1);
    expect(alertSpy).not.toHaveBeenCalled();

    // The workout replaced Routines, so leaving it goes home.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await fireEvent.press(tab("Routines"));
    await fireEvent.press(await findButton("New routine"));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Once",
    );
    await doubleTap(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRows().filter((r) => r.name === "Once")).toHaveLength(1);
    expect(tabBarShown()).toBe(true);
  });
  it("shows a failed list read with a retry, and a failed routine load with a way back", async () => {
    Object.assign(net.state, seededRows());
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await findButton("Choose a workout");
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockFailRoutineReads = true;
    await fireEvent.press(tab("Routines"));
    expect(await screen.findByText("Couldn't load routines")).toBeTruthy();
    expect(screen.queryByText(/disk I\/O error/)).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "Couldn't load routines",
      expect.objectContaining({ message: "disk I/O error" }),
    );
    // The inline error says it; no alert on top.
    expect(alertSpy).not.toHaveBeenCalled();
    mockFailRoutineReads = false;
    await fireEvent.press(button("Try again"));
    expect(await findButton(/^Push, /)).toBeTruthy();

    mockFailRoutineReads = true;
    await act(() =>
      expoRouter.push({ pathname: "/routines/edit", params: { id: PUSH } }),
    );
    expect(await screen.findByText("Couldn't load the routine")).toBeTruthy();
    expect(screen.getByText("Go back and open it again.")).toBeTruthy();
    expect(screen.queryByText(/disk I\/O error/)).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "Couldn't load the routine",
      expect.objectContaining({ message: "disk I/O error" }),
    );
    mockFailRoutineReads = false;
    await fireEvent.press(button("Back to routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
  });

  it("asks for a type on a pulled set this app doesn't know before saving", async () => {
    const rows = seededRows();
    rows.routines = rows.routines.map((r) =>
      r.id === PULL
        ? {
            ...r,
            exercises: [
              {
                ...planned(ROW, [[60, 8]]),
                sets: [
                  {
                    type: "cluster",
                    weightG: 60000,
                    reps: 3,
                    durationS: null,
                    distanceM: null,
                  },
                ],
              },
            ],
          }
        : r,
    );
    Object.assign(net.state, rows);
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/routines" });
    await fireEvent.press(await findButton(/^Pull, /));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Pull B",
    );
    await fireEvent.press(button("Save"));
    expect(
      await screen.findByText("Pick a set type for the sets marked in red."),
    ).toBeTruthy();
    expect(routineRow("Pull").name).toBe("Pull");

    await fireEvent.press(button(`${ROW} set 1, Set`));
    await fireEvent.press(await findButton("Normal"));
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Pull B").exercises[0]?.sets[0]?.type).toBe("normal");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  /** The Pull routine with only `name` in it, `times` planned, open in the editor. */
  async function openTimed(name: string, times: (number | null)[]) {
    const rows = seededRows();
    const exercise = planned(
      name,
      times.map(() => [null, null]),
    );
    exercise.sets.forEach((s, i) => {
      s.durationS = times[i] ?? null;
    });
    rows.routines = rows.routines.map((r) =>
      r.id === PULL ? { ...r, exercises: [exercise] } : r,
    );
    Object.assign(net.state, rows);
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/routines" });
    await fireEvent.press(await findButton(/^Pull, /));
    await screen.findByLabelText("Routine name");
    return router;
  }

  it("plans a time per set, fills the later ones, and starts the workout with them", async () => {
    const router = await openTimed("Plank", [72, 72, null, null]);
    const time = (n: number) => screen.getByLabelText(`Plank set ${n} time`);
    const shown = () => [1, 2, 3, 4].map((n) => time(n).props.value);
    /** Types on the end of what's there, or over it right after focus. */
    const keys = async (n: number, digits: string) => {
      await fireEvent(time(n), "focus");
      let text = "";
      for (const d of digits) {
        await fireEvent.changeText(time(n), text + d);
        text = time(n).props.value;
      }
    };
    expect(shown()).toEqual(["1:12", "1:12", "", ""]);

    await keys(3, "45");
    await fireEvent(time(3), "blur");
    await keys(1, "90");
    expect(shown()).toEqual(["0:90", "1:30", "0:45", "1:30"]);
    // Another digit goes on what was typed, not on 1:30.
    await fireEvent.changeText(time(1), "0:900");
    expect(shown()[0]).toBe("9:00");
    await fireEvent.changeText(time(1), "0:90");
    await fireEvent(time(1), "blur");
    expect(shown()).toEqual(["1:30", "1:30", "0:45", "1:30"]);
    // A day is the most.
    await keys(2, "240001");
    expect(shown()[1]).toBe("2:40:00");
    await fireEvent.changeText(time(2), "");
    await fireEvent(time(2), "blur");
    expect(shown()).toEqual(["1:30", "", "0:45", "1:30"]);

    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(
      routineRow("Pull").exercises[0]?.sets.map((s) => s.durationS),
    ).toEqual([90, null, 45, 90]);

    await fireEvent.press(await findButton("Start Pull"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await findButton("Time 1 minute 30 seconds")).toBeTruthy();
    expect(button("Start")).toBeTruthy();
    expect(button(/^Set 3, 45 seconds/)).toBeTruthy();
    // The set without a time takes the one above it as its hint.
    expect(button(/^Set 2, 1 minute 30 seconds/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    expect(await findButton("Skip rest")).toBeTruthy();
    expect(
      mockSqliteDb
        ?.prepare(
          "SELECT duration_s AS s, completed_at IS NOT NULL AS done FROM sets WHERE owner_id = ? ORDER BY position",
        )
        .all(USER_ID),
    ).toEqual([
      { s: 90, done: 1 },
      { s: null, done: 0 },
      { s: 45, done: 0 },
      { s: 90, done: 0 },
    ]);
  });

  it("has no time field for a run, and keeps the time it came with", async () => {
    const run = "Running, Treadmill";
    const router = await openTimed(run, [600]);
    expect(screen.queryByLabelText(`${run} set 1 time`)).toBeNull();
    expect(screen.getByText("Logged in the workout")).toBeTruthy();
    expect(screen.getByText("10:00")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Routine name"), "Cardio");
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Cardio").exercises[0]?.sets[0]?.durationS).toBe(600);
  });

  it("hides a refused folder name's error once the name changes", async () => {
    await openRoutines();
    await fireEvent.press(button("New folder"));
    const name = await screen.findByLabelText("Folder name");
    // Core refuses a NUL byte in a name.
    await fireEvent.changeText(name, "Arms\u0000");
    await fireEvent.press(button("Create"));
    expect(
      await screen.findByText("Remove the unusual characters."),
    ).toBeTruthy();
    // Sending the same refused name again shows the error again.
    await fireEvent.press(button("Create"));
    expect(
      await screen.findByText("Remove the unusual characters."),
    ).toBeTruthy();
    await fireEvent.changeText(name, "Arms");
    expect(screen.queryByText("Remove the unusual characters.")).toBeNull();
    await fireEvent.press(button("Create"));
    expect(await findButton("Arms folder, 0 routines")).toBeTruthy();
  });

  it("adds picked exercises once even when Add is tapped twice", async () => {
    await openRoutines({ seeded: false });
    await fireEvent.press(button("New routine"));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Quick",
    );
    await fireEvent.press(button("Add exercises"));
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell squat",
    );
    // The same name as the filter on the Exercises screen.
    expect(button("Mine, only my custom exercises")).toHaveTextContent("Mine");
    await fireEvent.press(await findButton(pickerRow(SQUAT)));
    await doubleTap(button("Add 1 exercise"));
    expect(await screen.findAllByText(SQUAT)).toHaveLength(1);
  });
  it("keeps a running rest timer when switching tabs and back", async () => {
    const router = await openRoutines();
    await fireEvent.press(button("Start Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    const [firstSet] = await screen.findAllByRole("checkbox", {
      name: "Set 1 done",
    });
    await fireEvent.press(firstSet as ReturnType<typeof button>);
    expect(await findButton("Skip rest")).toBeTruthy();

    // The workout replaced Routines, so leaving it goes home, where the in-progress bar sits above the tab bar.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(screen.getByTestId("workout-bar")).toBeTruthy();
    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    await fireEvent.press(tab("Friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await fireEvent.press(tab("Workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(tabBarShown()).toBe(true);
    // The rest timer lives above the screens, so it is still running.
    expect(
      screen.getByLabelText(/^Workout in progress, Push, .*, resting /),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId("workout-bar"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(button("Skip rest")).toBeTruthy();
  });
  it("saves only what changed, keeping a field another device edited meanwhile", async () => {
    const router = await openRoutines();
    await fireEvent.press(button(/^Push, /));
    const name = await screen.findByLabelText("Routine name");

    // Another device changes Push's notes, and the pull lands while the editor is open.
    net.state.routines = net.state.routines.map((r) =>
      r.id === PUSH
        ? {
            ...r,
            notes: "Changed on the tablet",
            updatedAt: new Date().toISOString(),
          }
        : r,
    );
    await net.changed(USER_ID);
    await waitFor(() =>
      expect(routineRow("Push").notes).toBe("Changed on the tablet"),
    );

    await fireEvent.changeText(name, "Push A");
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    const row = routineRow("Push A");
    expect(row.notes).toBe("Changed on the tablet");
    expect(row.exercises).toHaveLength(2);
  });
});
