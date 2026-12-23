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
import { getSession, setSession } from "@/workout/session";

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
const TABS = ["Workout", "Routines", "Friends", "Settings"];
/** The bar's container isn't an accessibility element, so look for its tabs. */
const barTabs = () =>
  TABS.filter((name) => screen.queryByRole("tab", { name }) !== null);
const tabBarShown = () => barTabs().length === TABS.length;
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
/** Destructive answers are held, not tapped. */
const hold = (name: string) => fireEvent(button(name), "longPress");
/**
 * What a screen reader sends for an action the element offers. Called on the
 * element itself, because fireEvent drops every event on a view that also
 * takes drags.
 */
const a11yAction = (
  element: ReturnType<typeof button>,
  name: "increment" | "decrement" | "longpress",
) =>
  act(async () => {
    expect(element.props.accessibilityActions).toContainEqual(
      expect.objectContaining({ name }),
    );
    element.props.onAccessibilityAction({ nativeEvent: { actionName: name } });
  });
/** The empty rack has its own New routine button under the one in the header. */
const pressNewRoutine = async () => {
  const [first] = await screen.findAllByRole("button", { name: "New routine" });
  await fireEvent.press(first as ReturnType<typeof button>);
};
/** The backdrop above a sheet. The query hides it, since the sheet is modal. */
const closeSheet = () =>
  fireEvent.press(
    screen.getByRole("button", { name: "Close", includeHiddenElements: true }),
  );
/** A planned set's tag in the editor, by everything it reads out. */
const setTag = (exercise: string, n: number, rest: string) =>
  button(`${exercise} set ${n}, ${rest}`);
/** Types a weight with the app's own number pad, on the set being loaded. */
const typeWeight = async (digits: string) => {
  await fireEvent.press(button(/^[\d.]+ kg$/));
  for (const key of digits)
    await fireEvent.press(button(key === "." ? "Point" : key));
  await fireEvent.press(button("OK"));
};
const pressTimes = async (name: string, times: number) => {
  for (let i = 0; i < times; i++) await fireEvent.press(button(name));
};
/** Lets the loaded bar save what's on it. */
const barSettles = () => act(() => jest.advanceTimersByTimeAsync(500));
/** Lets queued sync pushes and pulls run. */
const settle = () => act(() => jest.advanceTimersByTimeAsync(2_000));

describe("routines, folders and the tab bar", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  /** Nothing interrupted: no system alert, and none of the app's own notices or questions. */
  const expectNoDialog = (inline: string[] = []) => {
    expect(alertSpy).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("alert").map((a) => a.props.children)).toEqual(
      inline,
    );
    expect(screen.queryByRole("header", { name: /\?$|already/ })).toBeNull();
  };

  beforeEach(() => {
    mockFailRoutineReads = false;
    setSession({ parked: false, rest: null, running: null });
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

  /** Opens the app with the seeded folders and routines already on the server. */
  async function openRoutines({ seeded = true } = {}) {
    if (seeded) Object.assign(net.state, seededRows());
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await findButton("Start empty workout");
    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    if (seeded) await findButton(/^Push, /);
    else await screen.findByText("Empty rack");
    return router;
  }

  it("shows the tab bar on the four tabs, swaps tabs without stacking them, and hides it on pushed screens", async () => {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await findButton("Start empty workout");
    expect(tabBarShown()).toBe(true);
    expect(tabSelected("Workout")).toBe(true);
    expect(tabSelected("Routines")).toBe(false);

    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(tabSelected("Routines")).toBe(true);
    expect(await screen.findByText("Empty rack")).toBeTruthy();
    // Home stays underneath, so back goes there.
    expect(expoRouter.canGoBack()).toBe(true);

    await fireEvent.press(tab("Friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(tabSelected("Friends")).toBe(true);
    expect(await screen.findByText("Nobody here yet")).toBeTruthy();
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
    expect(await findButton("Start empty workout")).toBeTruthy();

    // A pushed screen hides the bar; going back shows it again.
    await act(() => expoRouter.push("/exercises"));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    expect(barTabs()).toEqual([]);
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(tabBarShown()).toBe(true);

    await fireEvent.press(tab("Routines"));
    await pressNewRoutine();
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    expect(barTabs()).toEqual([]);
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

  it("lists pulled folders and routines with their counts, and folds a folder away", async () => {
    await openRoutines();
    expect(button("PPL folder, 2 routines")).toBeTruthy();
    expect(button("Accessories folder, 0 routines")).toBeTruthy();
    expect(button("Push, 2 exercises · 5 sets")).toBeTruthy();
    expect(button("Pull, 1 exercise · 1 set")).toBeTruthy();
    expect(button("Travel, 1 exercise · 1 set")).toBeTruthy();
    expect(button("New routine in Accessories")).toBeTruthy();

    expect(
      button("PPL folder, 2 routines").props.accessibilityState?.expanded,
    ).toBe(true);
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
    expect(button("Save").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(name, "  Arms  ");
    await fireEvent.press(button("Save"));
    expect(await findButton("Arms folder, 0 routines")).toBeTruthy();
    expect(folderRows().map((f) => f.name)).toEqual([
      "PPL",
      "Accessories",
      "Arms",
    ]);

    await fireEvent.press(button("More for Arms folder"));
    await fireEvent.press(button("Rename"));
    const rename = await screen.findByLabelText("Folder name");
    expect(rename.props.value).toBe("Arms");
    await fireEvent.changeText(rename, "Arms & abs");
    await fireEvent.press(button("Save"));
    expect(await findButton("Arms & abs folder, 0 routines")).toBeTruthy();
    expect(folderRows().map((f) => f.name)).toContain("Arms & abs");

    await fireEvent.press(button("More for PPL folder"));
    await fireEvent.press(button("Delete"));
    expect(
      await screen.findByRole("header", { name: "Delete PPL?" }),
    ).toBeTruthy();
    expect(screen.getByText("Its routines stay.")).toBeTruthy();
    // A tap isn't enough to delete.
    await fireEvent.press(button("Delete"));
    expect(folderRows().map((f) => f.name)).toContain("PPL");
    await hold("Delete");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^PPL folder/ })).toBeNull(),
    );
    for (const name of [/^Push, /, /^Pull, /, /^Travel, /])
      expect(button(name)).toBeTruthy();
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
    expectNoDialog();
  });

  it("creates a routine with picked exercises, set types, rest, notes and a new folder", async () => {
    const router = await openRoutines({ seeded: false });
    await pressNewRoutine();
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));

    // Nothing saves without a name.
    await fireEvent.press(button("Create routine"));
    expect(await screen.findByText("Give it a name.")).toBeTruthy();
    expect(routineRows()).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText("Routine name"), "Push");
    expect(screen.queryByText("Give it a name.")).toBeNull();

    // A folder made here is picked for the routine.
    await fireEvent.press(button("Folder: none"));
    expect(button("No folder").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(button("Create folder"));
    await fireEvent.changeText(
      await screen.findByLabelText("Folder name"),
      "PPL",
    );
    await fireEvent.press(button("Save"));
    expect(await findButton("Folder: PPL")).toBeTruthy();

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

    expect(await findButton(`${BENCH} options`)).toBeTruthy();
    expect(button(`${DB_BENCH} options`)).toBeTruthy();

    // Loading set 1 plans the sets after it too, until they differ.
    await fireEvent.press(button(new RegExp(`^${BENCH} set 1, Normal`)));
    await typeWeight("40");
    await barSettles();
    await pressTimes("One rep more", 10);
    await barSettles();
    await fireEvent.press(tab("Set 2"));
    await typeWeight("62.5");
    await barSettles();
    await pressTimes("One rep less", 4);
    await fireEvent.press(button("Done"));
    expect(setTag(BENCH, 1, "Normal, 40 kg, 10 reps")).toBeTruthy();
    expect(setTag(BENCH, 2, "Normal, 62.5 kg, 6 reps")).toBeTruthy();
    expect(setTag(BENCH, 3, "Normal, 62.5 kg, 6 reps")).toBeTruthy();

    // Set 1 is a warm-up, set 3 goes, and the barbell rests 2 minutes.
    await fireEvent(setTag(BENCH, 1, "Normal, 40 kg, 10 reps"), "longPress");
    await fireEvent.press(await findButton("Warm-up"));
    await findButton(`${BENCH} set 1, Warm-up, 40 kg, 10 reps`);
    await a11yAction(setTag(BENCH, 3, "Normal, 62.5 kg, 6 reps"), "longpress");
    await fireEvent.press(await findButton("Remove set"));
    expect(
      screen.queryByRole("button", { name: new RegExp(`^${BENCH} set 3`) }),
    ).toBeNull();
    await fireEvent.press(button(`${BENCH} options`));
    await fireEvent.changeText(
      await screen.findByLabelText(`Notes for ${BENCH}`),
      "Pause the last rep",
    );
    await fireEvent.press(screen.getByRole("radio", { name: "2:00" }));
    expect(screen.getByRole("radio", { name: "2:00" })).toBeChecked();
    await closeSheet();

    // Dumbbells first, then the barbell.
    await fireEvent.press(button("Move exercises"));
    const grip = () =>
      screen.getByRole("adjustable", { name: `Move ${DB_BENCH}` });
    expect(grip().props.accessibilityValue).toEqual({ text: "2 of 2" });
    await a11yAction(grip(), "decrement");
    expect(grip().props.accessibilityValue).toEqual({ text: "1 of 2" });
    // It's at the top, so down is the only way left.
    expect(
      grip().props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toEqual(["increment"]);
    await fireEvent.press(button("Done moving"));

    // A new set copies the last one.
    await fireEvent.press(button(`Add set to ${BENCH}`));
    await fireEvent(setTag(BENCH, 3, "Normal, 62.5 kg, 6 reps"), "longPress");
    await fireEvent.press(await findButton("Remove set"));
    await fireEvent.press(button(`Add set to ${DB_BENCH}`));

    await fireEvent.press(button("Create routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await findButton("Push, 2 exercises · 6 sets")).toBeTruthy();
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
    expect(row.exercises[0]?.sets).toEqual(
      planned(DB_BENCH, [
        [null, null],
        [null, null],
        [null, null],
        [null, null],
      ]).sets,
    );
    await settle();
    expect(net.pushed.some((op) => op.entity === "routine")).toBe(true);
    expectNoDialog();
  });

  it("edits a routine, asks before dropping changes, and saves the new order", async () => {
    const router = await openRoutines();
    await fireEvent.press(button(/^Push, /));
    await waitFor(() => expect(router.getPathname()).toBe("/routines/edit"));
    const name = await screen.findByLabelText("Routine name");
    expect(name.props.value).toBe("Push");
    expect(setTag(BENCH, 1, "Normal, 60 kg, 8 reps")).toBeTruthy();
    expect(button("Folder: PPL")).toBeTruthy();

    // Leaving untouched asks nothing.
    await act(() => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expectNoDialog();

    await fireEvent.press(button(/^Push, /));
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Push A",
    );
    await act(() => expoRouter.back());
    expect(
      await screen.findByRole("header", { name: "Discard your changes?" }),
    ).toBeTruthy();
    // A tap isn't enough to discard.
    await fireEvent.press(button("Discard"));
    expect(router.getPathname()).toBe("/routines/edit");
    await fireEvent.press(button("Keep"));
    expect(router.getPathname()).toBe("/routines/edit");
    expect(screen.getByLabelText("Routine name").props.value).toBe("Push A");

    await fireEvent.press(button("Move exercises"));
    await a11yAction(
      screen.getByRole("adjustable", { name: `Move ${BENCH}` }),
      "increment",
    );
    await fireEvent.press(button("Done moving"));
    await fireEvent(
      setTag(DB_BENCH, 2, "Normal, 22.5 kg, 10 reps"),
      "longPress",
    );
    await fireEvent.press(await findButton("Remove set"));
    await fireEvent.press(button("Folder: PPL"));
    expect(button("PPL").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(button("No folder"));
    await fireEvent.press(button("Save routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await findButton("Push A, 2 exercises · 4 sets")).toBeTruthy();
    expect(button("PPL folder, 1 routine")).toBeTruthy();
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
    await screen.findByRole("header", { name: "Discard your changes?" });
    await hold("Discard");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Push A")).toBeTruthy();
    expect(routineRows().map((r) => r.name)).not.toContain("Nope");
    expectNoDialog();
  });

  it("duplicates, moves and deletes routines from the card menu", async () => {
    await openRoutines();

    await fireEvent.press(button("More for Push"));
    await fireEvent.press(button("Duplicate"));
    expect(
      await findButton(/^Push \(Copy\), 2 exercises · 5 sets/),
    ).toBeTruthy();
    expect(button("PPL folder, 3 routines")).toBeTruthy();
    expect(routineRow("Push (Copy)").exercises).toEqual(
      routineRow("Push").exercises,
    );

    await fireEvent.press(button("More for Push (Copy)"));
    await fireEvent.press(button("Move"));
    expect(button("PPL").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(button("Accessories"));
    expect(await findButton("Accessories folder, 1 routine")).toBeTruthy();
    expect(routineRow("Push (Copy)").folder_id).toBe(EMPTY_FOLDER);

    await fireEvent.press(button("More for Travel"));
    await fireEvent.press(button("Delete"));
    expect(
      await screen.findByRole("header", { name: "Delete Travel?" }),
    ).toBeTruthy();
    // A tap isn't enough to delete.
    await fireEvent.press(button("Delete"));
    expect(routineRows().map((r) => r.name)).toContain("Travel");
    await hold("Delete");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Travel, / })).toBeNull(),
    );
    expect(routineRows().map((r) => r.name)).not.toContain("Travel");
    await settle();
    expect(
      net.pushed.filter(
        (op) => op.entity === "routine" && op.kind === "delete",
      ),
    ).toHaveLength(1);
    expectNoDialog();
  });

  it("starts a workout from a routine, and offers the running one instead of a second", async () => {
    const router = await openRoutines();

    await fireEvent.press(button("Start Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton(BENCH)).toBeTruthy();
    expect(button("Set 1, Normal, 60 kg × 8")).toBeTruthy();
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

    await fireEvent.press(button("Leave the workout running"));
    await fireEvent.press(tab("Routines"));
    await fireEvent.press(await findButton("Start Pull"));
    expect(
      await screen.findByRole("header", {
        name: "You're already in a workout",
      }),
    ).toBeTruthy();
    expect(openWorkouts()).toHaveLength(1);
    // Not now stays here and starts nothing.
    await fireEvent.press(button("Not now"));
    expect(router.getPathname()).toBe("/routines");
    expect(openWorkouts()).toHaveLength(1);

    await fireEvent.press(button("Start Pull"));
    await fireEvent.press(await findButton("Go to workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton(BENCH)).toBeTruthy();
    expect(openWorkouts()).toEqual([workout]);
  });

  it("ignores a double tap on Start and on Save", async () => {
    const router = await openRoutines();
    await doubleTap(button("Start Travel"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await findButton(SQUAT);
    expect(openWorkouts()).toHaveLength(1);
    expectNoDialog();

    await fireEvent.press(button("Leave the workout running"));
    await fireEvent.press(tab("Routines"));
    await pressNewRoutine();
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Once",
    );
    await doubleTap(button("Create routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRows().filter((r) => r.name === "Once")).toHaveLength(1);
    expect(tabBarShown()).toBe(true);
  });

  it("shows a failed list read with a retry, and a failed routine load with a way back", async () => {
    Object.assign(net.state, seededRows());
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    await findButton("Start empty workout");
    mockFailRoutineReads = true;
    await fireEvent.press(tab("Routines"));
    expect(await screen.findByText("Couldn't load routines")).toBeTruthy();
    expect(screen.getByText("Error: disk I/O error")).toBeTruthy();
    // The inline error says it; no alert on top.
    expectNoDialog(["Couldn't load routines"]);
    mockFailRoutineReads = false;
    await fireEvent.press(button("Try again"));
    expect(await findButton(/^Push, /)).toBeTruthy();

    mockFailRoutineReads = true;
    await act(() =>
      expoRouter.push({ pathname: "/routines/edit", params: { id: PUSH } }),
    );
    expect(await screen.findByText("Couldn't load the routine")).toBeTruthy();
    mockFailRoutineReads = false;
    // The arrow in the header and the button under the message are both called Back.
    const backs = screen.getAllByRole("button", { name: "Back" });
    await fireEvent.press(backs.at(-1) as ReturnType<typeof button>);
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
    await fireEvent.press(button("Save routine"));
    expect(
      await screen.findByText("Pick a set type for the sets marked in red."),
    ).toBeTruthy();
    expect(routineRow("Pull").name).toBe("Pull");

    await fireEvent(setTag(ROW, 1, "Set, 60 kg, 3 reps"), "longPress");
    await fireEvent.press(await findButton("Normal"));
    await fireEvent.press(button("Save routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Pull B").exercises[0]?.sets[0]?.type).toBe("normal");
    expectNoDialog();
  });

  it("hides a refused folder name's error once the name changes", async () => {
    await openRoutines();
    await fireEvent.press(button("New folder"));
    const name = await screen.findByLabelText("Folder name");
    // Core refuses a NUL byte in a name.
    await fireEvent.changeText(name, "Arms\u0000");
    await fireEvent.press(button("Save"));
    expect(
      await screen.findByText("Remove the unusual characters."),
    ).toBeTruthy();
    // Sending the same refused name again shows the error again.
    await fireEvent.press(button("Save"));
    expect(
      await screen.findByText("Remove the unusual characters."),
    ).toBeTruthy();
    await fireEvent.changeText(name, "Arms");
    expect(screen.queryByText("Remove the unusual characters.")).toBeNull();
    await fireEvent.press(button("Save"));
    expect(await findButton("Arms folder, 0 routines")).toBeTruthy();
  });

  it("adds picked exercises once even when Add is tapped twice", async () => {
    await openRoutines({ seeded: false });
    await pressNewRoutine();
    await fireEvent.changeText(
      await screen.findByLabelText("Routine name"),
      "Quick",
    );
    await fireEvent.press(button("Add exercises"));
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell squat",
    );
    await fireEvent.press(await findButton(pickerRow(SQUAT)));
    await doubleTap(button("Add 1 exercise"));
    await findButton(`${SQUAT} options`);
    expect(
      screen.getAllByRole("button", { name: `${SQUAT} options` }),
    ).toHaveLength(1);
  });

  it("keeps a running rest timer when switching tabs and back", async () => {
    const router = await openRoutines();
    await fireEvent.press(button("Start Push"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await fireEvent.press(await findButton("Set 1 done"));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(await findButton("Skip rest")).toBeTruthy();
    const { rest } = getSession();
    expect(rest).not.toBeNull();

    await fireEvent.press(button("Leave the workout running"));
    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    await fireEvent.press(tab("Friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await fireEvent.press(tab("Workout"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await fireEvent.press(
      button(
        new RegExp(`^Back to your workout\\. ${BENCH}, 1/5 sets, Resting `),
      ),
    );
    expect(await findButton("Skip rest")).toBeTruthy();
    // The same timer, not a new one.
    expect(getSession().rest).toBe(rest);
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
    await fireEvent.press(button("Save routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    const row = routineRow("Push A");
    expect(row.notes).toBe("Changed on the tablet");
    expect(row.exercises).toHaveLength(2);
  });

  it("keeps a weight and a rep change made in one go", async () => {
    const router = await openRoutines();
    await fireEvent.press(button(/^Pull, /));
    await fireEvent.press(
      await findButton(`${ROW} set 1, Normal, 60 kg, 8 reps`),
    );
    // Both land before the bar settles, then Done saves them together.
    await fireEvent.press(button("Add 2.5 kg each side"));
    await fireEvent.press(button("One rep more"));
    await fireEvent.press(button("Done"));
    await fireEvent.press(await findButton("Save routine"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(routineRow("Pull").exercises[0]?.sets).toEqual(
      planned(ROW, [[65, 9]]).sets,
    );
  });
});
