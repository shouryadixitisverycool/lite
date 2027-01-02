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
  MUSCLES,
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
  within,
} from "expo-router/testing-library";
import {
  AccessibilityInfo,
  Alert,
  Animated,
  AppState,
  type AppStateStatus,
  DeviceEventEmitter,
  Dimensions,
  Keyboard,
  StyleSheet,
  TextInput,
} from "react-native";
import { people } from "@/stage/engine";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import * as stageBox from "@/stage/stage-box";
import { changeAppearance } from "@/ui/appearance";

import { answerSheet, askedOnSheet } from "@/ui/confirm-sheet.testing";
import { Haptic } from "@/ui/haptic";
import { PALETTES } from "@/ui/palettes";
import { themeFaults } from "@/ui/theme-check";
import { DEFAULT_APPEARANCE, type NavStyle } from "@/ui/themes";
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
const tabBarShown = () =>
  ["Workout", "Routines", "Friends", "Settings"].every(
    (name) => screen.queryByRole("tab", { name }) !== null,
  );
/** Turns the Routines page to another routine of the folder. */
const turnTo = async (name: string) =>
  fireEvent.press(await findButton(new RegExp(`^Show ${name}, `)));
/** Picks a folder's tab, by what a screen reader says. */
const openFolder = (name: string | RegExp) =>
  fireEvent.press(screen.getByRole("tab", { name }));
const newFolder = async () => {
  await fireEvent.press(button("New"));
  await fireEvent.press(button("New folder"));
};
/**
 * Drags the words sideways by `dx`, slowly enough that only the distance counts.
 * `path` is where the finger is at each move, in place of halfway and the end.
 * `from` is where it comes down.
 */
const swipe = (
  dx: number,
  end: "lets go" | "is taken" = "lets go",
  path = [dx / 2, dx],
  from = 180,
) =>
  act(async () => {
    type Node = ReturnType<typeof screen.getByTestId> | string;
    const find = (n: Node): Record<string, unknown> | null => {
      if (typeof n === "string") return null;
      if (n.props.onMoveShouldSetResponder) return n.props;
      for (const child of n.children) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const on = find(screen.getByTestId("routine")) as Record<
      string,
      (e: unknown) => unknown
    > | null;
    if (!on) throw new Error("nothing to swipe");
    let last = 0;
    const at = (x: number) => {
      jest.setSystemTime(Date.now() + 400);
      const now = Date.now();
      const before = last;
      last = x;
      return {
        nativeEvent: { pageX: from + x, pageY: 300, touches: [{}] },
        touchHistory: {
          touchBank: [
            {
              touchActive: true,
              startPageX: from,
              startPageY: 300,
              startTimeStamp: 0,
              previousPageX: from + before,
              previousPageY: 300,
              previousTimeStamp: now - 400,
              currentPageX: from + x,
              currentPageY: 300,
              currentTimeStamp: now,
            },
          ],
          numberActiveTouches: 1,
          indexOfSingleActiveTouch: 0,
          mostRecentTimeStamp: now,
        },
      };
    };
    on.onStartShouldSetResponderCapture?.(at(0));
    const [start = 0, ...rest] = path;
    const first = at(start);
    on.onMoveShouldSetResponderCapture?.(first);
    expect(on.onMoveShouldSetResponder?.(first)).toBe(true);
    on.onResponderGrant?.(first);
    for (const x of rest) on.onResponderMove?.(at(x));
    if (end === "lets go") on.onResponderRelease?.(at(dx));
    else on.onResponderTerminate?.(at(dx));
  });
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
    forgetGlFailure();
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
      changeAppearance(DEFAULT_APPEARANCE);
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
    // Fitted to the page, so large text can't break a word of it.
    const title = await screen.findByText("Plan your first routine");
    expect(title.props.allowFontScaling).toBe(false);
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

  /** Opens Routines at `now` with these days planned. */
  const openPlanned = async (
    days: Partial<Record<Uuid, Weekday[]>>,
    now = NOW,
    nav: NavStyle = "material",
  ) => {
    const rows = seededRows();
    Object.assign(net.state, {
      ...rows,
      routines: rows.routines.map((r) => ({
        ...r,
        weekdays: days[r.id] ?? [],
      })),
    });
    // With Material the page has the only Start. One UI's bar has one too, for today's routine.
    await act(async () => changeAppearance({ nav }));
    jest.useFakeTimers({ now });
    const router = await renderRouter("./src/app", { initialUrl: "/routines" });
    await screen.findAllByRole("button", { name: /^Start / });
    return router;
  };

  it("starts the routine it shows, while One UI's bar keeps to today's", async () => {
    await openPlanned({ [TRAVEL]: [1] }, NOW, "one-ui");
    expect(
      screen.getAllByRole("button", { name: "Start Travel" }),
    ).toHaveLength(2);
    await openFolder("PPL, 2 routines");
    expect(button("Start Push")).toBeTruthy();
    expect(button("Start Travel").props.testID).toBe("floating-action");
  });

  it("opens on today's routine, and moves on at midnight and on return", async () => {
    // A minute before Monday ends.
    const late = new Date(NOW).setHours(23, 59, 0, 0);
    await openPlanned({ [PULL]: [2, 5], [TRAVEL]: [1, 4] }, late);
    // Its folder is open too: Travel is in none.
    expect(
      screen.getByRole("tab", { name: "Other, 1 routine" }),
    ).toBeSelected();
    expect(
      button("Travel, Monday, Thursday, today, 1 exercise, 1 set"),
    ).toBeTruthy();
    expect(screen.getByText("Today, then Thu")).toBeTruthy();

    await act(() => jest.advanceTimersByTimeAsync(61_000));
    expect(
      button("Pull, Tuesday, Friday, today, 1 exercise, 1 set"),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "PPL, 2 routines" })).toBeSelected();

    // Timers don't run in the background, so coming back on Thursday has to do it.
    jest.setSystemTime(late + 3 * 24 * 60 * 60_000);
    await act(async () => {
      for (const listener of [...appStateListeners]) listener("active");
    });
    expect(button("Start Travel")).toBeTruthy();

    // One you turned to stays, whatever the day.
    await openFolder("PPL, 2 routines");
    await act(() => jest.advanceTimersByTimeAsync(24 * 60 * 60_000));
    expect(button("Start Push")).toBeTruthy();
  });

  it("turns to the next routine with a swipe or a line, and stops at the ends", async () => {
    await openRoutines();
    const tick = jest.spyOn(Haptic, "tick");
    expect(button("Show Push, 1 of 2")).toBeSelected();
    // Nothing before the first, a short drag, and one the system took.
    await swipe(200);
    await swipe(-40);
    await swipe(-200, "is taken");
    expect(button("Start Push")).toBeTruthy();
    expect(tick).not.toHaveBeenCalled();

    await swipe(-200);
    expect(button("Start Pull")).toBeTruthy();
    expect(button("Show Pull, 2 of 2")).toBeSelected();
    expect(screen.queryByRole("button", { name: "Start Push" })).toBeNull();
    expect(tick).toHaveBeenCalledTimes(1);
    await swipe(-200);
    expect(button("Start Pull")).toBeTruthy();
    await swipe(200);
    expect(button("Start Push")).toBeTruthy();

    await fireEvent.press(button("Show Pull, 2 of 2"));
    expect(button("Start Pull")).toBeTruthy();
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it("counts a swipe that arrives as one move, and stays when a drag comes back", async () => {
    await openRoutines();
    await swipe(-200, "lets go", [-200]);
    expect(button("Start Pull")).toBeTruthy();
    // Out to the left and quickly back to just short of where it began.
    await swipe(-10, "lets go", [-60, -250, -10]);
    expect(button("Start Pull")).toBeTruthy();
    await swipe(200, "lets go", [200]);
    expect(button("Start Push")).toBeTruthy();
    // From the screen's edge, once the finger is clear of it. The screen is 750 wide here.
    await swipe(-200, "lets go", [-30, -200], 740);
    expect(button("Start Pull")).toBeTruthy();
  });

  it("goes back to you standing once you turn to another routine", async () => {
    await openRoutines();
    const bench = () => button(`${BENCH}, 60 kg, 3 sets of 8`);
    await fireEvent.press(bench());
    expect(bench()).toBeSelected();
    await turnTo("Pull");
    await turnTo("Push");
    expect(bench()).not.toBeSelected();
  });

  it("ends the page between two lines of text, not halfway one", async () => {
    await openRoutines();
    const list = screen.getByTestId("routine-page");
    const box = (from: typeof list, y: number, height: number) => {
      let node = from;
      while (!node.props.onLayout && node.parent) node = node.parent;
      return fireEvent(node, "layout", {
        nativeEvent: { layout: { x: 0, y, width: 200, height } },
      });
    };
    const bench = button(`${BENCH}, 60 kg, 3 sets of 8`);
    if (!bench.parent) throw new Error("fixture");
    await box(bench.parent, 300, 200);
    await box(bench, 20, 80);
    expect(list).toHaveStyle({ marginBottom: 0 });
    // The page is 430 tall until it's laid out.
    const name = within(bench).getByText(BENCH);
    await box(name, 100, 35);
    expect(list).toHaveStyle({ marginBottom: 10 });
    await box(name, 75, 35);
    expect(list).toHaveStyle({ marginBottom: 0 });
    // Four lines of 30.5, and the page ends 20 into the third.
    await box(name, 29, 122);
    await fireEvent(name, "textLayout", {
      nativeEvent: { lines: [{}, {}, {}, {}] },
    });
    expect(list).toHaveStyle({ marginBottom: 20 });
  });

  it("updates the figure's lit muscles on the first frame after a swipe with no leftovers", async () => {
    await openRoutines();
    people.calm = false;
    const heatOfActor = () => {
      const actors = (
        people as unknown as {
          actors: Map<string, { heat: Float32Array; pump: Float32Array }>;
        }
      ).actors;
      return [...actors.values()][0];
    };
    const chest = MUSCLES.indexOf("chest");
    const middleBack = MUSCLES.indexOf("middle_back");
    expect(heatOfActor()?.heat[chest]).toBeCloseTo(0.85);
    expect(heatOfActor()?.heat[middleBack]).toBe(0);

    // Cancelled drag restores Push's muscles.
    await swipe(-200, "is taken");
    people.step(Date.now() + 16);
    expect(heatOfActor()?.heat[chest]).toBeCloseTo(0.85);
    expect(heatOfActor()?.heat[middleBack]).toBe(0);

    // Even with a lift selected, swiping to Pull clears chest immediately on the first step.
    await fireEvent.press(button(`${BENCH}, 60 kg, 3 sets of 8`));
    await swipe(-200);
    people.step(Date.now() + 16);
    expect(heatOfActor()?.heat[chest]).toBe(0);
    expect(heatOfActor()?.pump[chest]).toBe(0);
    expect(heatOfActor()?.heat[middleBack]).toBeCloseTo(0.85);
    expect(heatOfActor()?.pump[middleBack]).toBeCloseTo(0.85 * 0.4);
  });

  it("holds routine and lift changes until the GL frame lands and resolves competing switches cleanly", async () => {
    const chest = MUSCLES.indexOf("chest");
    const middleBack = MUSCLES.indexOf("middle_back");
    const quads = MUSCLES.indexOf("quadriceps");
    const heatOfActor = () => {
      const actors = (
        people as unknown as {
          actors: Map<string, { heat: Float32Array }>;
        }
      ).actors;
      return [...actors.values()][0]?.heat;
    };

    await openRoutines();
    people.calm = false;
    const queue: (() => void)[] = [];
    const readySpy = jest
      .spyOn(stageBox, "whenStageReady")
      .mockImplementation((then) => {
        queue.push(then);
        return () => {
          const i = queue.indexOf(then);
          if (i >= 0) queue.splice(i, 1);
        };
      });
    const flushReady = () =>
      act(async () => {
        while (queue.length > 0) queue.shift()?.();
      });

    try {
      // 1. Swipe waits for the GL frame before changing the routine label, while muscles are already Pull's.
      await swipe(-200);
      expect(heatOfActor()?.[middleBack]).toBeCloseTo(0.85);
      expect(heatOfActor()?.[chest]).toBe(0);
      expect(button("Start Push")).toBeTruthy();

      // 2. Tapping a lift while a swipe is pending cancels the swipe and selects the lift cleanly.
      const bench = () => button(`${BENCH}, 60 kg, 3 sets of 8`);
      await fireEvent.press(bench());
      await flushReady();
      expect(button("Start Push")).toBeTruthy();
      expect(bench()).toBeSelected();
      expect(heatOfActor()?.[chest]).toBeCloseTo(0.85);
      expect(heatOfActor()?.[middleBack]).toBe(0);

      // 3. Fast double-tap on a lift before the frame lands toggles cleanly back to unselected.
      await fireEvent.press(bench());
      await fireEvent.press(bench());
      await flushReady();
      expect(bench()).toBeSelected();
      await fireEvent.press(bench());
      await flushReady();
      expect(bench()).not.toBeSelected();

      // 4. Swipe then folder tab tap: folder tab cancels the pending swipe and wins.
      await swipe(-200);
      expect(queue).toHaveLength(1);
      await openFolder("Other, 1 routine");
      await flushReady();
      expect(button("Start Travel")).toBeTruthy();
      expect(heatOfActor()?.[quads]).toBeCloseTo(0.85);
      expect(heatOfActor()?.[middleBack]).toBe(0);

      // 5. Tapping the already-active tick leaves a selected lift's muscles untouched.
      await openFolder("PPL, 2 routines");
      await flushReady();
      await fireEvent.press(bench());
      await flushReady();
      const previewSpy = jest.spyOn(people, "previewHeat");
      const before = heatOfActor()?.slice();
      await fireEvent.press(button("Show Push, 1 of 2"));
      await flushReady();
      expect(previewSpy).not.toHaveBeenCalled();
      expect(bench()).toBeSelected();
      expect(heatOfActor()).toEqual(before);
      previewSpy.mockRestore();
    } finally {
      readySpy.mockRestore();
    }
  });

  it("previews short fast flicks mid-drag and counts 10 rapid swipes without swallowing any", async () => {
    jest
      .mocked(AccessibilityInfo.isReduceMotionEnabled)
      .mockResolvedValue(false);
    const chest = MUSCLES.indexOf("chest");
    const middleBack = MUSCLES.indexOf("middle_back");
    const heatOfActor = () => {
      const actors = (
        people as unknown as {
          actors: Map<string, { heat: Float32Array }>;
        }
      ).actors;
      return [...actors.values()][0]?.heat;
    };

    const rows = seededRows();
    rows.routines.push(
      {
        id: "00000000-0000-4000-8000-0000000000a3",
        ownerId: USER_ID,
        updatedAt: ago(50),
        name: "Legs",
        folderId: PPL,
        position: 2,
        notes: null,
        exercises: [planned(SQUAT, [[100, 5]])],
      },
      {
        id: "00000000-0000-4000-8000-0000000000a4",
        ownerId: USER_ID,
        updatedAt: ago(50),
        name: "Arms",
        folderId: PPL,
        position: 3,
        notes: null,
        exercises: [planned(BENCH, [[60, 8]])],
      },
    );
    await openRoutines({ rows });
    expect(button("Start Push")).toBeTruthy();

    people.calm = false;
    const queue: (() => void)[] = [];
    const readySpy = jest
      .spyOn(stageBox, "whenStageReady")
      .mockImplementation((then) => {
        queue.push(then);
        return () => {
          const i = queue.indexOf(then);
          if (i >= 0) queue.splice(i, 1);
        };
      });
    const flushReady = () =>
      act(async () => {
        while (queue.length > 0) queue.shift()?.();
      });

    try {
      // 1. Short fast flick (|dx| = 40 < FAR = 70, vx = -0.8) previews Pull DURING onMove before release.
      await act(async () => {
        type Node = ReturnType<typeof screen.getByTestId> | string;
        const find = (n: Node): Record<string, unknown> | null => {
          if (typeof n === "string") return null;
          if (n.props.onMoveShouldSetResponder) return n.props;
          for (const child of n.children) {
            const found = find(child);
            if (found) return found;
          }
          return null;
        };
        const on = find(screen.getByTestId("routine")) as Record<
          string,
          (e: unknown) => unknown
        >;
        let last = 0;
        const step = (x: number, dt: number) => {
          jest.setSystemTime(Date.now() + dt);
          const t = Date.now();
          const before = last;
          last = x;
          return {
            nativeEvent: { pageX: 180 + x, pageY: 300, touches: [{}] },
            touchHistory: {
              touchBank: [
                {
                  touchActive: true,
                  startPageX: 180,
                  startPageY: 300,
                  startTimeStamp: 0,
                  previousPageX: 180 + before,
                  previousPageY: 300,
                  previousTimeStamp: t - dt,
                  currentPageX: 180 + x,
                  currentPageY: 300,
                  currentTimeStamp: t,
                },
              ],
              numberActiveTouches: 1,
              indexOfSingleActiveTouch: 0,
              mostRecentTimeStamp: t,
            },
          };
        };
        on.onStartShouldSetResponderCapture?.(step(0, 10));
        const first = step(-15, 25);
        on.onMoveShouldSetResponderCapture?.(first);
        expect(on.onMoveShouldSetResponder?.(first)).toBe(true);
        on.onResponderGrant?.(first);
        on.onResponderMove?.(step(-40, 30));
        // Before finger lift: Pull's muscles are already previewed!
        expect(heatOfActor()?.[middleBack]).toBeCloseTo(0.85);
        expect(heatOfActor()?.[chest]).toBe(0);
        // Cancel drag back without lifting -> restores Push.
        on.onResponderTerminate?.(step(-40, 10));
      });
      expect(heatOfActor()?.[chest]).toBeCloseTo(0.85);
      expect(heatOfActor()?.[middleBack]).toBe(0);
      expect(button("Start Push")).toBeTruthy();

      // 2. 10 rapid swipes in a row while whenStageReady never resolves between them:
      // 0->1->2->3->2->1->0->1->2->3->2 (must land on Legs, index 2, with 0 swallowed).
      const previewSpy = jest.spyOn(people, "previewHeat");
      const dirs: (1 | -1)[] = [1, 1, 1, -1, -1, -1, 1, 1, 1, -1];
      for (const dir of dirs) {
        await swipe(dir === 1 ? -200 : 200);
      }
      // None of the rapid swipes should have called previewHeat(null) on onStart after flushing.
      expect(
        previewSpy.mock.calls.filter(([h]) => h === null).length,
      ).toBeLessThanOrEqual(1);
      previewSpy.mockRestore();
      // Only the 10th swipe is still waiting; flushing it lands on Legs (index 2) with quads lit.
      expect(queue).toHaveLength(1);
      await flushReady();
      expect(button("Start Legs")).toBeTruthy();
      expect(heatOfActor()?.[MUSCLES.indexOf("quadriceps")]).toBeCloseTo(0.85);
      expect(heatOfActor()?.[chest]).toBe(0);

      // 3. Tapping a tick then immediately swiping flushes the tick and steps from the tapped routine.
      await fireEvent.press(button("Show Push, 1 of 4"));
      expect(queue).toHaveLength(1);
      await swipe(-200);
      await flushReady();
      expect(button("Start Pull")).toBeTruthy();
      expect(heatOfActor()?.[middleBack]).toBeCloseTo(0.85);

      // 4. Long drag (> 45% of screen) animates exit further outward, never backwards toward 0.
      const timingSpy = jest.spyOn(Animated, "timing");
      await swipe(-300);
      const exitCall = timingSpy.mock.calls.find(
        ([, cfg]) => cfg && typeof cfg.toValue === "number",
      );
      expect(exitCall?.[1].toValue).toBeLessThanOrEqual(-300);
      timingSpy.mockRestore();
      await flushReady();
      expect(button("Start Legs")).toBeTruthy();
    } finally {
      readySpy.mockRestore();
    }
  });

  it("shows you doing a lift, and its page when nothing draws 3D or a screen reader is on", async () => {
    const router = await openRoutines();
    const bench = () => button(`${BENCH}, 60 kg, 3 sets of 8`);
    expect(bench()).not.toBeSelected();
    await fireEvent.press(bench());
    expect(bench()).toBeSelected();
    expect(router.getPathname()).toBe("/routines");
    await fireEvent.press(bench());
    expect(bench()).not.toBeSelected();

    jest.spyOn(console, "warn").mockImplementation(() => {});
    await act(async () => glFailed(new Error("no GL")));
    // Everything's still there without it.
    expect(button("Start Push")).toBeTruthy();
    await fireEvent.press(bench());
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/exercises/${exerciseId(BENCH)}`),
    );
  });

  it("opens a lift's page with a screen reader, which the 3D says nothing to", async () => {
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValue(true);
    const router = await openRoutines();
    await act(async () => {});
    await fireEvent.press(button(`${BENCH}, 60 kg, 3 sets of 8`));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/exercises/${exerciseId(BENCH)}`),
    );
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValue(false);
  });

  it("has one accent button, and none on Start while a workout runs", async () => {
    await act(async () => changeAppearance({ nav: "material" }));
    const router = await openRoutines();
    const color = () =>
      StyleSheet.flatten(button("Start Push").props.style).backgroundColor;
    expect(color()).toBe(PALETTES.lite.light.accent);
    expect(await themeFaults()).toEqual([]);
    await act(async () =>
      changeAppearance({ ...DEFAULT_APPEARANCE, mode: "dark" }),
    );
    try {
      expect(color()).toBe(PALETTES.lite.dark.accent);
      expect(await themeFaults()).toEqual([]);
    } finally {
      await act(async () => changeAppearance(DEFAULT_APPEARANCE));
    }
    await fireEvent.press(button("Start Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    await act(() => expoRouter.back());
    await fireEvent.press(tab("Routines"));
    await findButton("Start Push");
    expect(color()).not.toBe(PALETTES.lite.light.accent);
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
      await findButton(
        "Push, Monday, Thursday, today, 2 exercises, 5 sets, Heavy first.",
      ),
    ).toBeTruthy();
    await settle();
    expect(net.pushed).toMatchObject([
      { entity: "routine", id: PUSH, fields: { weekdays: [1, 4] } },
    ]);

    // A copy keeps them.
    await fireEvent.press(button("More for Push"));
    await fireEvent.press(await findButton("Duplicate Push"));
    expect(
      await findButton(/^Push \(Copy\), Monday, Thursday, today, /),
    ).toBeTruthy();
    await turnTo("Push");

    // Clearing them all makes it unscheduled again.
    await fireEvent.press(
      button(
        "Push, Monday, Thursday, today, 2 exercises, 5 sets, Heavy first.",
      ),
    );
    await screen.findByLabelText("Routine name");
    expect(on()).toEqual(["Monday", "Thursday"]);
    await fireEvent.press(day("Monday"));
    await fireEvent.press(day("Thursday"));
    await fireEvent.press(button("Save"));
    expect(
      await findButton("Push, Not done yet, 2 exercises, 5 sets, Heavy first."),
    ).toBeTruthy();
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
    await turnTo("Pull");
    await fireEvent.press(await findButton("More for Pull"));
    await fireEvent.press(button("Duplicate Pull"));
    await settle();
    await fireEvent.press(tab("Workout"));
    await fireEvent.press(await findButton("Choose a workout"));
    await fireEvent.press(await findButton("Pull (Copy)"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(openWorkouts()).toMatchObject([{ title: "Pull (Copy)" }]);
  });

  it("shows pulled folders as tabs, and one routine with its lifts", async () => {
    await openRoutines();
    const folders = () =>
      screen
        .getAllByRole("tab")
        .map((t) => t.props.accessibilityLabel as string)
        .filter((label) => label.includes("routine"));
    expect(folders()).toEqual([
      "PPL, 2 routines",
      "Accessories, 0 routines",
      "Other, 1 routine",
    ]);
    expect(
      button("Push, Not done yet, 2 exercises, 5 sets, Heavy first."),
    ).toBeTruthy();
    expect(button(`${BENCH}, 60 kg, 3 sets of 8`)).toBeTruthy();
    expect(button(`${DB_BENCH}, 22.5 kg, 2 sets of 10`)).toBeTruthy();
    expect(screen.getByText("Not done yet")).toBeTruthy();
    // Only the first line of notes shows.
    expect(screen.getByText("Heavy first.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Travel, / })).toBeNull();

    // An empty folder has only a way to fill it.
    await openFolder("Accessories, 0 routines");
    expect(screen.getByText("Empty")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Start / })).toBeNull();
    await fireEvent.press(button("New routine in Accessories"));
    await screen.findByLabelText("Routine name");
    expect(button("Folder, Accessories")).toBeTruthy();
    await act(() => expoRouter.back());

    await openFolder("Other, 1 routine");
    expect(button("Travel, Not done yet, 1 exercise, 1 set")).toBeTruthy();
    // Routines in no folder have no folder to change.
    expect(screen.queryByRole("button", { name: /folder$/ })).toBeNull();

    // A routine edited on another device shows after the next pull.
    net.state.routines = net.state.routines.map((r) =>
      r.id === TRAVEL
        ? { ...r, name: "Travel light", updatedAt: new Date().toISOString() }
        : r,
    );
    await net.changed(USER_ID);
    expect(await findButton(/^Travel light, /)).toBeTruthy();
    // And one deleted there makes way for what's left.
    net.state.routines = net.state.routines.filter((r) => r.id !== TRAVEL);
    net.deleted.push({ entity: "routine", id: TRAVEL } as never);
    await net.changed(USER_ID);
    expect(await findButton(/^Push, /)).toBeTruthy();
    expect(folders()).toHaveLength(2);
  });

  it("goes to a routine you just made", async () => {
    const router = await openRoutines();
    await fireEvent.press(button("New"));
    await fireEvent.press(button("New routine"));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Swings",
    );
    // It starts in the folder you were in.
    expect(button("Folder, PPL")).toBeTruthy();
    await fireEvent.press(button("Save"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await findButton("Start Swings")).toBeTruthy();
    expect(screen.getByText("No exercises yet")).toBeTruthy();
    expect(button("Show Swings, 3 of 3")).toBeSelected();
  });

  it("creates, renames and deletes folders, and deleting one keeps its routines", async () => {
    await openRoutines();

    await newFolder();
    const name = await screen.findByLabelText("Folder name");
    expect(button("Create").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(name, "  Arms  ");
    await fireEvent.press(button("Create"));
    expect(
      await screen.findByRole("tab", { name: "Arms, 0 routines" }),
    ).toBeSelected();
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
    expect(
      await screen.findByRole("tab", { name: "Arms & abs, 0 routines" }),
    ).toBeSelected();
    expect(folderRows().map((f) => f.name)).toContain("Arms & abs");
    expect(screen.queryByLabelText("Folder name")).toBeNull();

    await openFolder("PPL, 2 routines");
    await fireEvent.press(button("More for PPL folder"));
    await fireEvent.press(button("Delete PPL folder"));
    expect(askedOnSheet()).toEqual({
      title: "Delete PPL?",
      message: "Its 2 routines stay.",
    });
    await answerSheet("Delete folder");
    // The page stays on the routine it was on, in its new place.
    expect(
      await screen.findByRole("tab", { name: "Other, 3 routines" }),
    ).toBeSelected();
    expect(screen.queryByRole("tab", { name: /^PPL/ })).toBeNull();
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

    // The note field opens from its button.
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
    expect(
      await findButton(/^Push, Not done yet, 2 exercises, 6 sets/),
    ).toBeTruthy();
    // One folder needs no tabs, and can still be renamed.
    expect(screen.queryByRole("tab", { name: /^PPL/ })).toBeNull();
    expect(button("More for PPL folder")).toBeTruthy();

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
    expect(
      await findButton(/^Push A, Not done yet, 2 exercises, 4 sets/),
    ).toBeTruthy();
    // It left the folder, and the page went with it.
    expect(
      screen.getByRole("tab", { name: "Other, 2 routines" }),
    ).toBeSelected();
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

  it("leaves a blank note when Android's back hides the keyboard", async () => {
    await openRoutines({ seeded: false });
    await fireEvent.press(button("New routine"));
    await screen.findByLabelText("Routine name");
    await fireEvent.press(button("Add a note"));
    const field = screen.getByLabelText("Routine notes");
    await fireEvent(field, "focus");
    const blur = jest.mocked(TextInput.prototype.blur).mockClear();
    jest.useFakeTimers();
    try {
      await act(async () => void DeviceEventEmitter.emit("keyboardDidHide"));
      await act(async () => jest.advanceTimersByTime(1000));
    } finally {
      jest.useRealTimers();
    }
    expect(blur).toHaveBeenCalledTimes(1);
    // Jest's `blur` is a mock, so the phone's part is done here.
    await fireEvent(field, "blur");
    expect(screen.queryByLabelText("Routine notes")).toBeNull();
    expect(button("Add a note")).toBeTruthy();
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

  it("stays on a routine that moves, and on one whose folder is deleted", async () => {
    // Travel is today's, so that's where the page would go if it lost its place.
    await openPlanned({ [TRAVEL]: [1] });
    const move = async (name: string, from: string, to: string) => {
      await fireEvent.press(button(`More for ${name}`));
      await fireEvent.press(button(`Folder, ${from}`));
      await fireEvent.press(button(to));
    };
    // Before you picked anything, and after only a folder.
    await move("Travel", "None", "Accessories");
    await screen.findByRole("tab", { name: "Accessories, 1 routine" });
    expect(button("Start Travel")).toBeTruthy();
    await openFolder("PPL, 2 routines");
    await move("Push", "PPL", "Accessories");
    expect(
      await screen.findByRole("tab", { name: "Accessories, 2 routines" }),
    ).toBeSelected();
    expect(button("Start Push")).toBeTruthy();

    await openFolder("PPL, 1 routine");
    await fireEvent.press(button("More for PPL folder"));
    await fireEvent.press(button("Delete PPL folder"));
    await answerSheet("Delete folder");
    expect(
      await screen.findByRole("tab", { name: "Other, 1 routine" }),
    ).toBeSelected();
    expect(button("Start Pull")).toBeTruthy();
  });

  it("edits, duplicates, moves and deletes routines from the menu", async () => {
    const router = await openRoutines();

    await fireEvent.press(button("More for Push"));
    await fireEvent.press(button("Edit Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    await act(() => expoRouter.back());

    await fireEvent.press(button("More for Push"));
    await fireEvent.press(button("Duplicate Push"));
    expect(
      await findButton(/^Push \(Copy\), Not done yet, 2 exercises, 5 sets/),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "PPL, 3 routines" })).toBeSelected();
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
    // The page goes along to the folder it moved to.
    expect(
      await screen.findByRole("tab", { name: "Accessories, 1 routine" }),
    ).toBeSelected();
    expect(button("Start Push (Copy)")).toBeTruthy();
    expect(routineRow("Push (Copy)").folder_id).toBe(EMPTY_FOLDER);

    await openFolder("Other, 1 routine");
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
    expect(screen.queryByRole("tab", { name: /^Other/ })).toBeNull();
    await settle();
    expect(
      net.pushed.filter(
        (op) => op.entity === "routine" && op.kind === "delete",
      ),
    ).toHaveLength(1);

    // The last one gone leaves the one before it.
    await openFolder("PPL, 2 routines");
    await turnTo("Pull");
    await fireEvent.press(button("More for Pull"));
    await fireEvent.press(button("Delete Pull"));
    await answerSheet("Delete");
    expect(await findButton("Start Push")).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("turns to a copy once it's in the list, also when the first read after it fails", async () => {
    await openRoutines();
    await turnTo("Pull");
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await fireEvent.press(button("More for Pull"));
    mockFailRoutineReads = true;
    await fireEvent.press(button("Duplicate Pull"));
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    await settle();
    expect(button("Start Pull")).toBeTruthy();
    mockFailRoutineReads = false;
    net.state.routines = net.state.routines.map((r) =>
      r.id === TRAVEL ? { ...r, updatedAt: new Date().toISOString() } : r,
    );
    await net.changed(USER_ID);
    expect(await findButton("Start Pull (Copy)")).toBeTruthy();

    // The tab you're on already doesn't go back to the first one.
    await fireEvent.press(screen.getByRole("tab", { name: /^PPL, / }));
    expect(button("Start Pull (Copy)")).toBeTruthy();
  });

  it("stays on what you look at when a copy comes late", async () => {
    await openRoutines();
    await turnTo("Pull");
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await fireEvent.press(button("More for Pull"));
    mockFailRoutineReads = true;
    await fireEvent.press(button("Duplicate Pull"));
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    await settle();
    await turnTo("Push");
    mockFailRoutineReads = false;
    await net.changed(USER_ID);
    expect(await findButton(/^Show Pull \(Copy\), /)).toBeTruthy();
    expect(button("Start Push")).toBeTruthy();
  });

  it("keeps to the routine that takes a deleted one's place when more come in", async () => {
    await openRoutines();
    await openFolder("PPL, 2 routines");
    await fireEvent.press(button("More for Push"));
    await fireEvent.press(button("Delete Push"));
    await answerSheet("Delete");
    expect(await findButton("Start Pull")).toBeTruthy();
    await settle();

    // Another device puts one before it and one after it.
    const pull = net.state.routines.find((r) => r.name === "Pull");
    if (!pull) throw new Error("no Pull");
    const at = new Date().toISOString();
    const added = (id: string, name: string, position: number) => ({
      ...pull,
      id,
      name,
      position,
      updatedAt: at,
    });
    net.state.routines = [
      added("0192a000-0000-7000-8000-00000000d001", "Arms", pull.position - 1),
      ...net.state.routines,
      added("0192a000-0000-7000-8000-00000000d002", "Legs", pull.position + 1),
    ] as typeof net.state.routines;
    await net.changed(USER_ID);
    expect(
      await screen.findByRole("tab", { name: "PPL, 3 routines" }),
    ).toBeSelected();
    expect(button("Show Pull, 2 of 3")).toBeSelected();
    expect(button("Start Pull")).toBeTruthy();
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
    await turnTo("Pull");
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
    await openFolder("Other, 1 routine");
    await doubleTap(button("Start Travel"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(openWorkouts()).toHaveLength(1);
    expect(alertSpy).not.toHaveBeenCalled();

    // The workout replaced Routines, so leaving it goes home.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await fireEvent.press(tab("Routines"));
    await fireEvent.press(await findButton("New"));
    await fireEvent.press(button("New routine"));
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
    await turnTo("Pull");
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
    await turnTo("Pull");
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
    await newFolder();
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
    expect(
      await screen.findByRole("tab", { name: "Arms, 0 routines" }),
    ).toBeSelected();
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
