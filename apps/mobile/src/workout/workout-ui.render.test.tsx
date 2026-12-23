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
  type PullOwner,
  type PullResponse,
  type PullWorkout,
  type PushRequest,
  type PushResponse,
  type Uuid,
} from "@lite/core";
import { userEvent } from "@testing-library/react-native";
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
import { AccessibilityInfo, AppState } from "react-native";
import { askQuestion, tell } from "@/iron/sheet";
import { setSession } from "./session";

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

// The app's own dialogs still show. This only counts them.
jest.mock("@/iron/sheet", () => {
  const actual =
    jest.requireActual<typeof import("@/iron/sheet")>("@/iron/sheet");
  return {
    ...actual,
    askQuestion: jest.fn(actual.askQuestion),
    tell: jest.fn(actual.tell),
  };
});

const NOW = Date.parse("2026-06-17T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const SERVER_URL = "https://lite.example.test";
const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const exerciseId = (name: string) => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise ${name}`);
  return e.id;
};
const BENCH_NAME = "Barbell Bench Press - Medium Grip";
const ROW_NAME = "Bent Over Barbell Row";
const BENCH = exerciseId(BENCH_NAME);
const ROW = exerciseId(ROW_NAME);

const ACTIVE: Uuid = "0193c8a1-0000-7000-8000-0000000000a0";
const BENCH_ENTRY: Uuid = "0193c8a1-0000-7000-8000-0000000000e1";
const ROW_ENTRY: Uuid = "0193c8a1-0000-7000-8000-0000000000e2";
const SET_DONE: Uuid = "0193c8a1-0000-7000-8000-0000000000f1";
const SET_HEAVY: Uuid = "0193c8a1-0000-7000-8000-0000000000f2";
const SET_EMPTY: Uuid = "0193c8a1-0000-7000-8000-0000000000f3";
const SET_ROW: Uuid = "0193c8a1-0000-7000-8000-0000000000f4";

type PullSet = PullWorkout["entries"][number]["sets"][number];
const set = (
  id: Uuid,
  position: number,
  kg: number | null,
  reps: number | null,
  doneMinAgo: number | null,
  prKinds: string[] = [],
): PullSet => ({
  id,
  position,
  type: "normal",
  weightG: kg === null ? null : kg * 1000,
  reps,
  durationS: null,
  distanceM: null,
  rpe: null,
  completedAt: doneMinAgo === null ? null : ago(doneMinAgo),
  prKinds,
});

/** Last week's upper day, so today's bench has history to beat. */
function lastWeek(): PullWorkout {
  const start = 7 * 24 * 60;
  return {
    id: "0193c8a1-0000-7000-8000-0000000000b0",
    ownerId: USER_ID,
    updatedAt: ago(start - 50),
    title: "Upper",
    notes: null,
    startedAt: ago(start),
    finishedAt: ago(start - 50),
    routineId: null,
    source: "app",
    entries: [
      {
        id: "0193c8a1-0000-7000-8000-0000000000b1",
        exerciseId: BENCH,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [
          set("0193c8a1-0000-7000-8000-0000000000b2", 0, 80, 5, start - 10),
          set("0193c8a1-0000-7000-8000-0000000000b3", 1, 80, 5, start - 15),
        ],
      },
    ],
  };
}

/** Today's open workout, started on another phone: bench (one done, one heavy, one empty) then rows. */
function active(benchDonePrKinds: string[] = []): PullWorkout {
  return {
    id: ACTIVE,
    ownerId: USER_ID,
    updatedAt: ago(5),
    title: "Upper",
    notes: null,
    startedAt: ago(20),
    finishedAt: null,
    routineId: null,
    source: "app",
    entries: [
      {
        id: BENCH_ENTRY,
        exerciseId: BENCH,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [
          set(SET_DONE, 0, 80, 5, 10, benchDonePrKinds),
          set(SET_HEAVY, 1, 90, 5, null),
          set(SET_EMPTY, 2, null, null, null),
        ],
      },
      {
        id: ROW_ENTRY,
        exerciseId: ROW,
        position: 1,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [set(SET_ROW, 0, null, null, null)],
      },
    ],
  };
}

interface FakeSocket extends LiveSocket {
  closed: boolean;
}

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

function installFakeServer() {
  let rev = 0;
  sockets.length = 0;
  const owners: PullOwner[] = [
    { userId: USER_ID, self: true, displayName: "alex", friendsSince: null },
  ];
  const server = {
    workouts: [lastWeek(), active()] as PullWorkout[],
    /** Rows the next pull after the first one brings, once. */
    next: [] as PullWorkout[],
  };
  const unhandled: string[] = [];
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
      if (url.pathname === "/v1/meta")
        return json(200, {
          version: "test",
          commit: "test",
          protocolVersion: PROTOCOL_VERSION,
          minProtocolVersion: PROTOCOL_VERSION,
        });
      if (url.pathname === "/v1/sync/push" && method === "POST") {
        const req = JSON.parse(init?.body ?? "{}") as PushRequest;
        rev += 1;
        const res: PushResponse = {
          rev,
          results: req.ops.map((op) => ({ opId: op.opId, status: "applied" })),
        };
        return json(200, res);
      }
      if (url.pathname === "/v1/sync/pull") {
        const first = url.searchParams.get("cursor") === null;
        const workouts = first ? server.workouts : server.next;
        if (!first) server.next = [];
        const res: PullResponse = {
          serverTime: new Date(Date.now()).toISOString(),
          owners,
          profile: null,
          workouts,
          customExercises: [],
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
    server,
    unhandled,
    /** The server says your data changed, as /v1/live does, and the app pulls. */
    async changed() {
      const socket = sockets.filter((s) => !s.closed).at(-1);
      if (!socket) throw new Error("no open live socket");
      await act(async () => {
        socket.onmessage?.({
          data: JSON.stringify({ t: "changed", owner: USER_ID }),
        });
      });
      await act(() => jest.advanceTimersByTimeAsync(1_500));
    },
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
    },
  };
}

const db = () => {
  if (!mockSqliteDb) throw new Error("no db");
  return mockSqliteDb;
};
const row = (sql: string, ...params: string[]) =>
  db()
    .prepare(sql)
    .get(...params);

const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** Answers the app's question. It can't be undone, so the button has to be held. */
async function hold(title: string, message: string | null, confirm: string) {
  expect(await screen.findByRole("header", { name: title })).toBeTruthy();
  if (message !== null) expect(screen.getByText(message)).toBeTruthy();
  await userEvent.longPress(button(confirm), { duration: 700 });
}

const openOptions = () => fireEvent.press(button("Workout options"));
/** Taps above the drawer. iOS screen readers can't reach that, so it counts as hidden. */
const closeDrawer = () =>
  fireEvent.press(
    screen.getByRole("button", { name: "Close", includeHiddenElements: true }),
  );

/** Reads the set count off the workout's drawer, then closes it. */
async function expectProgress(label: string) {
  await openOptions();
  expect(await screen.findByLabelText(label)).toBeTruthy();
  await closeDrawer();
  expect(screen.queryByLabelText(label)).toBeNull();
}

const setRow = (id: Uuid) => ({
  ...row("SELECT weight_g, reps, completed_at FROM sets WHERE id = ?", id),
});

describe("active workout", () => {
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
    jest.mocked(askQuestion).mockClear();
    jest.mocked(tell).mockClear();
    // It outlives the screen, so a rest from the last test would still run.
    setSession({ parked: false, rest: null, running: null, at: null });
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

  async function open() {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    // Bench has the next set, so it's the one on the bar.
    expect(
      await screen.findByRole("button", { name: BENCH_NAME }),
    ).toBeTruthy();
    return router;
  }

  it("edits the title and notes, reorders exercises, overrides rest and adds an exercise note", async () => {
    await open();
    await openOptions();
    expect(screen.getByLabelText("1 of 4 sets done")).toBeTruthy();

    const title = screen.getByLabelText("Workout title");
    await fireEvent.changeText(title, "Upper A");
    await fireEvent(title, "blur");
    await waitFor(() =>
      expect(row("SELECT title FROM workouts WHERE id = ?", ACTIVE)).toEqual({
        title: "Upper A",
      }),
    );

    const notes = screen.getByLabelText("Workout notes");
    await fireEvent.changeText(notes, "Shoulder felt fine");
    await fireEvent(notes, "blur");
    await waitFor(() =>
      expect(row("SELECT notes FROM workouts WHERE id = ?", ACTIVE)).toEqual({
        notes: "Shoulder felt fine",
      }),
    );

    // Bench is first, so it can only move down.
    const order = () =>
      db()
        .prepare(
          "SELECT id FROM exercise_entries WHERE workout_id = ? ORDER BY position",
        )
        .all(ACTIVE);
    const grip = () =>
      screen.getByRole("adjustable", { name: `Move ${BENCH_NAME}` });
    expect(grip()).toHaveAccessibilityValue({ text: "1 of 2" });
    // It's at the top, so down is the only way to go.
    expect(
      grip().props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toEqual(["increment"]);
    expect(order()).toEqual([{ id: BENCH_ENTRY }, { id: ROW_ENTRY }]);
    await userEvent.accessibilityAction(grip(), "increment");
    await waitFor(() =>
      expect(order()).toEqual([{ id: ROW_ENTRY }, { id: BENCH_ENTRY }]),
    );
    await waitFor(() =>
      expect(grip()).toHaveAccessibilityValue({ text: "2 of 2" }),
    );

    // Rest override, from the exercise's menu.
    await fireEvent.press(button(`${ROW_NAME}, 0 of 1 sets done`));
    await fireEvent.press(button(`${ROW_NAME} options`));
    expect(screen.getByRole("radio", { name: "Auto" })).toBeChecked();
    await fireEvent.press(screen.getByRole("radio", { name: "2:00" }));
    await waitFor(() =>
      expect(
        row(
          "SELECT rest_seconds FROM exercise_entries WHERE id = ?",
          ROW_ENTRY,
        ),
      ).toEqual({ rest_seconds: 120 }),
    );
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "2:00" })).toBeChecked(),
    );

    // An exercise note.
    const note = screen.getByLabelText(`${ROW_NAME} note`);
    await fireEvent.changeText(note, "Strap on");
    await fireEvent(note, "blur");
    await waitFor(() =>
      expect(
        row("SELECT notes FROM exercise_entries WHERE id = ?", ROW_ENTRY),
      ).toEqual({ notes: "Strap on" }),
    );
  });

  it("logs a planned set with one press", async () => {
    await open();
    expect(setRow(SET_HEAVY)).toEqual({
      weight_g: 90_000,
      reps: 5,
      completed_at: null,
    });
    const pressedAt = Date.now();
    await fireEvent.press(button("Set 2 done"));
    await waitFor(() =>
      expect(setRow(SET_HEAVY)).toEqual({
        weight_g: 90_000,
        reps: 5,
        completed_at: expect.any(String),
      }),
    );
    const at = Date.parse(String(setRow(SET_HEAVY).completed_at));
    expect(at).toBeGreaterThanOrEqual(pressedAt);
    expect(at).toBeLessThanOrEqual(Date.now());
    // Only that set.
    expect(setRow(SET_EMPTY)).toEqual({
      weight_g: null,
      reps: null,
      completed_at: null,
    });
    await expectProgress("2 of 4 sets done");
    expect(tell).not.toHaveBeenCalled();
  });

  it("logs one set for a double tap", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    // The next set is already on the bar, so the same spot would log it.
    await fireEvent.press(
      await screen.findByRole("button", { name: "Set 3 done" }),
    );
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(setRow(SET_EMPTY)).toMatchObject({ completed_at: null });
    await act(() => jest.advanceTimersByTimeAsync(500));
    await fireEvent.press(button("Set 3 done"));
    await waitFor(() =>
      expect(setRow(SET_EMPTY)).toMatchObject({
        completed_at: expect.any(String),
      }),
    );
  });

  it("moves on once an exercise has no sets left", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("tab", { name: BENCH_NAME })).toBeSelected();
    await fireEvent.press(button("Set 3 done"));
    await waitFor(() =>
      expect(setRow(SET_EMPTY)).toMatchObject({
        completed_at: expect.any(String),
      }),
    );
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("tab", { name: ROW_NAME })).toBeSelected();
    expect(button("Set 1 done")).toBeTruthy();
  });

  it("keeps what you picked right after a set, and when you leave and come back", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    await screen.findByRole("button", { name: "Set 3 done" });
    await fireEvent.press(screen.getByRole("tab", { name: ROW_NAME }));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("tab", { name: ROW_NAME })).toBeSelected();

    await fireEvent.press(button("Leave the workout running"));
    await fireEvent.press(
      await screen.findByRole("button", {
        name: new RegExp(`^Back to your workout\\. ${ROW_NAME}, `),
      }),
    );
    expect(await screen.findByRole("tab", { name: ROW_NAME })).toBeSelected();
  });

  it("moves on when you leave right after an exercise's last set", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    await fireEvent.press(button("Set 3 done"));
    await waitFor(() =>
      expect(setRow(SET_EMPTY)).toMatchObject({
        completed_at: expect.any(String),
      }),
    );
    // Before the bar has settled.
    await act(() => jest.advanceTimersByTimeAsync(50));
    await fireEvent.press(button("Leave the workout running"));
    await fireEvent.press(
      await screen.findByRole("button", {
        name: new RegExp(`^Back to your workout\\. ${ROW_NAME}, `),
      }),
    );
    expect(await screen.findByRole("tab", { name: ROW_NAME })).toBeSelected();
  });

  it("logs the weight and reps you changed on the set control", async () => {
    await open();
    const weight = () => screen.getByRole("adjustable", { name: "Weight" });
    expect(weight()).toHaveAccessibilityValue({ text: "90 kg" });
    // Each step is the smallest pair of plates, twice.
    await userEvent.accessibilityAction(weight(), "increment");
    await userEvent.accessibilityAction(weight(), "increment");
    expect(weight()).toHaveAccessibilityValue({ text: "100 kg" });
    await userEvent.accessibilityAction(weight(), "decrement");
    expect(weight()).toHaveAccessibilityValue({ text: "95 kg" });

    await fireEvent.press(button("One rep more"));
    await fireEvent.press(button("One rep more"));
    expect(screen.getByLabelText("7 reps")).toBeTruthy();
    await fireEvent.press(button("One rep less"));
    expect(screen.getByLabelText("6 reps")).toBeTruthy();

    // Straight on to logging, before the change had time to save itself.
    expect(setRow(SET_HEAVY)).toMatchObject({ weight_g: 90_000, reps: 5 });
    await fireEvent.press(button("Set 2 done"));
    await waitFor(() =>
      expect(setRow(SET_HEAVY)).toEqual({
        weight_g: 95_000,
        reps: 6,
        completed_at: expect.any(String),
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: /^Set 2, Normal, 95 kg × 6, done/,
      }),
    ).toBeTruthy();
    expect(tell).not.toHaveBeenCalled();
  });

  it("changes a set's type from its options and deletes a set", async () => {
    await open();
    const setOptions = (name: string | RegExp) =>
      userEvent.accessibilityAction(button(name), "longpress");

    await setOptions("Set 2, Normal, 90 kg × 5");
    expect(button("Normal")).toBeSelected();
    await fireEvent.press(button("Warm-up"));
    await waitFor(() =>
      expect(row("SELECT type FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        type: "warmup",
      }),
    );
    // Warm-ups get a W, and the next normal set counts on from 1.
    expect(
      await screen.findByRole("button", { name: /^Set W, Warm-up, / }),
    ).toBeTruthy();
    expect(button(/^Set 2, Normal, /)).toBeTruthy();

    await setOptions(/^Set 2, Normal, /);
    await fireEvent.press(button("Delete set"));
    await waitFor(() =>
      expect(
        row("SELECT id FROM sets WHERE id = ?", SET_EMPTY),
      ).toBeUndefined(),
    );
    expect(askQuestion).not.toHaveBeenCalled();
    await expectProgress("1 of 3 sets done");

    // A logged set asks first.
    await setOptions("Set 1, Normal, 80 kg × 5, done");
    await fireEvent.press(button("Delete set"));
    expect(
      await screen.findByRole("header", { name: "Delete this set?" }),
    ).toBeTruthy();
    // A tap isn't an answer.
    await fireEvent.press(button("Delete"));
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(row("SELECT id FROM sets WHERE id = ?", SET_DONE)).toBeDefined();
    await hold("Delete this set?", null, "Delete");
    await waitFor(() =>
      expect(row("SELECT id FROM sets WHERE id = ?", SET_DONE)).toBeUndefined(),
    );
    await expectProgress("0 of 2 sets done");
  });

  it("moves on when you delete an exercise's last open set", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    await userEvent.accessibilityAction(
      button(/^Set 3, Normal, /),
      "longpress",
    );
    await fireEvent.press(button("Delete set"));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: ROW_NAME })).toBeSelected(),
    );
    expect(button("Set 1 done")).toBeTruthy();

    // You can still go back and look.
    await fireEvent.press(screen.getByRole("tab", { name: BENCH_NAME }));
    expect(screen.getByRole("tab", { name: BENCH_NAME })).toBeSelected();
    expect(button("Set 2 not done")).toBeTruthy();

    // One more there is the one in front, not Undo.
    await fireEvent.press(button("Add set"));
    expect(
      await screen.findByRole("button", { name: "Set 3 done" }),
    ).toBeTruthy();
  });

  it("keeps an exercise's options open when the workout moves on under them", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    await fireEvent.press(button("Set 3 done"));
    await screen.findByRole("button", { name: "Set 3 not done" });
    await fireEvent.press(button(`${BENCH_NAME} options`));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(button(`Remove ${BENCH_NAME}`)).toBeTruthy();
  });

  it("asks before removing an exercise with logged sets", async () => {
    await open();
    // A note typed but never blurred goes with the exercise, without an error.
    await fireEvent.press(button(`${BENCH_NAME} options`));
    await fireEvent.changeText(
      await screen.findByLabelText(`${BENCH_NAME} note`),
      "Typed, then removed",
    );
    await fireEvent.press(button(`Remove ${BENCH_NAME}`));
    await hold(`Remove ${BENCH_NAME}?`, "1 logged set", "Remove");
    await waitFor(() =>
      expect(
        row("SELECT id FROM exercise_entries WHERE id = ?", BENCH_ENTRY),
      ).toBeUndefined(),
    );
    await expectProgress("0 of 1 sets done");
    expect(tell).not.toHaveBeenCalled();

    // Rows has nothing logged, so it goes without asking.
    expect(askQuestion).toHaveBeenCalledTimes(1);
    await fireEvent.press(button(`${ROW_NAME} options`));
    await fireEvent.press(button(`Remove ${ROW_NAME}`));
    await waitFor(() =>
      expect(
        row("SELECT id FROM exercise_entries WHERE id = ?", ROW_ENTRY),
      ).toBeUndefined(),
    );
    // Nothing left but the big plus.
    expect(await screen.findByText("Exercise")).toBeTruthy();
    expect(screen.queryByRole("button", { name: ROW_NAME })).toBeNull();
    expect(askQuestion).toHaveBeenCalledTimes(1);
  });

  it("celebrates a PR from a live tap, and never from a pull", async () => {
    const haptics = require("expo-haptics") as {
      notificationAsync: jest.Mock;
    };
    haptics.notificationAsync.mockClear();
    const moment = () => screen.queryByRole("alert", { name: /^PR: / });
    await open();
    expect(moment()).toBeNull();

    // 90 kg × 5 beats last week's 80 kg × 5.
    await fireEvent.press(button("Set 2 done"));
    const pr = await screen.findByRole("alert", {
      name: "PR: Weight, e1RM, Volume",
    });
    expect(within(pr).getByText("90 kg × 5")).toBeTruthy();
    expect(button("Set 2, Normal, 90 kg × 5, done, PR")).toBeTruthy();
    expect(haptics.notificationAsync).toHaveBeenCalledWith("Success");
    expect(haptics.notificationAsync).toHaveBeenCalledTimes(1);

    await userEvent.longPress(pr);
    expect(moment()).toBeNull();

    // Another phone gives the first set a PR. Its tag turns brass; the bell stays quiet.
    net.server.next = [
      { ...active(["reps"]), updatedAt: new Date(NOW + 1000).toISOString() },
    ];
    await net.changed();
    expect(
      await screen.findByRole("button", {
        name: "Set 1, Normal, 80 kg × 5, done, PR",
      }),
    ).toBeTruthy();
    expect(moment()).toBeNull();
    expect(haptics.notificationAsync).toHaveBeenCalledTimes(1);
  });

  it("hides the PR on its own after a few seconds", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    expect(await screen.findByRole("alert", { name: /^PR: / })).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(6_500));
    expect(screen.queryByRole("alert", { name: /^PR: / })).toBeNull();
  });

  it("puts the PR away when you move to another exercise", async () => {
    await open();
    await fireEvent.press(button("Set 2 done"));
    expect(await screen.findByRole("alert", { name: /^PR: / })).toBeTruthy();
    await fireEvent.press(screen.getByRole("tab", { name: ROW_NAME }));
    expect(screen.queryByRole("alert", { name: /^PR: / })).toBeNull();
    expect(screen.getByRole("tab", { name: ROW_NAME })).toBeSelected();
  });

  it("finishes after naming the sets it drops, then opens the summary", async () => {
    const router = await open();
    await openOptions();
    // A note typed with the keyboard still up, never blurred, still saves.
    await fireEvent.changeText(
      await screen.findByLabelText("Workout notes"),
      "Typed then finished",
    );
    await fireEvent.press(button("Finish workout"));
    await hold("Drop 3 sets you didn't do?", null, "Finish");
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${ACTIVE}`),
    );
    expect(await screen.findByLabelText(/^Against Upper: /)).toBeTruthy();
    expect(
      row(
        "SELECT finished_at IS NOT NULL AS done FROM workouts WHERE id = ?",
        ACTIVE,
      ),
    ).toEqual({ done: 1 });
    expect(row("SELECT notes FROM workouts WHERE id = ?", ACTIVE)).toEqual({
      notes: "Typed then finished",
    });
  });

  it("finishes without covering a screen the user opened meanwhile", async () => {
    const router = await open();
    await openOptions();
    await fireEvent.press(button("Finish workout"));
    // The user moves on before the finish lands, as a slow write lets them.
    await act(async () => {
      expoRouter.push("/exercises");
    });
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    await hold("Drop 3 sets you didn't do?", null, "Finish");
    await waitFor(() =>
      expect(
        row(
          "SELECT finished_at IS NOT NULL AS done FROM workouts WHERE id = ?",
          ACTIVE,
        ),
      ).toEqual({ done: 1 }),
    );
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(router.getPathname()).toBe("/exercises");
  });

  it("discards the workout after confirming and goes back to Home", async () => {
    await open();
    await openOptions();
    // A title typed but never blurred goes with the workout, without an error.
    await fireEvent.changeText(
      screen.getByLabelText("Workout title"),
      "Typed, then discarded",
    );
    await fireEvent.press(button("Discard workout"));
    await hold("Throw this workout away?", "1 logged set", "Discard");
    expect(
      await screen.findByRole("button", { name: "Start empty workout" }),
    ).toBeTruthy();
    expect(row("SELECT id FROM workouts WHERE id = ?", ACTIVE)).toBeUndefined();
    expect(tell).not.toHaveBeenCalled();
  });
});
