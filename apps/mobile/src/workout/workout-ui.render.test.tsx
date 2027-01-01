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
  SyncEngine,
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
  within,
} from "expo-router/testing-library";
import {
  AccessibilityInfo,
  Alert,
  Animated,
  AppState,
  DeviceEventEmitter,
  Dimensions,
  Keyboard,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Vibration,
} from "react-native";
import {
  createGestureController,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import * as SafeArea from "react-native-safe-area-context";
import { stage } from "@/iron/stage";
import { Director } from "@/stage/director";
import { people } from "@/stage/engine";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import * as stageBox from "@/stage/stage-box";
import { changeAppearance } from "@/ui/appearance";
import { dragSheet, sheetDrags } from "@/ui/bottom-sheet.testing";
import { answerSheet, askedOnSheet } from "@/ui/confirm-sheet.testing";
import { Haptic } from "@/ui/haptic";
import { glyphs } from "@/ui/icon-glyphs";
import { PALETTES } from "@/ui/palettes";
import { confirmAction } from "@/ui/question";
import * as sizes from "@/ui/size-of";
import { themeFaults } from "@/ui/theme-check";
import { DEFAULT_APPEARANCE } from "@/ui/themes";
import { movesOf, moveTo } from "@/workout/order.testing";
import * as readWorkout from "@/workout/read-workout";
import { forgetStageView } from "@/workout/stage-view";

// The Android notification's native module. The app looks it up here on first import.
const mockRestNotification = {
  show: jest.fn<
    (
      startedAt: number,
      endsAt: number,
      countUp: boolean,
      label: string,
      ended: boolean,
      side: string,
    ) => boolean
  >(() => false),
  setAlerts:
    jest.fn<
      (
        sound: boolean,
        vibration: boolean,
        longVibration: boolean,
        keepRinging: boolean,
      ) => void
    >(),
  endAlerts: jest.fn(),
  exactAlarmsOff: jest.fn(() => false),
  openExactAlarmSettings: jest.fn(),
  hide: jest.fn(),
  setStartAlarm: jest.fn<(at: number) => void>(),
  cancelStartAlarm: jest.fn(),
  setQuiet: jest.fn<(on: boolean) => void>(),
  quietSupported: jest.fn(() => true),
  quietAllowed: jest.fn(() => true),
  openQuietSettings: jest.fn(),
  pendingChange: jest.fn((_side: string) => ""),
  acknowledge: jest.fn<(side: string, change: string) => void>(),
};
(
  globalThis as unknown as { expo: { modules: Record<string, unknown> } }
).expo.modules.RestNotification = mockRestNotification;

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
// Holds back the read of what a finish reached. A rejected one makes it fail.
let mockReachedGate: Promise<void> | null = null;

// Holds back the end of a save.
let mockCommitGate: Promise<void> | null = null;

jest.mock("@lite/core", () => {
  const actual = jest.requireActual<typeof import("@lite/core")>("@lite/core");
  return {
    ...actual,
    readAchievementsEarnedByWorkout: async (
      ...args: Parameters<typeof actual.readAchievementsEarnedByWorkout>
    ) => {
      if (mockReachedGate) await mockReachedGate;
      return actual.readAchievementsEarnedByWorkout(...args);
    },
  };
});

const mockPaint = jest.fn();
jest.mock("expo", () => {
  const actual = jest.requireActual<typeof import("expo")>("expo");
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) =>
      name === "NavigationBar"
        ? { paint: mockPaint }
        : actual.requireOptionalNativeModule(name),
  };
});

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => {
    if (!mockSqliteDb) throw new Error("test database not initialized");
    const { fakeExpoDatabase } = require("@/data/fake-expo-database");
    const fake = fakeExpoDatabase(mockSqliteDb);
    return {
      ...fake,
      execAsync: async (sql: string) => {
        if (mockCommitGate && /^COMMIT/i.test(sql)) await mockCommitGate;
        return fake.execAsync(sql);
      },
    };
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

const mockScreen = { keptOn: false };
jest.mock("@/ui/system-colors", () => ({
  readSystemColors: () => require("@/ui/wallpaper-colors").WALLPAPER,
}));

jest.mock("expo-keep-awake", () => ({
  useKeepAwake: () => {
    (require("react") as typeof import("react")).useEffect(() => {
      mockScreen.keptOn = true;
      return () => {
        mockScreen.keptOn = false;
      };
    }, []);
  },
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
    private: false,
    reactions: [],
    comments: [],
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
    private: false,
    reactions: [],
    comments: [],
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
    owners,
    workouts: [lastWeek(), active()] as PullWorkout[],
    /** Rows the next pull after the first one brings, once. */
    next: [] as PullWorkout[],
    /** How pushes fail: no answer at all, or a 4xx that blocks sync. */
    pushFails: null as "network" | 401 | 422 | null,
    profile: null as PullResponse["profile"],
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
      if (url.pathname === "/v1/devices" && method === "GET")
        return json(200, { devices: [] });
      if (url.pathname === "/v1/logout" && method === "POST")
        return json(200, {});
      if (url.pathname === "/v1/sync/push" && method === "POST") {
        if (server.pushFails === "network")
          throw new TypeError("Network request failed");
        if (server.pushFails === 401)
          return json(401, { error: "unauthorized", message: "Signed out" });
        if (server.pushFails === 422)
          return json(422, { error: "invalid_batch", message: "Bad batch" });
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
          profile: server.profile,
          workouts,
          customExercises: [],
          routines: [],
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
/** One step on the reps slider with a screen reader, which saves at once. */
const stepReps = (actionName: "increment" | "decrement" = "increment") =>
  fireEvent(
    screen.getByRole("adjustable", { name: "Reps" }),
    "accessibilityAction",
    { nativeEvent: { actionName } },
  );

/** Drags or taps on a slider that is 350 wide and starts at the screen's left edge. */
function sliderTouch(name: "Reps" | "Weight") {
  // The touch responder sits on the track, inside the accessible control.
  const track = () =>
    screen.getByRole("adjustable", { name }).children[0] as ReturnType<
      typeof screen.getByRole
    >;
  let at = 0;
  const touch = (x: number, from: number, y = 10) => {
    at += 16;
    return {
      nativeEvent: { locationX: x, pageX: x, pageY: y, touches: [{}] },
      touchHistory: {
        touchBank: [
          {
            touchActive: true,
            startPageX: from,
            startPageY: 10,
            startTimeStamp: 0,
            previousPageX: from,
            previousPageY: 10,
            previousTimeStamp: at - 16,
            currentPageX: x,
            currentPageY: y,
            currentTimeStamp: at,
          },
        ],
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: at,
      },
    };
  };
  const layOut = () =>
    act(async () =>
      track().props.onLayout({ nativeEvent: { layout: { width: 350 } } }),
    );
  const drag = (
    from: number,
    to: number,
    end = "onResponderRelease",
    down = 0,
  ) => {
    track().props.onStartShouldSetResponder(touch(from, from));
    track().props.onResponderGrant(touch(from, from));
    if (to !== from) track().props.onResponderMove(touch(to, from, 10 + down));
    if (end) track().props[end](touch(to, from));
  };
  const slide = (...a: Parameters<typeof drag>) => act(async () => drag(...a));
  return { layOut, slide, drag };
}

const row = (sql: string, ...params: string[]) =>
  db()
    .prepare(sql)
    .get(...params);

/** Every haptic from here on, by meaning. */
function recordHaptics(): string[] {
  const played: string[] = [];
  for (const kind of Object.keys(Haptic) as (keyof typeof Haptic)[])
    jest.spyOn(Haptic, kind).mockImplementation(() => void played.push(kind));
  return played;
}

/** Time between two taps that aren't a double tap. */
const apart = () => act(() => jest.advanceTimersByTimeAsync(500));

// expo-router copies expo-linking on its first render, so this replaces its test kit's empty one before any test.
const linkListeners = new Set<(event: { url: string }) => void>();
Object.assign(require("expo-linking"), {
  addEventListener: (_: "url", listener: (event: { url: string }) => void) => {
    linkListeners.add(listener);
    return { remove: () => linkListeners.delete(listener) };
  },
});

describe("active workout", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;
  let appStateSpy: jest.SpiedFunction<typeof AppState.addEventListener>;

  beforeEach(() => {
    mockReachedGate = null;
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
    forgetStageView();
    appStateBefore = AppState.currentState;
    (AppState as { currentState: unknown }).currentState = "active";
    appStateSpy = jest.spyOn(AppState, "addEventListener");
    appStateSpy.mockClear();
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

  /** Sends the app to the back or the front, as Android does. */
  const appState = async (state: "active" | "background") => {
    (AppState as { currentState: unknown }).currentState = state;
    await act(async () => {
      for (const [event, handler] of appStateSpy.mock.calls)
        if (event === "change") handler(state);
    });
  };

  async function open(sets = / 1 of 4 sets done/) {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/" });
    expect(await screen.findByLabelText(sets)).toBeTruthy();
    return router;
  }

  it("opens how you do an exercise from its menu, and splits the sets still to do", async () => {
    const router = await open();
    const options = () =>
      fireEvent.press(
        screen.getByRole("button", { name: `${ROW_NAME} options` }),
      );
    await fireEvent.press(
      screen.getByRole("button", { name: `${ROW_NAME}, 0 of 1 set logged` }),
    );
    await options();
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "How you do it, Both sides together",
      }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/exercises/edit"));
    // Only the setting's page. The menu closed behind it.
    expect(screen.queryByTestId("exercise-menu")).toBeNull();
    await fireEvent.press(
      await screen.findByRole("radio", { name: /^Left, then right/ }),
    );
    await press("Save changes");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    await options();
    await screen.findByRole("button", {
      name: "How you do it, Left, then right",
    });
    // A split set's first side. It had none.
    expect(
      db()
        .prepare("SELECT side FROM sets WHERE entry_id = ? ORDER BY side")
        .all(ROW_ENTRY),
    ).toEqual([{ side: "left" }]);
  });

  it("reads how you do an exercise again when that failed, and keeps the menu open", async () => {
    const router = await open();
    await fireEvent.press(
      screen.getByRole("button", { name: `${ROW_NAME}, 0 of 1 set logged` }),
    );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec("ALTER TABLE exercise_settings RENAME TO gone");
    await fireEvent.press(
      screen.getByRole("button", { name: `${ROW_NAME} options` }),
    );
    const again = await screen.findByRole("button", {
      name: "How you do it, Couldn't load it. Tap to retry",
    });
    db().exec("ALTER TABLE gone RENAME TO exercise_settings");
    warn.mockRestore();
    await fireEvent.press(again);
    await screen.findByRole("button", {
      name: "How you do it, Both sides together",
    });
    expect(router.getPathname()).toBe("/workout");
  });

  it("edits the title and notes, reorders exercises, overrides rest and adds a note for this workout", async () => {
    await open();

    const title = screen.getByLabelText("Workout title");
    await fireEvent.changeText(title, "Upper A");
    await fireEvent(title, "blur");
    await waitFor(() =>
      expect(row("SELECT title FROM workouts WHERE id = ?", ACTIVE)).toEqual({
        title: "Upper A",
      }),
    );

    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add note" }));
    const notes = await screen.findByLabelText("Workout notes");
    expect(notes.props.placeholder).toBe("How's it going?");
    await fireEvent.changeText(notes, "Shoulder felt fine");
    await fireEvent(notes, "blur");
    await waitFor(() =>
      expect(row("SELECT notes FROM workouts WHERE id = ?", ACTIVE)).toEqual({
        notes: "Shoulder felt fine",
      }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));

    await fireEvent.press(
      screen.getByRole("button", { name: `${BENCH_NAME} options` }),
    );
    await press("Move exercise, 1 of 2");
    // Bench is first, so it can only move down.
    expect(movesOf(BENCH_NAME)).toEqual(["Move down"]);
    await moveTo(BENCH_NAME, "down");
    await waitFor(() =>
      expect(
        db()
          .prepare(
            "SELECT id FROM exercise_entries WHERE workout_id = ? ORDER BY position",
          )
          .all(ACTIVE),
      ).toEqual([{ id: ROW_ENTRY }, { id: BENCH_ENTRY }]),
    );

    await press("Close");
    // The bench stays open where it went. A rest from the exercise's menu, remembered on the phone.
    await fireEvent.press(
      screen.getByRole("button", { name: `${ROW_NAME}, 0 of 1 set logged` }),
    );
    await fireEvent.press(
      screen.getByRole("button", { name: `${ROW_NAME} options` }),
    );
    for (let taps = 0; taps < 2; taps++)
      await fireEvent.press(
        screen.getByRole("button", { name: "15 seconds more" }),
      );
    expect(await screen.findByText(/rest 2:00$/)).toBeTruthy();
    expect(JSON.parse(mockKvStore.get("restSettings") ?? "")).toMatchObject({
      exercises: { [ROW]: 120 },
    });

    // A note for this workout, which the exercise doesn't keep. The menu is still open.
    await fireEvent.press(screen.getByRole("button", { name: "Add note" }));
    await fireEvent.press(screen.getByRole("tab", { name: "Today only" }));
    const note = await screen.findByLabelText("Note for today");
    await fireEvent.changeText(note, "Strap on");
    await fireEvent(note, "blur");
    await waitFor(() =>
      expect(
        row("SELECT notes FROM exercise_entries WHERE id = ?", ROW_ENTRY),
      ).toEqual({ notes: "Strap on" }),
    );
    expect(screen.getByText("This workout only")).toBeTruthy();
    expect(row("SELECT count(*) AS n FROM exercise_notes")).toEqual({ n: 0 });
  });

  it("moves an exercise down and back up in the list, and goes back to its menu", async () => {
    const order = () =>
      db()
        .prepare(
          "SELECT id FROM exercise_entries WHERE workout_id = ? ORDER BY position",
        )
        .all(ACTIVE);
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: `${BENCH_NAME} options` }),
    );
    await press("Move exercise, 1 of 2");
    // The one you came from is marked.
    expect(
      screen.getByLabelText(new RegExp(`^${BENCH_NAME}, 1 of 3 sets`)).props
        .accessibilityState,
    ).toMatchObject({ selected: true });
    await moveTo(BENCH_NAME, "down");
    await waitFor(() =>
      expect(order()).toEqual([{ id: ROW_ENTRY }, { id: BENCH_ENTRY }]),
    );
    await press("Back to the exercise's menu");
    await press("Move exercise, 2 of 2");
    await moveTo(BENCH_NAME, "up");
    await waitFor(() =>
      expect(order()).toEqual([{ id: BENCH_ENTRY }, { id: ROW_ENTRY }]),
    );
  });

  describe("a note that stays with the exercise", () => {
    const lasting = () =>
      row("SELECT text FROM exercise_notes WHERE exercise_id = ?", BENCH);
    const openMenu = () =>
      fireEvent.press(
        screen.getByRole("button", { name: `${BENCH_NAME} options` }),
      );
    const close = () =>
      fireEvent.press(screen.getByRole("button", { name: "Close" }));
    /** Opens the note's box in the exercise's menu. */
    const write = async () => {
      await openMenu();
      await fireEvent.press(
        screen.getByRole("button", { name: /^(Add note|Note, .*)$/ }),
      );
      return screen.findByLabelText("Note for every time");
    };

    it("is written in a workout, shows apart from this workout's note, and clears", async () => {
      await open();
      // Nothing there until there's a note.
      expect(screen.queryByLabelText(`${BENCH_NAME} note`)).toBeNull();
      expect(screen.queryByText("This workout only")).toBeNull();

      await fireEvent.changeText(await write(), " Seat 4 ");
      // Changing over saves the one you leave.
      await fireEvent.press(screen.getByRole("tab", { name: "Today only" }));
      await waitFor(() => expect(lasting()).toEqual({ text: "Seat 4" }));
      expect(
        row("SELECT notes FROM exercise_entries WHERE id = ?", BENCH_ENTRY),
      ).toEqual({ notes: null });
      expect(screen.queryByText("This workout only")).toBeNull();

      // So does closing the menu.
      await fireEvent.changeText(
        screen.getByLabelText("Note for today"),
        "Left shoulder sore",
      );
      await close();
      await waitFor(() =>
        expect(
          row("SELECT notes FROM exercise_entries WHERE id = ?", BENCH_ENTRY),
        ).toEqual({ notes: "Left shoulder sore" }),
      );
      expect(lasting()).toEqual({ text: "Seat 4" });
      expect(await screen.findByText("This workout only")).toBeTruthy();

      await openMenu();
      expect(
        await screen.findByRole("button", {
          name: "Note, Seat 4, Left shoulder sore",
        }),
      ).toBeTruthy();
      await close();
      const again = await write();
      expect(again.props.value).toBe("Seat 4");
      await fireEvent.changeText(again, "");
      await close();
      await waitFor(() => expect(lasting()).toEqual({ text: null }));
      await waitFor(() =>
        expect(screen.queryByLabelText(`${BENCH_NAME} note`)).toBeNull(),
      );
    });

    it("is a small button on the exercise's page until you write one", async () => {
      await open();
      await act(() => expoRouter.push(`/exercises/${BENCH}`));
      await fireEvent.press(
        await screen.findByRole("button", {
          name: `Add a note for ${BENCH_NAME}`,
        }),
      );
      const field = screen.getByPlaceholderText("Add a note, like seat height");
      await fireEvent(field, "focus");
      await fireEvent.changeText(field, "Seat 5");
      await fireEvent(field, "blur");
      await waitFor(() => expect(lasting()).toEqual({ text: "Seat 5" }));
    });

    it("is edited on the exercise's page, and the workout shows it on the way back", async () => {
      await open();
      // Still typing when the page opens, so nothing has blurred.
      const typing = await write();
      await fireEvent(typing, "focus");
      await fireEvent.changeText(typing, "Seat 4");
      await fireEvent.press(screen.getByRole("link", { name: BENCH_NAME }));
      const field = await screen.findByPlaceholderText(
        "Add a note, like seat height",
      );
      expect(field.props.value).toBe("Seat 4");
      await fireEvent.changeText(field, "Seat 5");
      await act(async () => expoRouter.back());
      await waitFor(() => expect(lasting()).toEqual({ text: "Seat 5" }));
      await waitFor(() =>
        expect(
          screen.getByPlaceholderText("Shows every time, like seat height")
            .props.value,
        ).toBe("Seat 5"),
      );
      // The field never blurred. Now it does, and mustn't bring Seat 4 back.
      await fireEvent(screen.getByLabelText(`${BENCH_NAME} note`), "blur");
      await screen.unmount();
      expect(lasting()).toEqual({ text: "Seat 5" });
    });

    it.each(["Finish", "Discard workout", "Remove exercise"])(
      "is kept when %s comes with the keyboard still up",
      async (way) => {
        await open();
        await fireEvent.changeText(await write(), "Seat 3");
        await close();
        // Then again on the page.
        const typing = await screen.findByLabelText(`${BENCH_NAME} note`);
        await fireEvent(typing, "focus");
        await fireEvent.changeText(typing, "Seat 4");
        if (way === "Finish") {
          await fireEvent.press(screen.getByRole("button", { name: way }));
          const sheet = within(screen.getByTestId("finish-sheet"));
          await fireEvent.press(sheet.getByRole("button", { name: way }));
        } else if (way === "Remove exercise") {
          await openMenu();
          await fireEvent.press(
            screen.getByRole("button", { name: `Remove ${BENCH_NAME}` }),
          );
          await answerSheet("Remove");
        } else {
          await fireEvent.press(
            screen.getByRole("button", { name: "Workout options" }),
          );
          await fireEvent.press(screen.getByRole("button", { name: way }));
          await answerSheet("Discard");
        }
        await waitFor(() => expect(lasting()).toEqual({ text: "Seat 4" }));
      },
    );
  });

  it("has nothing about sides for a lift you do with both together", async () => {
    await open();
    expect(screen.queryByRole("radio", { name: / side$/ })).toBeNull();
    expect(screen.queryByText(/^×[12]$/)).toBeNull();
    await fireEvent.press(
      screen.getByRole("button", { name: "Set 3, Normal" }),
    );
    await screen.findByRole("tab", { name: "Drop set" });
    expect(
      screen.queryByRole("button", { name: /left|right|only|counts/i }),
    ).toBeNull();
  });

  it("adds drops under the set you logged, as one set, and edits one of them", async () => {
    await open();
    const press = async (role: "button" | "checkbox", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    await press("checkbox", "Set 2 done");
    expect(
      await screen.findByRole("button", { name: "Skip rest" }),
    ).toBeTruthy();
    expect(screen.getByLabelText(/ 2 of 4 sets done/)).toBeTruthy();

    // One tap, and the rest is over: the set goes on.
    await press("button", "Add a drop to set 2");
    await screen.findByRole("checkbox", { name: "Set 2, drop 1 done" });
    expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Add a drop to set 2" }),
    ).toBeNull();
    expect(screen.getByLabelText(/ 2 of 4 sets done/)).toBeTruthy();

    await press("checkbox", "Set 2, drop 1 done");
    expect(
      await screen.findByRole("button", { name: "Skip rest" }),
    ).toBeTruthy();
    const drop = row(
      "SELECT weight_g, completed_at FROM sets WHERE type = 'drop'",
    ) as { weight_g: number; completed_at: string | null };
    const head = row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY) as {
      weight_g: number;
    };
    expect(drop.completed_at).not.toBeNull();
    expect(drop.weight_g).toBeLessThan(head.weight_g);
    expect(screen.getByLabelText(/ 2 of 4 sets done/)).toBeTruthy();

    // Holding a drop opens its own sheet, and only it goes.
    await fireEvent(
      screen.getByRole("button", { name: /^Set 2, drop 1, / }),
      "longPress",
    );
    await press("button", "Delete drop 1");
    expect(askedOnSheet()?.title).toBe("Delete this drop?");
    await answerSheet("Delete");
    await waitFor(() =>
      expect(row("SELECT id FROM sets WHERE type = 'drop'")).toBeUndefined(),
    );
    expect(row("SELECT id FROM sets WHERE id = ?", SET_HEAVY)).toBeTruthy();
  });

  it("starts a drop from a weight your own bars and plates make", async () => {
    mockKvStore.set(
      "gym",
      JSON.stringify({ kg: { barbell: [20], plates: [35, 25] } }),
    );
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await press("Add a drop to set 2");
    await fireEvent.press(
      await screen.findByRole("checkbox", { name: "Set 2, drop 1 done" }),
    );
    // 90 kg less 10 is 80, and 25 a side is as close as these get.
    await waitFor(() =>
      expect(row("SELECT weight_g FROM sets WHERE type = 'drop'")).toEqual({
        weight_g: 70_000,
      }),
    );
  });

  it("adds one drop for a quick double tap, and rests once every drop is done", async () => {
    await open();
    const press = async (role: "button" | "checkbox", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    const resting = () => screen.queryByRole("button", { name: "Skip rest" });
    await press("checkbox", "Set 2 done");
    const arrow = await screen.findByRole("button", {
      name: "Add a drop to set 2",
    });
    const touch = { nativeEvent: {}, stopPropagation: () => {} };
    await act(async () => {
      arrow.props.onClick(touch);
      arrow.props.onClick(touch);
    });
    await screen.findByRole("checkbox", { name: "Set 2, drop 1 done" });
    await act(() => jest.advanceTimersByTimeAsync(50));
    const drops = () =>
      db().prepare("SELECT id FROM sets WHERE type = 'drop'").all();
    expect(drops()).toHaveLength(1);

    // A second drop, logged before the first.
    await press("button", "Set 2, drop 1 options");
    await press("button", "Add drop");
    await waitFor(() => expect(drops()).toHaveLength(2));
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Set 2, drop 2, / }),
    );
    await press("checkbox", "This set done");
    await waitFor(() =>
      expect(
        db()
          .prepare(
            "SELECT id FROM sets WHERE type = 'drop' AND completed_at IS NOT NULL",
          )
          .all(),
      ).toHaveLength(1),
    );
    expect(resting()).toBeNull();
    await apart();
    await press("checkbox", "Set 2, drop 1 done");
    await waitFor(() => expect(resting()).not.toBeNull());

    // With drops under it, a set can't become a warm-up.
    await press("button", "Set 2, Normal");
    expect(screen.getByRole("tab", { name: "Failure" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Warm-up" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete set, keep its drops" }),
    ).toBeTruthy();
  });

  it("moves the deck on after a drop logged from its row, and ends the rest when any of it is unticked", async () => {
    await open();
    const press = async (role: "button" | "checkbox", name: string | RegExp) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    const resting = () => screen.queryByRole("button", { name: "Skip rest" });
    await press("checkbox", "Set 2 done");
    await press("button", "Add a drop to set 2");
    await press("checkbox", "Set 2, drop 1 done");
    // On to the next set, which starts from the set's own weight and not the drop's 80.
    expect(await screen.findByLabelText("Set 3 of 3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Weight 90 kg" })).toBeTruthy();
    await waitFor(() => expect(resting()).not.toBeNull());

    // The drop started this rest. Unticking the set above it ends it too.
    await press("button", /^Set 2, 90 /);
    await press("checkbox", "This set done");
    await waitFor(() => expect(resting()).toBeNull());
  });

  it("goes on to a set's open drop, not back to an earlier set", async () => {
    await open();
    const press = async (role: "button" | "checkbox", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    // Set 2 and its drop are open, and so is set 1.
    await press("checkbox", "Set 1 done");
    await press("button", "Set 2, Normal");
    await press("button", "Add drop");
    await screen.findByRole("button", { name: /^Set 2, drop 1, / });
    await press("checkbox", "This set done");
    expect(
      await screen.findByRole("button", { name: "Set 2, drop 1 options" }),
    ).toBeTruthy();
    await apart();
    // With all of it logged, the deck goes to the first open set.
    await press("checkbox", "This set done");
    expect(await screen.findByLabelText("Set 1 of 3")).toBeTruthy();
  });

  it("says which drops of a filled in set are logged", async () => {
    const today = active();
    today.entries[0]?.sets.splice(
      2,
      1,
      {
        ...set("0193c8a1-0000-7000-8000-0000000000f5", 2, 70, 6, null),
        type: "drop",
      },
      set(SET_EMPTY, 3, null, null, null),
    );
    net.server.workouts = [lastWeek(), today];
    await open();
    const faint = (name: RegExp) =>
      StyleSheet.flatten(
        within(screen.getByRole("button", { name })).getByText(/×/).props.style,
      ).color;
    const plain = faint(/^Set 2, 90 × 5$/);
    expect(faint(/^Set 2, drop 1, 70 × 6$/)).toBe(plain);
    await fireEvent.press(
      screen.getByRole("checkbox", { name: "This set done" }),
    );
    await screen.findByRole("button", { name: /^Set 2, 90 × 5, logged/ });
    expect(faint(/^Set 2, 90 × 5, logged/)).toBe(plain);
    expect(faint(/^Set 2, drop 1, 70 × 6$/)).not.toBe(plain);
  });

  it("starts no rest after a warm-up's drop", async () => {
    const today = active();
    today.entries[0]?.sets.splice(
      1,
      2,
      { ...set(SET_HEAVY, 1, 40, 8, null), type: "warmup" },
      {
        ...set("0193c8a1-0000-7000-8000-0000000000f5", 2, 30, 8, null),
        type: "drop",
      },
      set(SET_EMPTY, 3, null, null, null),
    );
    net.server.workouts = [lastWeek(), today];
    await open();
    const row = () => screen.getByRole("checkbox", { name: /^Set W.* done$/ });
    await fireEvent.press(row());
    await screen.findByRole("button", { name: /^Set W, .*, logged/ });
    await apart();
    await fireEvent.press(row());
    await screen.findByRole("button", { name: /^Set W, drop 1, .*, logged/ });
    expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
  });

  it("ends the rest of a set after the drop that started it is deleted", async () => {
    await open();
    const press = async (role: "button" | "checkbox", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    await press("checkbox", "Set 2 done");
    await press("button", "Add a drop to set 2");
    await press("checkbox", "Set 2, drop 1 done");
    await screen.findByRole("button", { name: "Skip rest" });
    await fireEvent(
      screen.getByRole("button", { name: /^Set 2, drop 1, / }),
      "longPress",
    );
    await press("button", "Delete drop 1");
    await answerSheet("Delete");
    // The rest goes on until the set itself is unticked.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Set 2, drop 1/ }),
      ).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
    await apart();
    await press("checkbox", "Set 2 done");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull(),
    );
  });

  it("ends the rest when a logged set joins one with an open drop", async () => {
    await open();
    const press = async (role: "button" | "checkbox" | "tab", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    await press("button", "Set 1, Normal");
    await press("button", "Add drop");
    await screen.findByRole("checkbox", { name: "Set 1, drop 1 done" });
    await press("checkbox", "Set 2 done");
    await screen.findByRole("button", { name: "Skip rest" });
    await press("button", "Set 2, Normal");
    await press("tab", "Drop set");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull(),
    );
  });

  it("ends the rest when the next set becomes a drop", async () => {
    await open();
    const press = async (role: "button" | "checkbox" | "tab", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    await press("checkbox", "Set 2 done");
    await screen.findByRole("button", { name: "Skip rest" });
    await press("button", "Set 3, Normal");
    await press("tab", "Drop set");
    await screen.findByRole("checkbox", { name: "Set 2, drop 1 done" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull(),
    );
  });

  it("takes a type back when you tap the old one before the new one is saved", async () => {
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: "Set 3, Normal" }),
    );
    // Both taps land before the screen draws the first one.
    const [drop, normal] = ["Drop set", "Normal"].map((name) =>
      screen.getByRole("tab", { name }),
    );
    if (!drop || !normal) throw new Error("no types");
    const tap = { stopPropagation: () => {} };
    await act(async () => {
      drop.props.onClick(tap);
      normal.props.onClick(tap);
    });
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(row("SELECT type FROM sets WHERE id = ?", SET_EMPTY)).toEqual({
      type: "normal",
    });
  });

  it("says which drop its menu is for", async () => {
    await open();
    const press = async (role: "button" | "checkbox", name: string) =>
      fireEvent.press(await screen.findByRole(role, { name }));
    await press("button", "Set 1, Normal");
    expect(screen.queryByRole("header", { name: "Set 1" })).toBeNull();
    await press("button", "Add drop");
    await screen.findByRole("checkbox", { name: "Set 1, drop 1 done" });
    const hold = (name: RegExp) =>
      fireEvent(screen.getByRole("button", { name }), "longPress");
    await hold(/^Set 1, \d/);
    expect(screen.getByRole("header", { name: "Set 1" })).toBeTruthy();
    await press("button", "Close");
    await hold(/^Set 1, drop 1, .*×/);
    expect(screen.getByRole("header", { name: "Set 1, drop 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete drop 1" })).toBeTruthy();
  });

  it("starts a new drop from last time's", async () => {
    const last = lastWeek();
    last.entries[0]?.sets.splice(1, 1, {
      ...set("0193c8a1-0000-7000-8000-0000000000b3", 1, 62.5, 7, 10_065),
      type: "drop",
    });
    net.server.workouts = [last, active()];
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: "Set 1, Normal" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add drop" }));
    expect(
      await screen.findByRole("button", { name: "Weight 62.5 kg" }),
    ).toBeTruthy();
  });

  it("keeps weight and reps together with non-breaking spaces", async () => {
    await open();
    expect(
      screen.getByRole("button", { name: "Set 2, 90 × 5" }).props
        .accessibilityLabel,
    ).toBe("Set 2, 90\u00a0×\u00a05");
  });

  it("carries last time in the preset, says it's one, and logs it", async () => {
    const last = lastWeek();
    last.entries[0]?.sets.splice(
      0,
      2,
      set("0193c8a1-0000-7000-8000-0000000000b2", 0, 5, 7, 10_070),
      set("0193c8a1-0000-7000-8000-0000000000b3", 1, 5, 10, 10_065),
      set("0193c8a1-0000-7000-8000-0000000000b4", 2, 5, 7, 10_060),
    );
    const today = active();
    today.entries[0]?.sets.splice(
      0,
      3,
      set(SET_DONE, 0, 5, 10, 10),
      set(SET_HEAVY, 1, 5, 10, 5),
      set(SET_EMPTY, 2, null, null, null),
    );
    net.server.workouts = [last, today];
    await open(/ 2 of 4 sets done/);
    expect(
      screen.getByRole("button", { name: "Set 3, 5 × 7, preset" }),
    ).toBeTruthy();
    // Each number is in its row once, with no line for last time.
    expect(screen.getAllByText("5 × 7")).toHaveLength(1);
    expect(screen.getAllByText("5 × 10")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Weight 5 kg" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reps 7" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 3 done" }));
    await waitFor(() =>
      expect(
        row(
          "SELECT weight_g AS weightG, reps, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_EMPTY,
        ),
      ).toEqual({ weightG: 5000, reps: 7, done: 1 }),
    );
  });

  it("logs the reps it shows beside a weight that's still on the pad", async () => {
    const last = lastWeek();
    last.entries[0]?.sets.splice(
      0,
      2,
      set("0193c8a1-0000-7000-8000-0000000000b2", 0, 5, 7, 10_070),
      set("0193c8a1-0000-7000-8000-0000000000b3", 1, 5, 10, 10_065),
      set("0193c8a1-0000-7000-8000-0000000000b4", 2, 5, 7, 10_060),
    );
    const today = active();
    today.entries[0]?.sets.splice(
      0,
      3,
      set(SET_DONE, 0, 5, 10, 10),
      set(SET_HEAVY, 1, 5, 10, 5),
      set(SET_EMPTY, 2, null, null, null),
    );
    net.server.workouts = [last, today];
    await open(/ 2 of 4 sets done/);
    await fireEvent.press(screen.getByRole("button", { name: "Weight 5 kg" }));
    await fireEvent.press(screen.getByRole("button", { name: "8" }));
    // Last time's 7 reps were for 5 kg, so another weight repeats the 10 from above.
    expect(
      screen.getByRole("button", { name: "Set 3, 8 × 10, reps preset" }),
    ).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("checkbox", { name: "This set done" }),
    );
    await waitFor(() =>
      expect(
        row(
          "SELECT weight_g AS weightG, reps, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_EMPTY,
        ),
      ).toEqual({ weightG: 8000, reps: 10, done: 1 }),
    );
  });

  it("says which number of a half-planned set is the preset", async () => {
    const last = lastWeek();
    last.entries[0]?.sets.splice(
      0,
      1,
      set("0193c8a1-0000-7000-8000-0000000000b2", 0, 80, 6, 10_070),
    );
    const today = active();
    today.entries[0]?.sets.splice(
      0,
      3,
      set(SET_DONE, 0, 80, null, null),
      set(SET_HEAVY, 1, null, 4, null),
      set(SET_EMPTY, 2, 90, 5, null),
    );
    net.server.workouts = [last, today];
    await open(/ 0 of 4 sets done/);
    for (const name of ["Set 1, 80 × 6, reps preset", "Set 3, 90 × 5"])
      expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Set 2, .* × 4, weight preset$/ }),
    ).toBeTruthy();
  });

  it("adds a drop to an older set from its menu", async () => {
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: "Set 1, Normal" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add drop" }));
    expect(
      await screen.findByRole("checkbox", { name: "Set 1, drop 1 done" }),
    ).toBeTruthy();
  });

  it("changes a set's type from its badge and deletes a set", async () => {
    await open();

    await fireEvent.press(
      screen.getByRole("button", { name: "Set 2, Normal" }),
    );
    const selected = (name: string) =>
      screen.getByRole("tab", { name }).props.accessibilityState.selected;
    expect(
      screen.getByLabelText("Set 2, Barbell Bench Press - Medium Grip"),
    ).toBeTruthy();
    expect(selected("Normal")).toBe(true);
    await fireEvent.press(screen.getByRole("tab", { name: "Warm-up" }));
    await waitFor(() =>
      expect(row("SELECT type FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        type: "warmup",
      }),
    );
    // Warm-ups get a W, and the next normal set counts on from 1.
    expect(
      await screen.findByRole("button", { name: "Set W, Warm-up" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set 2, Normal" })).toBeTruthy();
    // The menu stays open and says what the new type is.
    expect(selected("Warm-up")).toBe(true);
    expect(
      screen.getByText("Lighter, to get ready. No PRs, no rest"),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("tablist")).toBeNull();

    await fireEvent.press(
      screen.getByRole("button", { name: "Set 2, Normal" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Delete set" }));
    expect(screen.queryByRole("tablist")).toBeNull();
    await waitFor(() =>
      expect(
        row("SELECT id FROM sets WHERE id = ?", SET_EMPTY),
      ).toBeUndefined(),
    );
    expect(await screen.findByLabelText(/ 1 of 3 sets done/)).toBeTruthy();

    // A logged set asks first.
    await fireEvent.press(
      screen.getByRole("button", { name: "Set 1, Normal" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Delete set" }));
    expect(askedOnSheet()).toEqual({
      title: "Delete this set?",
      message: "It's logged. You can't undo this.",
    });
    await answerSheet("Delete");
    await waitFor(() =>
      expect(row("SELECT id FROM sets WHERE id = ?", SET_DONE)).toBeUndefined(),
    );
    expect(await screen.findByLabelText(/ 0 of 2 sets done/)).toBeTruthy();
  });

  describe("reps slider", () => {
    const reps = () =>
      row("SELECT reps FROM sets WHERE id = ?", SET_HEAVY)?.reps;
    const later = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
    /** On the set that has 90 × 5. */
    const openSlider = async () => {
      await open();
      const { layOut, slide } = sliderTouch("Reps");
      await layOut();
      return slide;
    };

    it("adds a rep for every 20 dp, live in the number and the row, and saves on release", async () => {
      const slide = await openSlider();
      await slide(100, 180, "");
      expect(screen.getByRole("button", { name: "Reps 9" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: /^Set 2, 90 × 9/ }),
      ).toBeTruthy();
      expect(screen.getByText("+4")).toBeTruthy();
      expect(reps()).toBe(5);
      await slide(100, 180);
      await later(50);
      expect(reps()).toBe(9);
      expect(screen.queryByText("+4")).toBeNull();
      await slide(180, 100);
      await later(50);
      expect(reps()).toBe(5);
    });

    it("takes one off or adds one for a tap on either half, and nothing in the middle", async () => {
      const slide = await openSlider();
      await slide(300, 300);
      await slide(300, 300);
      await slide(40, 40);
      await slide(175, 175);
      expect(screen.getByRole("button", { name: "Reps 6" })).toBeTruthy();
      expect(reps()).toBe(5);
      await later(500);
      expect(reps()).toBe(6);
    });

    it("logs taps that haven't settled when you tick at once", async () => {
      const slide = await openSlider();
      await slide(300, 300);
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "This set done" }),
      );
      expect(await screen.findByLabelText(/ 2 of 4 sets done/)).toBeTruthy();
      expect(reps()).toBe(6);
    });

    it("saves taps that haven't settled when the number pad opens", async () => {
      const slide = await openSlider();
      await slide(300, 300);
      await fireEvent.press(screen.getByRole("button", { name: "Reps 6" }));
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
      await later(50);
      expect(reps()).toBe(6);
    });

    it("shows the saved reps when a save fails under the next pull", async () => {
      await open();
      const { layOut, drag } = sliderTouch("Reps");
      await layOut();
      db().exec(
        "CREATE TRIGGER full BEFORE UPDATE OF reps ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      // Together, so the second pull starts before the first one's save fails.
      await act(async () => {
        drag(100, 140);
        drag(100, 120, "");
      });
      await waitFor(() =>
        expect(alertSpy).toHaveBeenCalledWith(
          "Couldn't save",
          expect.anything(),
        ),
      );
      await later(50);
      expect(screen.getByRole("button", { name: "Reps 5" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: /^Set 2, 90 × 5/ }),
      ).toBeTruthy();
      db().exec("DROP TRIGGER full");
    });

    it("saves a tap at once when you leave the app", async () => {
      const listen = jest.mocked(AppState.addEventListener);
      listen.mockClear();
      const slide = await openSlider();
      await slide(300, 300);
      expect(reps()).toBe(5);
      await act(async () => {
        for (const [, changed] of listen.mock.calls) changed("background");
      });
      await later(50);
      expect(reps()).toBe(6);
    });

    it.each(["Leave workout", "Show fewer controls"])(
      "saves a tap at once for %s",
      async (close) => {
        const slide = await openSlider();
        await slide(300, 300);
        await fireEvent.press(screen.getByRole("button", { name: close }));
        await later(50);
        expect(reps()).toBe(6);
      },
    );

    it("saves a tap at once when Android's back closes the workout", async () => {
      const slide = await openSlider();
      await slide(300, 300);
      await screen.unmount();
      await later(50);
      expect(reps()).toBe(6);
    });

    it("saves a tap when the system takes the next touch", async () => {
      const slide = await openSlider();
      await slide(300, 300);
      await slide(300, 300, "onResponderTerminate");
      await later(500);
      expect(reps()).toBe(6);
    });

    it("puts the number back when the system takes the finger", async () => {
      const slide = await openSlider();
      await slide(100, 180, "onResponderTerminate");
      expect(screen.getByRole("button", { name: "Reps 5" })).toBeTruthy();
      await later(500);
      expect(reps()).toBe(5);
    });

    it("shows a preset as one again after you pull back to it", async () => {
      await open();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await screen.findByLabelText("Set 3 of 3");
      const { layOut, slide } = sliderTouch("Reps");
      await layOut();
      const preset = /^Set 3, 90 × 5, preset/;
      expect(screen.getByRole("button", { name: preset })).toBeTruthy();
      await slide(300, 300);
      expect(
        screen.getByRole("button", { name: /^Set 3, 90 × 6, weight preset/ }),
      ).toBeTruthy();
      await slide(40, 40);
      expect(screen.getByRole("button", { name: preset })).toBeTruthy();
      await later(500);
      expect(
        row("SELECT reps FROM sets WHERE id = ?", SET_EMPTY)?.reps,
      ).toBeNull();
    });

    it("leaves the reps alone for a finger that goes up or down over it", async () => {
      const slide = await openSlider();
      await slide(300, 304, "onResponderRelease", 60);
      await later(500);
      expect(screen.getByRole("button", { name: "Reps 5" })).toBeTruthy();
      expect(reps()).toBe(5);
    });

    it("says the reps to a screen reader, and opens the pad", async () => {
      await open();
      const slider = () => screen.getByRole("adjustable", { name: "Reps" });
      expect(slider().props.accessibilityValue).toEqual({ text: "5 reps" });
      await stepReps();
      await later(50);
      expect(reps()).toBe(6);
      await fireEvent(slider(), "accessibilityAction", {
        nativeEvent: { actionName: "activate" },
      });
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    });
  });

  it.each(["This set done", "Set 2 done"])(
    "logs the number on the pad when %s is ticked before Done",
    async (check) => {
      await open();
      await fireEvent.press(
        screen.getByRole("button", { name: "Weight 90 kg" }),
      );
      for (const key of ["1", "0", "0"])
        await fireEvent.press(screen.getByRole("button", { name: key }));
      await fireEvent.press(screen.getByRole("checkbox", { name: check }));
      expect(await screen.findByLabelText(/ 2 of 4 sets done/)).toBeTruthy();
      expect(
        row(
          "SELECT weight_g AS weightG, reps FROM sets WHERE id = ?",
          SET_HEAVY,
        ),
      ).toEqual({ weightG: 100_000, reps: 5 });
    },
  );

  it.each(["This set done", "Set 1 done"])(
    "asks for reps when %s is ticked on a set that has none",
    async (check) => {
      await open();
      await fireEvent.press(
        screen.getByRole("button", { name: `${ROW_NAME}, 0 of 1 set logged` }),
      );
      await fireEvent.press(
        await screen.findByRole("checkbox", { name: check }),
      );
      await waitFor(() =>
        expect(alertSpy).toHaveBeenLastCalledWith(
          "Add reps first",
          "Enter the reps, then tick the set.",
        ),
      );
      expect(
        row("SELECT completed_at FROM sets WHERE id = ?", SET_ROW),
      ).toEqual({ completed_at: null });

      await stepReps();
      await fireEvent.press(screen.getByRole("checkbox", { name: check }));
      expect(await screen.findByLabelText(/ 2 of 4 sets done/)).toBeTruthy();
    },
  );

  it("won't tick a set while the pad holds a number it can't save", async () => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    for (const key of ["9", "9", "9", "9"])
      await fireEvent.press(screen.getByRole("button", { name: key }));
    expect(
      screen.getByRole("checkbox", { name: "This set done" }).props
        .accessibilityState,
    ).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(screen.getByLabelText(/ 1 of 4 sets done/)).toBeTruthy();
    // Finish would drop it just as quietly, so it waits too.
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    expect(screen.queryByTestId("finish-sheet")).toBeNull();
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Can't save that number",
      expect.anything(),
    );
    // Another set waits as well, so the draft is still there to fix.
    await fireEvent.press(screen.getByRole("button", { name: /^Set 3, \d/ }));
    expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
    // Or tap the number itself to drop it.
    await fireEvent.press(
      screen.getByRole("button", { name: "Weight 9999 kg" }),
    );
    expect(screen.getByRole("button", { name: "Weight 90 kg" })).toBeTruthy();
  });

  it.each([
    ["the reps", "Reps 5"],
    ["another set", /^Set 3, \d/],
    ["Add set", "Add set"],
  ])("saves the number on the pad when you tap %s", async (_, name) => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    for (const key of ["1", "0", "0"])
      await fireEvent.press(screen.getByRole("button", { name: key }));
    await fireEvent.press(screen.getByRole("button", { name }));
    await waitFor(() =>
      expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        weight_g: 100_000,
      }),
    );
    // Tapping the reps moves the pad on to them. Anything else closes it.
    if (name === "Reps 5") {
      await fireEvent.press(screen.getByRole("button", { name: "7" }));
      await fireEvent.press(screen.getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(
          row("SELECT weight_g, reps FROM sets WHERE id = ?", SET_HEAVY),
        ).toEqual({ weight_g: 100_000, reps: 7 }),
      );
    }
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("saves the number on the pad when you tick another set in the list", async () => {
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: /^Set 1, .* × / }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Weight / }),
    );
    for (const key of ["1", "0", "0"])
      await fireEvent.press(screen.getByRole("button", { name: key }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText(/ 2 of 4 sets done/);
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_DONE)).toEqual({
      weight_g: 100_000,
    });
  });

  it("closes the number pad on Android's back and keeps the number, then leaves", async () => {
    const router = await open();
    const back = () =>
      act(async () => void DeviceEventEmitter.emit("hardwareBackPress"));
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    for (const key of ["1", "0", "0"])
      await fireEvent.press(screen.getByRole("button", { name: key }));
    await back();
    expect(router.getPathname()).toBe("/workout");
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    await waitFor(() =>
      expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        weight_g: 100_000,
      }),
    );
    await back();
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("lets Android's back close a screen on top of an open number pad", async () => {
    const router = await open();
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    // With exercises in the workout, Add exercise is only in the header's menu.
    expect(screen.queryByRole("button", { name: "Add exercise" })).toBeNull();
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add exercise" }));
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    await act(async () => void DeviceEventEmitter.emit("hardwareBackPress"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("saves the number on the pad before leaving, and stays if it can't", async () => {
    const router = await open();
    const type = async (keys: string) => {
      for (const key of keys)
        await fireEvent.press(screen.getByRole("button", { name: key }));
      await fireEvent.press(
        screen.getByRole("button", { name: "Leave workout" }),
      );
    };
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    await type("9999");
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Can't save that number",
      expect.anything(),
    );
    expect(router.getPathname()).toBe("/workout");
    await fireEvent.press(
      screen.getByRole("button", { name: "Weight 9999 kg" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    await type("100");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
      weight_g: 100_000,
    });
  });

  it("leaves once, and not from a screen opened while the pad saves", async () => {
    const router = await open();
    const leaveSlowly = async (meanwhile: () => void) => {
      await fireEvent.press(
        screen.getByRole("button", { name: /^Weight \d+ kg/ }),
      );
      await fireEvent.press(screen.getByRole("button", { name: "8" }));
      const finishReads: (() => void)[] = [];
      const read = readWorkout.readActiveWorkout;
      const slow = jest
        .spyOn(readWorkout, "readActiveWorkout")
        .mockImplementation(async (...args) => {
          await new Promise<void>((resolve) => finishReads.push(resolve));
          return read(...args);
        });
      const leave = screen.getByRole("button", { name: "Leave workout" });
      await fireEvent.press(leave);
      await fireEvent.press(leave);
      await act(async () => meanwhile());
      slow.mockRestore();
      await act(async () => {
        for (const finish of finishReads) finish();
      });
      await act(() => jest.advanceTimersByTimeAsync(100));
    };
    await leaveSlowly(() => expoRouter.push("/exercises"));
    expect(router.getPathname()).toBe("/exercises");
    await act(async () => {
      expoRouter.dismissTo("/");
      expoRouter.push("/history");
      expoRouter.push("/workout");
    });
    await screen.findByRole("button", { name: "Leave workout" });
    await leaveSlowly(() => {});
    expect(router.getPathname()).toBe("/history");
  });

  it("keeps the set tapped last when the pad is slow to save", async () => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    for (const key of ["1", "0", "0"])
      await fireEvent.press(screen.getByRole("button", { name: key }));
    let finishRead = () => {};
    const read = readWorkout.readActiveWorkout;
    jest
      .spyOn(readWorkout, "readActiveWorkout")
      .mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        return read(...args);
      });
    await fireEvent.press(screen.getByRole("button", { name: /^Set 3, \d/ }));
    await fireEvent.press(screen.getByRole("button", { name: /^Set 1, \d/ }));
    await act(async () => finishRead());
    expect(await screen.findByLabelText("Set 1 of 3")).toBeTruthy();
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
      weight_g: 100_000,
    });
  });

  it("saves the number on the pad before Finish, and stops if it can't", async () => {
    await open();
    const type100 = async () => {
      await fireEvent.press(
        screen.getByRole("button", { name: "Weight 90 kg" }),
      );
      for (const key of ["1", "0", "0"])
        await fireEvent.press(screen.getByRole("button", { name: key }));
      await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    };
    db().exec(
      "CREATE TRIGGER full BEFORE UPDATE OF weight_g ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await type100();
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Couldn't save", expect.anything()),
    );
    expect(screen.queryByTestId("finish-sheet")).toBeNull();

    db().exec("DROP TRIGGER full");
    await type100();
    expect(await screen.findByTestId("finish-sheet")).toBeTruthy();
    await dragSheet(200);
    expect(screen.queryByTestId("finish-sheet")).toBeNull();
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
      weight_g: 100_000,
    });
  });

  it("closes the number pad when another device changes the weight unit", async () => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "Weight 90 kg" }));
    for (const key of ["1", "0", "0"])
      await fireEvent.press(screen.getByRole("button", { name: key }));
    net.server.profile = {
      id: USER_ID,
      displayName: "alex",
      weightUnit: "lb",
      updatedAt: new Date(NOW + 1000).toISOString(),
    };
    await net.changed();
    expect(
      await screen.findByRole("button", { name: /^Weight 198\.\d+ lb$/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("logs the weight on the bar when you tick before the plates settle", async () => {
    await open();
    await fireEvent(screen.getByLabelText("Weight"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await waitFor(() =>
      expect(
        row(
          "SELECT weight_g, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_HEAVY,
        ),
      ).toEqual({ weight_g: 92_500, done: 1 }),
    );
    // What friends see and what records count is the logged set, so no later write may change it.
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
      weight_g: 92_500,
    });
  });

  it("counts every step of a fast swipe, also before the last one is drawn", async () => {
    await open();
    const step = screen.getByLabelText("Weight").props.onAccessibilityAction;
    await act(async () => {
      for (let i = 0; i < 3; i++)
        step({ nativeEvent: { actionName: "increment" } });
    });
    expect(
      await screen.findByRole("button", { name: "Weight 97.5 kg" }),
    ).toBeTruthy();
  });

  it("goes back to the saved weight when a stepped weight can't be saved", async () => {
    await open();
    db().exec(
      "CREATE TRIGGER full BEFORE UPDATE OF weight_g ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await fireEvent(screen.getByLabelText("Weight"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    // The weight saves once the plates settle.
    await act(() => jest.advanceTimersByTimeAsync(500));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Couldn't save", expect.anything()),
    );
    expect(
      await screen.findByRole("button", { name: "Weight 90 kg" }),
    ).toBeTruthy();
    // The stepper starts from 90 again too, not from the weight it lost.
    db().exec("DROP TRIGGER full");
    await fireEvent(screen.getByLabelText("Weight"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    expect(
      await screen.findByRole("button", { name: "Weight 92.5 kg" }),
    ).toBeTruthy();
  });

  it("still logs a set after a stepped weight couldn't be saved", async () => {
    await open();
    db().exec(
      "CREATE TRIGGER full BEFORE UPDATE OF weight_g ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await fireEvent(screen.getByLabelText("Weight"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    await act(() => jest.advanceTimersByTimeAsync(500));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Couldn't save", expect.anything()),
    );
    db().exec("DROP TRIGGER full");
    await screen.findByRole("button", { name: "Weight 90 kg" });
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await waitFor(() =>
      expect(
        row(
          "SELECT weight_g, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_HEAVY,
        ),
      ).toEqual({ weight_g: 90_000, done: 1 }),
    );
  });

  const step = (actionName: "increment" | "decrement") =>
    fireEvent(screen.getByLabelText("Weight"), "accessibilityAction", {
      nativeEvent: { actionName },
    });
  const press = (name: string | RegExp) =>
    fireEvent.press(screen.getByRole("button", { name }));
  const heavy = () => row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY);

  it("shows a typed weight after a plate went on and off again", async () => {
    await open();
    await step("increment");
    await step("decrement");
    await act(() => jest.advanceTimersByTimeAsync(500));
    await press("Weight 90 kg");
    for (const key of ["1", "2", "0", "Done"]) await press(key);
    expect(
      await screen.findByRole("button", { name: "Weight 120 kg" }),
    ).toBeTruthy();
    expect(heavy()).toEqual({ weight_g: 120_000 });
  });

  it.each([
    ["an exercise", [`${BENCH_NAME} options`, BENCH_NAME], "Edit"],
    ["the picker", ["Workout options", "Add exercise"], "New exercise"],
  ])("saves a number you typed before opening %s", async (_, taps, there) => {
    await open();
    await press("Weight 90 kg");
    for (const key of ["1", "0", "0"]) await press(key);
    for (const name of taps)
      await fireEvent.press(
        await screen.findByRole(name === BENCH_NAME ? "link" : "button", {
          name,
        }),
      );
    expect(await screen.findByRole("button", { name: there })).toBeTruthy();
    expect(heavy()).toEqual({ weight_g: 100_000 });
  });

  it("changes the weight in one place at a time while the pad is open", async () => {
    await open();
    await step("increment");
    await press("Weight 92.5 kg");
    // The plates save before the typed number, not over it.
    await waitFor(() => expect(heavy()).toEqual({ weight_g: 92_500 }));
    expect(screen.queryByLabelText("Weight")).toBeNull();
    for (const key of ["1", "0", "0"]) await press(key);
    await fireEvent(screen.getByTestId("lift-stage"), "touchStart", {
      nativeEvent: { changedTouches: [], touches: [] },
    });
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    await waitFor(() => expect(heavy()).toEqual({ weight_g: 100_000 }));
    expect(screen.getByLabelText("Weight").props.accessibilityValue).toEqual({
      text: "100 kg",
    });
  });

  it.each([
    ["a tall phone", 915, 24, true],
    ["a phone with a navigation bar", 853, 48, false],
    ["a short phone", 780, 24, false],
  ])("leaves room for the whole pad on %s", async (_, height, bottom, both) => {
    const before = Dimensions.get("window");
    const none = { top: 0, bottom: 0, left: 0, right: 0 };
    // Already a mock in tests. Restoring it would leave it with no answer.
    const insets = jest.mocked(SafeArea.useSafeAreaInsets);
    insets.mockReturnValue({ ...none, top: 28, bottom });
    Dimensions.set({ window: { width: 412, height, scale: 2, fontScale: 1 } });
    try {
      await open();
      expect(screen.queryByTestId("lift-stage")).toBeTruthy();
      await press("Weight 90 kg");
      expect(screen.queryByTestId("lift-stage") !== null).toBe(both);
      await press("Done");
      expect(screen.queryByTestId("lift-stage")).toBeTruthy();
    } finally {
      insets.mockReturnValue(none);
      await act(() => Dimensions.set({ window: before }));
    }
  });

  it.each([
    ["1x text on a small phone", 1, 711, false, true],
    ["1.3x text on a small phone", 1.2999999523162842, 711, true, true],
    ["2x text on a small phone", 2, 711, true, false],
    ["2x text on a tall phone", 2, 915, true, true],
    ["1.3x text on a tall phone", 1.2999999523162842, 915, false, true],
  ])(
    "closes the 3D for the sets' sake only when they need it, at %s",
    async (_, fontScale, height, tight, restFits) => {
      const before = Dimensions.get("window");
      Dimensions.set({ window: { width: 320, height, scale: 2, fontScale } });
      try {
        await open();
        // Whether a screen reader is on comes back a moment after the first draw.
        await act(async () => {
          await jest.advanceTimersByTimeAsync(3000);
        });
        expect(screen.queryByTestId("lift-stage") === null).toBe(tight);
        if (!tight) return;
        const rest = () =>
          screen.queryByRole("button", { name: "Rest 1 minute" });
        expect(rest()).toBeTruthy();
        await press("Show more controls");
        expect(screen.queryByTestId("lift-stage")).toBeTruthy();
        // Where it doesn't fit, the open deck would push it off the screen.
        expect(rest() !== null).toBe(restFits);
        await press("Show fewer controls");
        expect(screen.queryByTestId("lift-stage")).toBeNull();
        expect(rest()).toBeTruthy();
      } finally {
        await act(() => Dimensions.set({ window: before }));
      }
    },
  );

  it("starts closed for a screen reader too when large text needs the room, and then only your tap changes it", async () => {
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValueOnce(true);
    const before = Dimensions.get("window");
    Dimensions.set({
      window: { width: 320, height: 711, scale: 2, fontScale: 2 },
    });
    const later = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    try {
      await open();
      await later(5000);
      expect(screen.queryByTestId("lift-stage")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Rest 1 minute" }),
      ).toBeTruthy();
      await press("Show more controls");
      // A rest starts, and it stays open.
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await screen.findByLabelText("Set 3 of 3");
      await later(10_000);
      expect(screen.queryByTestId("lift-stage")).toBeTruthy();
      await press("Show fewer controls");
      await later(5000);
      expect(screen.queryByTestId("lift-stage")).toBeNull();
    } finally {
      await act(() => Dimensions.set({ window: before }));
    }
  });

  it("keeps a deck you opened in a rest open after it, with large text on a small phone", async () => {
    const before = Dimensions.get("window");
    Dimensions.set({
      window: { width: 320, height: 711, scale: 2, fontScale: 2 },
    });
    const later = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    try {
      await open();
      await later(3000);
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await later(5000);
      expect(screen.queryByTestId("lift-stage")).toBeNull();
      await press("Show more controls");
      expect(await screen.findByLabelText("Set 3 of 3")).toBeTruthy();
      await later(120_000);
      expect(screen.queryByTestId("lift-stage")).toBeTruthy();
      await press("Show fewer controls");
      expect(screen.queryByTestId("lift-stage")).toBeNull();
    } finally {
      await act(() => Dimensions.set({ window: before }));
    }
  });

  it("gets the figure ready again after the pad hid the weight, and not while it's hidden", async () => {
    const before = Dimensions.get("window");
    const warmUp = jest.spyOn(stageBox, "warmUp");
    const wait = () =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
    Dimensions.set({
      window: { width: 412, height: 700, scale: 2, fontScale: 1 },
    });
    try {
      await open();
      await wait();
      expect(warmUp).toHaveBeenCalledTimes(1);
      await press("Weight 90 kg");
      expect(screen.queryByTestId("lift-stage")).toBeNull();
      await wait();
      expect(warmUp).toHaveBeenCalledTimes(1);
      await press("Done");
      await wait();
      expect(warmUp).toHaveBeenCalledTimes(2);
    } finally {
      warmUp.mockRestore();
      await act(() => Dimensions.set({ window: before }));
    }
  });

  it("saves plates for their own set when the deck moves before they settle", async () => {
    await open();
    await step("increment");
    // Another phone unticks an earlier set, which takes the deck back to it.
    const next = active();
    const opener = next.entries[0]?.sets[0];
    if (!opener) throw new Error("no set");
    opener.completedAt = null;
    net.server.next = [
      { ...next, updatedAt: new Date(NOW + 1000).toISOString() },
    ];
    await net.changed();
    expect(await screen.findByLabelText("Set 1 of 3")).toBeTruthy();
    await waitFor(() => expect(heavy()).toEqual({ weight_g: 92_500 }));
  });

  it("loads no plates until a typed weight is stored", async () => {
    await open();
    await press("Weight 90 kg");
    for (const key of ["1", "2", "0"]) await press(key);
    let finishRead = () => {};
    const read = readWorkout.readActiveWorkout;
    jest
      .spyOn(readWorkout, "readActiveWorkout")
      .mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        return read(...args);
      });
    await press("Done");
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    // A plate now would go on the old 90 kg and be saved over the 120.
    expect(screen.queryByLabelText("Weight")).toBeNull();
    await act(async () => finishRead());
    await step("increment");
    await act(() => jest.advanceTimersByTimeAsync(500));
    expect(heavy()).toEqual({ weight_g: 122_500 });
  });

  it("keeps plates that still settle when the unit changes on another device", async () => {
    await open();
    await step("increment");
    net.server.profile = {
      id: USER_ID,
      displayName: "alex",
      weightUnit: "lb",
      updatedAt: new Date(NOW + 1000).toISOString(),
    };
    await net.changed();
    await waitFor(() => expect(heavy()).toEqual({ weight_g: 92_500 }));
    expect(
      await screen.findByRole("button", { name: /^Weight 203\.\d+ lb$/ }),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Weight").props.accessibilityValue.text,
    ).toMatch(/^203\.\d+ lb$/);
  });

  it("racks the bar you just used before the next exercise's equipment comes", async () => {
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(false);
    await open();
    // The bench's last open set goes, so ticking this one moves on to the row.
    db().exec(
      `UPDATE sets SET completed_at = '${ago(1)}' WHERE id = '${SET_EMPTY}'`,
    );
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: "Weight – kg" });
    // Nothing to load while the old bar is on its way to the rack.
    expect(screen.queryByLabelText("Weight")).toBeNull();
    // The deck closes for the rest once the bar is there.
    await later(1000);
    expect(screen.getByTestId("lift-stage")).toBeTruthy();
    await later(500);
    expect(inView()).toBe("one row");
    await press("Show more controls");
    expect(screen.getByLabelText("Weight")).toBeTruthy();
  });

  it("keeps the last weight in view, with nothing to load, once every set is done", async () => {
    await open();
    db().exec(
      `UPDATE sets SET completed_at = '${ago(1)}' WHERE id IN ('${SET_EMPTY}', '${SET_ROW}')`,
    );
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await waitFor(() => expect(screen.queryByLabelText("Weight")).toBeNull());
    expect(screen.getByTestId("lift-stage")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Weight/ })).toBeNull();
    // Unticking the set in the open exercise gives you a weight to load again.
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    expect(await screen.findByLabelText("Weight")).toBeTruthy();
  });

  it("shows the equipment of the open exercise once every set is done", async () => {
    await open();
    const set = jest.spyOn(stage, "set");
    const drawn = () =>
      new Set((set.mock.lastCall?.[0] ?? []).map(({ model }) => model.kind));
    db().exec(
      `UPDATE exercise_entries SET exercise_id = '${exerciseId("Dumbbell Shoulder Press")}' WHERE id = '${ROW_ENTRY}'`,
    );
    db().exec(
      `UPDATE sets SET weight_g = 20000, reps = 8 WHERE id = '${SET_ROW}'`,
    );
    db().exec(
      `UPDATE sets SET completed_at = '${ago(1)}' WHERE id = '${SET_EMPTY}'`,
    );
    // You pick the bench and log it, so the deck moves on and you log the dumbbells last.
    await press(/^Set 2, 90 × /);
    await fireEvent.press(
      screen.getByRole("checkbox", { name: "This set done" }),
    );
    await screen.findByRole("button", { name: "Heavier" });
    await fireEvent.press(
      screen.getByRole("checkbox", { name: "This set done" }),
    );
    await waitFor(() => expect(screen.queryByLabelText("Weight")).toBeNull());
    await act(() => jest.advanceTimersByTimeAsync(1500));
    // The list stays on the dumbbells, and so does the stage.
    expect(
      screen.getByRole("button", { name: "Dumbbell Shoulder Press" }),
    ).toBeTruthy();
    expect(drawn()).toContain("dumbbell");
    // Another exercise you open brings its own.
    await press(/^Barbell Bench Press.* sets logged$/);
    await waitFor(() => expect(drawn()).toContain("bar"));
    expect(drawn()).not.toContain("dumbbell");
    set.mockRestore();
  });

  describe("with more exercises", () => {
    const PRESS_NAME = "Dumbbell Shoulder Press";
    const CURL_NAME = "EZ-Bar Curl";
    const PRESS_1: Uuid = "0193c8a1-0000-7000-8000-0000000000c5";
    const PRESS_2: Uuid = "0193c8a1-0000-7000-8000-0000000000c6";

    /** The bench and the rows, then two sets each of shoulder press and curls. */
    const openMore = async () => {
      const extra = (position: number, name: string, ...ids: Uuid[]) => ({
        id: `0193c8a1-0000-7000-8000-0000000000c${position}`,
        exerciseId: exerciseId(name),
        position,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: ids.map((id, i) => set(id, i, 20, 10, null)),
      });
      net.server.workouts[1]?.entries.push(
        extra(2, PRESS_NAME, PRESS_1, PRESS_2),
        extra(
          3,
          CURL_NAME,
          "0193c8a1-0000-7000-8000-0000000000c7",
          "0193c8a1-0000-7000-8000-0000000000c8",
        ),
      );
      jest.useFakeTimers({ now: NOW });
      await renderRouter("./src/app", { initialUrl: "/" });
      await screen.findByLabelText(/ 1 of 8 sets done/);
      // The bench and the rows stay unlogged above it.
      await press(`${PRESS_NAME}, 0 of 2 sets logged`);
      await screen.findByRole("button", { name: PRESS_NAME });
    };
    const tick = async (name: string) => {
      // Not a double tap. Only the clock moves, so the deck doesn't close itself in between.
      jest.setSystemTime(Date.now() + 500);
      await fireEvent.press(screen.getByRole("checkbox", { name }));
    };
    /** The open exercise's name is a button of its own. */
    const isOpen = async (name: string, deck: string) => {
      expect(await screen.findByRole("button", { name })).toBeTruthy();
      expect(await screen.findByLabelText(deck)).toBeTruthy();
    };

    it("opens the exercise below a finished one, not the one you skipped, also after coming back", async () => {
      await openMore();
      await tick("This set done");
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await tick("This set done");
      await isOpen(CURL_NAME, "Set 1 of 2");
      // Coming back forgets what you tapped, and goes on from the last logged set.
      await press("Leave workout");
      await fireEvent.press(await screen.findByTestId("workout-bar"));
      // Coming back in a rest finds the deck in one row.
      await fireEvent.press(
        await screen.findByRole("button", { name: "Show more controls" }),
      );
      await isOpen(CURL_NAME, "Set 1 of 2");
      // Nothing is left below, so it's back to the first one with sets to log.
      await tick("This set done");
      await isOpen(CURL_NAME, "Set 2 of 2");
      await tick("This set done");
      await isOpen(BENCH_NAME, "Set 2 of 3");
    });

    it("moves on after a tick in the list too, but not off a set you still have to log", async () => {
      await openMore();
      await press(/^Set 2, 20 × 10/);
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await tick("Set 1 done");
      await screen.findByLabelText(/ 2 of 8 sets done/);
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await tick("Set 2 done");
      await isOpen(CURL_NAME, "Set 1 of 2");
    });

    it("moves on from a logged set you were looking at", async () => {
      await openMore();
      await tick("This set done");
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await press(/^Set 1, 20 × 10/);
      await isOpen(PRESS_NAME, "Set 1 of 2");
      await tick("Set 2 done");
      await isOpen(CURL_NAME, "Set 1 of 2");
    });

    it("keeps an exercise open that you move up", async () => {
      await openMore();
      await tick("This set done");
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await tick("This set done");
      await isOpen(CURL_NAME, "Set 1 of 2");
      await press(`${CURL_NAME} options`);
      await press("Move exercise, 4 of 4");
      await moveTo(CURL_NAME, "up");
      await act(() => jest.advanceTimersByTimeAsync(100));
      await isOpen(CURL_NAME, "Set 1 of 2");
    });

    it("keeps a finished exercise open when you delete its logged sets", async () => {
      await openMore();
      await tick("This set done");
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await tick("This set done");
      await isOpen(CURL_NAME, "Set 1 of 2");
      await press(`${PRESS_NAME}, 2 of 2 sets logged`);
      for (const left of [1, 0]) {
        await press(/^Set 1, 20 × 10/);
        await press("Set 1, Normal");
        await press("Delete set");
        await answerSheet("Delete");
        await screen.findByLabelText(
          new RegExp(` ${1 + left} of ${6 + left} sets done`),
        );
        await act(() => jest.advanceTimersByTimeAsync(100));
        expect(screen.getByRole("button", { name: PRESS_NAME })).toBeTruthy();
      }
    });

    it("keeps an exercise open when you untick its only logged set after coming back", async () => {
      await openMore();
      db().exec(`UPDATE sets SET completed_at = NULL WHERE id = '${SET_DONE}'`);
      await tick("This set done");
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await press("Leave workout");
      await fireEvent.press(await screen.findByTestId("workout-bar"));
      // Coming back in a rest finds the deck in one row.
      await fireEvent.press(
        await screen.findByRole("button", { name: "Show more controls" }),
      );
      await isOpen(PRESS_NAME, "Set 2 of 2");
      await tick("Set 1 done");
      await screen.findByLabelText(/ 0 of 8 sets done/);
      await isOpen(PRESS_NAME, "Set 1 of 2");
    });
  });

  it("moves nothing in a set's row when you select it, and keeps the outline off the check", async () => {
    await open();
    type Host = ReturnType<typeof screen.getByRole>;
    const styleOf = (node: unknown) =>
      StyleSheet.flatten((node as Host).props.style);
    const parts = () => {
      const check = screen.getByRole("checkbox", { name: "Set 1 done" });
      let row = check.parent as Host;
      while (styleOf(row)?.flexDirection !== "row") row = row.parent as Host;
      return {
        row: styleOf(row),
        check: styleOf(check),
        box: styleOf(check.children[0]),
        first: styleOf(row.children[0]),
      };
    };
    const { first: _, ...before } = parts();
    expect(before.check).toMatchObject({ width: 48, height: 48 });
    expect(before.box).toMatchObject({ width: 40, height: 40 });
    await press(/^Set 1, .* × /);
    await screen.findByLabelText("Set 1 of 3");
    const { first: outline, ...after } = parts();
    expect(after).toEqual(before);
    expect(outline).toMatchObject({ position: "absolute", borderWidth: 2 });
    // Clear space between the outline's inner edge and the box: right, then top and bottom.
    const { row, check, box } = after;
    const edge = outline.borderWidth;
    expect(
      row.paddingRight + (check.width - box.width) / 2 - (outline.right + edge),
    ).toBe(4);
    expect((row.minHeight - box.height) / 2 - (outline.top + edge)).toBe(4);
    expect((row.minHeight - box.height) / 2 - (outline.bottom + edge)).toBe(4);
  });

  it("stays on the exercise you opened while a tick was still saving", async () => {
    await open();
    await press(/^Set 1, .* × /);
    let finishRead = () => {};
    const read = readWorkout.readActiveWorkout;
    jest
      .spyOn(readWorkout, "readActiveWorkout")
      .mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        return read(...args);
      });
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await press(/^Bent Over Barbell Row/);
    await act(async () => finishRead());
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(
      row(
        "SELECT completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
        SET_HEAVY,
      ),
    ).toEqual({ done: 1 });
    expect(
      screen.getByRole("button", { name: "Bent Over Barbell Row" }),
    ).toBeTruthy();
  });

  it("stays on an exercise without sets you opened while an untick was still saving", async () => {
    net.server.workouts[1]?.entries[1]?.sets.splice(0);
    jest.useFakeTimers({ now: NOW });
    await renderRouter("./src/app", { initialUrl: "/" });
    await screen.findByLabelText(/ 1 of 3 sets done/);
    let finishRead = () => {};
    const read = readWorkout.readActiveWorkout;
    jest
      .spyOn(readWorkout, "readActiveWorkout")
      .mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        return read(...args);
      });
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    await press(/^Bent Over Barbell Row/);
    await act(async () => finishRead());
    await screen.findByLabelText(/ 0 of 3 sets done/);
    expect(screen.getByRole("button", { name: ROW_NAME })).toBeTruthy();
  });

  it.each([
    ["the only one", 0],
    ["below one with sets to log", 1],
  ])(
    "opens an exercise you add when the open one has no sets and is %s",
    async (_, above) => {
      net.server.workouts[1]?.entries.splice(0, 1 - above);
      jest.useFakeTimers({ now: NOW });
      await renderRouter("./src/app", { initialUrl: "/" });
      await screen.findByLabelText(
        above ? / 1 of 4 sets done/ : / 0 of 1 set done/,
      );
      if (above) await press(`${ROW_NAME}, 0 of 1 set logged`);
      await screen.findByRole("button", { name: ROW_NAME });
      await press("Set 1, Normal");
      await press("Delete set");
      await screen.findByLabelText(above ? / 1 of 3 sets done/ : /no sets yet/);
      const add = async () => {
        await press("Workout options");
        await fireEvent.press(
          screen.getAllByRole("button", { name: "Add exercise" })[0] as never,
        );
        return screen.findByLabelText("Search exercises");
      };
      // Coming back without one changes nothing, also when another phone adds one meanwhile.
      await add();
      const more = active();
      more.updatedAt = ago(0);
      more.entries.splice(0, 1 - above);
      const own = more.entries[above];
      if (!own) throw new Error("no row");
      more.entries.push({
        ...own,
        id: "00000000-0000-7000-8000-00000000d001",
        position: 5,
        exerciseId: exerciseId("Pullups"),
        sets: own.sets.map((s) => ({
          ...s,
          id: "00000000-0000-7000-8000-00000000d002",
        })),
      });
      own.sets = [];
      net.server.next = [more];
      await net.changed();
      await act(() => expoRouter.back());
      expect(
        await screen.findByRole("button", { name: /^Pullups, 0 of 1 set/ }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: ROW_NAME })).toBeTruthy();
      await fireEvent.changeText(await add(), "barbell curl");
      await fireEvent.press(
        await screen.findByRole("button", { name: /^Barbell Curl, / }),
      );
      expect(
        await screen.findByRole("button", { name: "Barbell Curl" }),
      ).toBeTruthy();
      // It opens once. After that, your own tap holds.
      await press(new RegExp(`^${ROW_NAME}, `));
      expect(screen.getByRole("button", { name: ROW_NAME })).toBeTruthy();
    },
  );

  it("leaves the equipment where it is when you pick reps", async () => {
    const set = jest.spyOn(stage, "set");
    const poses = () =>
      (set.mock.lastCall?.[0] ?? []).map(({ id }) => [id, stage.pose(id)]);
    await open();
    const before = poses();
    expect(before.length).toBeGreaterThan(3);
    await stepReps();
    await waitFor(() =>
      expect(row("SELECT reps FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        reps: 6,
      }),
    );
    expect(poses()).toEqual(before);
    set.mockRestore();
  });

  it("shows the same weight in the set's row and the big number while it still moves", async () => {
    await open();
    await step("increment");
    expect(screen.getByRole("button", { name: "Weight 92.5 kg" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Set 2, 92\.5 × / }),
    ).toBeTruthy();
    // Not saved yet.
    expect(heavy()).toEqual({ weight_g: 90_000 });
    await act(() => jest.advanceTimersByTimeAsync(500));
    expect(heavy()).toEqual({ weight_g: 92_500 });
    expect(
      screen.getByRole("button", { name: /^Set 2, 92\.5 × / }),
    ).toBeTruthy();
  });

  it("shows you doing a lift with your own weight, and takes added weight on the pad", async () => {
    await open();
    db().exec(
      `UPDATE exercise_entries SET exercise_id = '${exerciseId("Pullups")}' WHERE id = '${BENCH_ENTRY}'`,
    );
    // Any write reads the workout again.
    await stepReps();
    expect(
      await screen.findByLabelText("Works Lats. Biceps, Middle Back help"),
    ).toBeTruthy();
    const angle = () => people.angleOf("me") ?? 0;
    const before = angle();
    const figure = screen.getByRole("adjustable", { name: "Your figure" });
    await fireEvent(figure, "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    expect(angle()).toBeCloseTo(before + Math.PI / 4);
    // A tap doesn't turn it any more.
    await fireEvent.press(figure, { nativeEvent: { pageX: 9, pageY: 9 } });
    expect(angle()).toBeCloseTo(before + Math.PI / 4);
    // No plates and no shelf.
    expect(screen.queryByLabelText("Weight")).toBeNull();
    expect(screen.queryByRole("button", { name: /plate/ })).toBeNull();
    // The weight it was logged with stays.
    await press("Weight 90 kg");
    // A touch on the figure closes the pad, so it can't turn it too.
    expect(
      screen.queryByRole("adjustable", { name: "Your figure" }),
    ).toBeNull();
    for (const key of ["1", "5", "Done"]) await press(key);
    expect(
      await screen.findByRole("button", { name: "Weight 15 kg" }),
    ).toBeTruthy();
    expect(heavy()).toEqual({ weight_g: 15_000 });
  });

  describe("help from a band or a machine", () => {
    const BAND = "Band Assisted Pull-Up";
    /** Today's open workout has three empty sets of an assisted lift. */
    const openHelped = async (name = BAND) => {
      const today = active();
      const entry = today.entries[0];
      if (!entry) throw new Error("no entry");
      entry.exerciseId = exerciseId(name);
      entry.sets = [SET_DONE, SET_HEAVY, SET_EMPTY].map((id, i) =>
        set(id, i, null, null, null),
      );
      today.entries = [entry];
      net.server.workouts = [today];
      await open(/ 0 of 3 sets done/);
    };
    const stored = (id: Uuid) =>
      row(
        "SELECT weight_g, reps, pr_kinds_json AS pr_kinds FROM sets WHERE id = ?",
        id,
      );
    const type = async (field: RegExp, keys: string) => {
      await press(field);
      for (const key of [...keys, "Done"]) await press(key);
    };
    const log = async (kg: string, reps: string) => {
      await type(/^Weight /, kg);
      await type(/^Reps /, reps);
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "This set done" }),
      );
      await act(() => jest.advanceTimersByTimeAsync(1_000));
    };

    it("stores a typed 20 as help, so 30 after it is no record and 15 is", async () => {
      await openHelped();
      await log("20", "8");
      await log("30", "8");
      await log("15", "8");
      expect([SET_DONE, SET_HEAVY, SET_EMPTY].map(stored)).toEqual([
        { weight_g: -20_000, reps: 8, pr_kinds: "[]" },
        { weight_g: -30_000, reps: 8, pr_kinds: "[]" },
        { weight_g: -15_000, reps: 8, pr_kinds: '["weight"]' },
      ]);
    });

    it("switches between help and added weight with the pill", async () => {
      await openHelped();
      await type(/^Weight /, "20");
      expect(stored(SET_DONE)).toMatchObject({ weight_g: -20_000 });
      const played = recordHaptics();
      await press("Help");
      await screen.findByRole("button", { name: "Added weight" });
      await waitFor(() =>
        expect(stored(SET_DONE)).toMatchObject({ weight_g: 20_000 }),
      );
      expect(played).toHaveLength(1);
      await press("Added weight");
      await waitFor(() =>
        expect(stored(SET_DONE)).toMatchObject({ weight_g: -20_000 }),
      );
      await type(/^Weight /, "0");
      expect(
        await screen.findByRole("button", { name: "No help" }),
      ).toBeTruthy();
      expect(stored(SET_DONE)).toMatchObject({ weight_g: 0 });
    });

    it("doesn't log help while the switch to added weight fails to save", async () => {
      await openHelped();
      await type(/^Weight /, "20");
      await type(/^Reps /, "5");
      db().exec(
        "CREATE TRIGGER full BEFORE UPDATE OF weight_g ON sets WHEN NEW.weight_g IS NOT OLD.weight_g BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      const pill = screen.getByRole("button", { name: "Help" });
      const check = screen.getByRole("checkbox", { name: "This set done" });
      // In one go, so the switch is still being saved when the tick comes.
      await act(async () => {
        for (const node of [pill, check])
          node.props.onClick({ stopPropagation() {}, preventDefault() {} });
      });
      await waitFor(() =>
        expect(alertSpy).toHaveBeenCalledWith(
          "Couldn't save",
          expect.anything(),
        ),
      );
      await act(() => jest.advanceTimersByTimeAsync(100));
      const logged = () =>
        row(
          "SELECT weight_g, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_DONE,
        );
      expect(logged()).toEqual({ weight_g: -20_000, done: 0 });
      expect(await screen.findByRole("button", { name: "Help" })).toBeTruthy();
      db().exec("DROP TRIGGER full");
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "This set done" }),
      );
      await waitFor(() =>
        expect(logged()).toEqual({ weight_g: -20_000, done: 1 }),
      );
    });

    it("has no pill on other lifts", async () => {
      await open();
      for (const name of ["Help", "No help", "Added weight"])
        expect(screen.queryByRole("button", { name })).toBeNull();
    });

    it("says help once under the name, with a plain number for help and a plus for added weight", async () => {
      const before = lastWeek();
      const past = before.entries[0];
      if (!past) throw new Error("no entry");
      past.exerciseId = exerciseId(BAND);
      past.sets = past.sets.slice(0, 2);
      Object.assign(past.sets[0] ?? {}, { weightG: -25_000, reps: 8 });
      Object.assign(past.sets[1] ?? {}, { weightG: 25_000, reps: 8 });
      const today = active();
      const entry = today.entries[0];
      if (!entry) throw new Error("no entry");
      entry.exerciseId = exerciseId(BAND);
      entry.sets = [
        set(SET_DONE, 0, -20, 8, 5),
        set(SET_HEAVY, 1, 5, 8, 4),
        set(SET_EMPTY, 2, null, null, null),
      ];
      today.entries = [entry];
      net.server.workouts = [before, today];
      await open(/ 2 of 3 sets done/);
      // By default a text match turns the non-breaking spaces into plain ones.
      const raw = { normalizer: (text: string) => text };
      expect(
        screen.getByRole("button", {
          name: /^Set 1, 20 kilograms of help × 8/,
        }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: /^Set 2, 5 kilograms added × 8/,
        }),
      ).toBeTruthy();
      expect(screen.getByText(/, help(,|$)/)).toBeTruthy();
      expect(screen.getByText("20\u00a0×\u00a08", raw)).toBeTruthy();
      // The empty set plans to repeat it.
      expect(screen.getAllByText("+5\u00a0×\u00a08", raw)).toHaveLength(2);
    });

    it("keeps help in Zen", async () => {
      mockKvStore.set(
        "zen",
        JSON.stringify({ started: true, quietSeen: true }),
      );
      await openHelped();
      await type(/^Weight /, "20");
      await type(/^Reps /, "8");
      await press("Zen mode");
      await screen.findByRole("button", { name: "Leave Zen" });
      expect(
        screen.getByRole("button", { name: "Weight 20 kilograms of help" }),
      ).toBeTruthy();
      await press("Help");
      await waitFor(() =>
        expect(stored(SET_DONE)).toMatchObject({ weight_g: 20_000 }),
      );
      await press("Added weight");
      await waitFor(() =>
        expect(stored(SET_DONE)).toMatchObject({ weight_g: -20_000 }),
      );
      await press("Done");
      await waitFor(() =>
        expect(stored(SET_DONE)).toMatchObject({ weight_g: -20_000, reps: 8 }),
      );
    });
  });

  const inView = () =>
    screen.queryByRole("button", { name: "Show more controls" })
      ? "one row"
      : screen.queryByLabelText(/^Works /)
        ? "you"
        : "the weight";
  const later = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

  it("closes the 3D while you rest, down to the numbers and the check, and opens it when the rest is over", async () => {
    await open();
    expect(inView()).toBe("the weight");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    // The bar is seen in its rack first.
    expect(inView()).toBe("the weight");
    await later(2000);
    expect(inView()).toBe("one row");
    expect(screen.queryByTestId("lift-stage")).toBeNull();
    expect(screen.queryByTestId("rep-slider")).toBeNull();
    for (const name of [/^Weight \d/, /^Reps \d/, /^Resting /])
      expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "This set done" }),
    ).toBeTruthy();
    await press("Skip rest");
    await later(1000);
    expect(inView()).toBe("the weight");
  });

  it("shows the bar in its rack before the 3D closes", async () => {
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(false);
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(1000);
    expect(inView()).toBe("the weight");
    await later(1000);
    expect(inView()).toBe("one row");
  });

  it("waits with closing the 3D until the pad closes", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await press(/^Weight \d/);
    await later(10_000);
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(inView()).toBe("the weight");
    await press("Done");
    // You just typed the weight, so you may still pick the reps.
    await later(3000);
    expect(inView()).toBe("the weight");
    await later(3000);
    expect(inView()).toBe("one row");
  });

  it("opens the 3D by itself when the time is up", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    expect(inView()).toBe("one row");
    await later(125_000);
    expect(screen.getByLabelText(/^Rest over/)).toBeTruthy();
    expect(inView()).toBe("the weight");
  });

  it("never closes the 3D while you load it", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    const area = screen.getByTestId("lift-stage");
    const finger = (identifier: string) => ({ identifier });
    const touch = (type: string, changed: string, all: string[]) =>
      fireEvent(area, type, {
        nativeEvent: {
          changedTouches: [finger(changed)],
          touches: all.map(finger),
        },
      });
    await touch("touchStart", "1", ["1"]);
    await touch("touchStart", "2", ["1", "2"]);
    // The second finger goes, the first one stays.
    await touch("touchEnd", "2", ["1"]);
    await later(20_000);
    expect(inView()).toBe("the weight");
    // The finger still down is on the list under it.
    await touch("touchEnd", "1", ["3"]);
    await later(3000);
    // Another plate starts the wait again, with a tap or without one.
    await step("increment");
    await later(3000);
    expect(inView()).toBe("the weight");
    await later(2500);
    expect(inView()).toBe("one row");
  });

  it("switches at once when you ask, and keeps to it until the rest changes", async () => {
    await open();
    await press("Show the muscles");
    expect(inView()).toBe("you");
    // Nothing to load by accident.
    expect(screen.queryByLabelText("Weight")).toBeNull();
    await later(30_000);
    expect(inView()).toBe("you");
    await press("Show the weight");
    expect(inView()).toBe("the weight");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    expect(inView()).toBe("one row");
    // You want to load the next set during the rest.
    await press("Show more controls");
    await later(30_000);
    expect(inView()).toBe("the weight");
    // Another exercise keeps it open too.
    await press(`${ROW_NAME}, 0 of 1 set logged`);
    await screen.findByRole("button", { name: "Weight – kg" });
    await later(10_000);
    expect(inView()).toBe("the weight");
    // You aren't in the way during a rest.
    expect(
      screen.queryByRole("button", { name: "Show the muscles" }),
    ).toBeNull();
    await press("Show fewer controls");
    expect(inView()).toBe("one row");
  });

  it("forgets what you asked for once the rest has started", async () => {
    await open();
    await press("Show the muscles");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    expect(inView()).toBe("one row");
    await press("Skip rest");
    await later(1500);
    expect(inView()).toBe("the weight");
  });

  it("closes again when you untick a set and rest from it once more", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    await press("Show more controls");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 2 of 3");
    await apart();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(6000);
    expect(inView()).toBe("one row");
  });

  it("opens the pad from the one row, and stays one row until it closes", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    await press(/^Reps \d/);
    await later(125_000);
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByTestId("lift-stage")).toBeNull();
    for (const key of ["7", "Done"]) await press(key);
    await screen.findByRole("button", { name: "Reps 7" });
    await later(1500);
    expect(inView()).toBe("the weight");
  });

  it("doesn't open the 3D under a finger, also one on the list", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    const list = screen.getByTestId("workout-list");
    const touch = (type: string, touches: unknown[]) =>
      fireEvent(list, type, { nativeEvent: { touches } });
    // You pull the list as soon as you've ticked. The deck closes when you let go.
    await touch("touchStart", [{}]);
    await later(3000);
    expect(inView()).toBe("the weight");
    await touch("touchEnd", []);
    await later(200);
    expect(inView()).toBe("one row");
    await touch("touchStart", [{}]);
    await later(125_000);
    expect(screen.getByLabelText(/^Rest over/)).toBeTruthy();
    expect(inView()).toBe("one row");
    // Android takes the finger from the row when the scroll starts.
    await touch("touchCancel", []);
    await fireEvent(list, "scrollBeginDrag");
    // iOS may do so just after.
    await touch("touchCancel", []);
    await later(5000);
    expect(inView()).toBe("one row");
    await fireEvent(list, "scrollEndDrag");
    await later(1500);
    expect(inView()).toBe("the weight");
  });

  it("closes the 3D for a rest you start yourself, but not after you pick reps", async () => {
    await open();
    await press("Rest 2 minutes");
    const strip = screen.getByTestId("rep-slider");
    await fireEvent(strip, "touchStart", { nativeEvent: { touches: [{}] } });
    await later(6000);
    expect(inView()).toBe("the weight");
    await fireEvent(strip, "touchEnd", { nativeEvent: { touches: [] } });
    await later(3000);
    expect(inView()).toBe("the weight");
    await later(6000);
    expect(inView()).toBe("one row");
  });

  it("waits for a finger that slides a tray with many plates", async () => {
    mockKvStore.set(
      "gym",
      JSON.stringify({
        // More than fit on the wide screen of a test.
        kg: { plates: Array.from({ length: 20 }, (_, i) => 50 - i) },
      }),
    );
    await open();
    await press("Rest 2 minutes");
    let tray = screen.getByRole("button", {
      name: "Add 50 kg each side",
    }).parent;
    while (tray && tray.type !== "RCTScrollView") tray = tray.parent;
    if (!tray) throw new Error("the tray doesn't slide");
    await fireEvent(tray, "scrollBeginDrag");
    await later(6000);
    expect(inView()).toBe("the weight");
    await fireEvent(tray, "scrollEndDrag");
    await later(3000);
    expect(inView()).toBe("the weight");
    await later(2000);
    expect(inView()).toBe("one row");
  });

  it("closes for the next rest after the reps slider went away under a finger", async () => {
    await open();
    await press("Rest 2 minutes");
    await fireEvent(screen.getByTestId("rep-slider"), "touchStart", {
      nativeEvent: { touches: [{}] },
    });
    await press("Show fewer controls");
    await press("Skip rest");
    await later(1000);
    expect(inView()).toBe("the weight");
    await press("Rest 2 minutes");
    await later(6000);
    expect(inView()).toBe("one row");
  });

  it("closes for the next set after its reps slider came under a finger", async () => {
    await open();
    await fireEvent(screen.getByTestId("rep-slider"), "touchStart", {
      nativeEvent: { touches: [{}] },
    });
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(6000);
    expect(inView()).toBe("one row");
  });

  it("finds the deck as you left it when you come back in the same rest", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    const leaveAndReturn = async () => {
      await press("Leave workout");
      await fireEvent.press(await screen.findByTestId("workout-bar"));
      await screen.findByRole("button", { name: "Leave workout" });
      await screen.findByRole("button", { name: /^Weight \d/ });
    };
    await leaveAndReturn();
    expect(inView()).toBe("one row");
    await press("Show more controls");
    await leaveAndReturn();
    await later(10_000);
    expect(inView()).toBe("the weight");
  });

  it("doesn't close or open the 3D while you type a note", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    const keyboard = jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
    await later(3000);
    expect(inView()).toBe("the weight");
    keyboard.mockReturnValue(false);
    await later(1000);
    expect(inView()).toBe("one row");
    keyboard.mockReturnValue(true);
    await later(125_000);
    expect(screen.getByLabelText(/^Rest over/)).toBeTruthy();
    expect(inView()).toBe("one row");
    keyboard.mockReturnValue(false);
    await later(1000);
    expect(inView()).toBe("the weight");
  });

  it("forgets a drag that Android took away once you touch the screen again", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    const list = screen.getByTestId("workout-list");
    await fireEvent(list, "scrollBeginDrag");
    await press("Skip rest");
    await later(3000);
    expect(inView()).toBe("one row");
    await fireEvent(list, "touchStart", { nativeEvent: { touches: [{}] } });
    await fireEvent(list, "touchEnd", { nativeEvent: { touches: [] } });
    await later(1000);
    expect(inView()).toBe("the weight");
  });

  it("leaves the deck open until the phone says there's no screen reader", async () => {
    let answer: (on: boolean) => void = () => {};
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockReturnValueOnce(new Promise((done) => (answer = done)));
    await open();
    await press("Rest 2 minutes");
    await later(6000);
    expect(inView()).toBe("the weight");
    await act(async () => answer(false));
    await later(2000);
    expect(inView()).toBe("one row");
  });

  it("forgets a finger that Android took away when you switched apps", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    await fireEvent(screen.getByTestId("workout-list"), "scrollBeginDrag");
    await press("Skip rest");
    await later(3000);
    expect(inView()).toBe("one row");
    await appState("background");
    await appState("active");
    await later(1000);
    expect(inView()).toBe("the weight");
  });

  it("keeps the deck's set in view when the deck opens, but not when the keyboard does", async () => {
    await open();
    const { scrollTo } = (
      ScrollView as unknown as { prototype: { scrollTo: jest.Mock } }
    ).prototype;
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    const list = () => screen.getByTestId("workout-list");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(2000);
    expect(inView()).toBe("one row");
    const bench = screen.getByRole("button", {
      name: `${BENCH_NAME} options`,
    }).parent?.parent;
    if (!bench) throw new Error("no open exercise");
    await fireEvent(bench, "layout", layout(0, 500));
    await fireEvent(
      screen.getAllByRole("button", { name: /^Set 3, / })[0] as never,
      "layout",
      layout(400, 52),
    );
    await fireEvent(list(), "layout", layout(0, 600));
    await later(2000);
    scrollTo.mockClear();

    await fireEvent(list(), "layout", layout(0, 300));
    await later(50);
    expect(scrollTo).not.toHaveBeenCalled();
    await fireEvent(list(), "layout", layout(0, 600));

    await press("Show more controls");
    await fireEvent(list(), "layout", layout(0, 235));
    await later(50);
    expect(scrollTo.mock.calls).toEqual([[{ y: 225 }]]);

    // A closing deck only makes room, so what shortens the list just after isn't the deck.
    await later(2000);
    await press("Show fewer controls");
    await fireEvent(list(), "layout", layout(0, 600));
    await fireEvent(list(), "layout", layout(0, 300));
    await later(50);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  describe("drawers", () => {
    const benchName = () => screen.getByRole("button", { name: BENCH_NAME });
    const check = () => screen.getByRole("checkbox", { name: "This set done" });
    const logged = (id: Uuid) =>
      waitFor(() =>
        expect(
          row("SELECT completed_at FROM sets WHERE id = ?", id)?.completed_at,
        ).not.toBeNull(),
      );
    /** Pulls the deck by `dy` and lets go at `velocity`, in points a second. */
    const pull = async (
      from: "deck-drag" | "card-drag",
      dy: number,
      { velocity = 0, cancel = false } = {},
    ) => {
      const finger = createGestureController(from);
      const at = { translationY: dy, velocityY: velocity };
      await act(async () => {
        finger.begin({});
        finger.activate({ translationY: 0, velocityY: 0 });
        finger.update(at);
        if (cancel) finger.cancel(at);
        else finger.end(at);
      });
    };
    /** Gives views a size, so the slides play as on a phone. */
    const slides = () => {
      jest
        .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
        .mockResolvedValue(false);
      jest.spyOn(sizes, "sizeOf").mockImplementation((view) => {
        if (!view) return null;
        const id = (view as { props?: { testID?: string } }).props?.testID;
        return {
          width: id === "deck-card" ? 358 : 390,
          height: id === "deck-panel" ? 600 : 150,
        };
      });
    };

    it("closes an exercise on a second tap, and the deck keeps its set", async () => {
      const router = await open();
      const played = recordHaptics();
      expect(benchName()).toBeExpanded();
      await fireEvent.press(benchName());
      expect(router.getPathname()).toBe("/workout");
      expect(played.splice(0)).toEqual(["tick"]);
      expect(
        screen.queryByRole("button", { name: `${BENCH_NAME} options` }),
      ).toBeNull();
      const closed = screen.getByRole("button", {
        name: `${BENCH_NAME}, 1 of 3 sets logged`,
      });
      expect(closed).toBeCollapsed();
      expect(
        screen.getByRole("button", { name: `${ROW_NAME}, 0 of 1 set logged` }),
      ).toBeCollapsed();

      // The set still logs in one tap, and the next one comes.
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
      await fireEvent.press(check());
      await screen.findByLabelText("Set 3 of 3");
      await fireEvent.press(
        screen.getByRole("button", {
          name: `${BENCH_NAME}, 2 of 3 sets logged`,
        }),
      );
      expect(benchName()).toBeExpanded();
      expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
    });

    it("opens the next exercise after the last set, also with this one closed", async () => {
      await open();
      await fireEvent.press(benchName());
      await fireEvent.press(check());
      await screen.findByLabelText("Set 3 of 3");
      await apart();
      await fireEvent.press(check());
      expect(
        await screen.findByRole("button", { name: ROW_NAME }),
      ).toBeExpanded();
    });

    it("closes the deck by hand with no rest running, until you open it", async () => {
      await open();
      await press("Show fewer controls");
      expect(inView()).toBe("one row");
      // The next exercise keeps it closed.
      await press(`${ROW_NAME}, 0 of 1 set logged`);
      await later(10_000);
      expect(inView()).toBe("one row");
      await press("Show more controls");
      expect(inView()).toBe("the weight");
    });

    it.each([
      ["the one selected", /^Set 3, \d/, "Set 3 of 3"],
      ["a done one", /^Set 1, \d/, "Set 1 of 3"],
    ])(
      "opens the deck on a tap on a set in a rest: %s",
      async (_, name, at) => {
        await open();
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 2 done" }),
        );
        await screen.findByLabelText("Set 3 of 3");
        await later(2000);
        expect(inView()).toBe("one row");
        const played = recordHaptics();
        await press(name);
        expect(inView()).toBe("the weight");
        expect(screen.getByLabelText(at)).toBeTruthy();
        expect(played.splice(0)).toEqual(["tick"]);
        // By hand, so this rest doesn't close it again. A second tap doesn't either.
        await later(20_000);
        await press(name);
        await later(10_000);
        expect(inView()).toBe("the weight");
        expect(played).toEqual([]);
        expect(screen.getByRole("button", { name: /^Resting / })).toBeTruthy();
      },
    );

    it.each([
      ["the one selected", /^Set 3, \d/, "Set 3 of 3", false],
      ["a done one, with slides", /^Set 1, \d/, "Set 1 of 3", true],
    ])(
      "keeps the deck open on a tap on a set just after a tick: %s",
      async (_, name, at, sliding) => {
        if (sliding) slides();
        await open();
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 2 done" }),
        );
        await screen.findByLabelText("Set 3 of 3");
        await later(sliding ? 1000 : 200);
        expect(inView()).toBe("the weight");
        await press(name);
        await later(20_000);
        expect(inView()).toBe("the weight");
        expect(screen.getByLabelText(at)).toBeTruthy();
        // Only this rest. The next one closes it again.
        await press("Skip rest");
        await press("Rest 2 minutes");
        await later(6000);
        expect(inView()).toBe("one row");
      },
    );

    it("opens the deck on a tap on another open set, with no rest and with slides", async () => {
      slides();
      await open();
      await later(100);
      await press("Show fewer controls");
      await later(1500);
      await press(/^Set 3, \d/);
      // Both decks are there on the way, as after the arrow.
      expect(
        screen.getByTestId("deck-card", { includeHiddenElements: true }),
      ).toBeTruthy();
      await later(1500);
      expect(inView()).toBe("the weight");
      expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
    });

    it("leaves the deck closed for a set's number, its check and a closed exercise", async () => {
      await open();
      await press("Show fewer controls");
      await press("Set 2, Normal");
      await press("Close");
      await fireEvent(
        screen.getByRole("button", { name: /^Set 3, \d/ }),
        "longPress",
      );
      await press("Close");
      expect(inView()).toBe("one row");
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await logged(SET_HEAVY);
      await later(2000);
      expect(inView()).toBe("one row");
      await press(`${ROW_NAME}, 0 of 1 set logged`);
      await later(2000);
      expect(inView()).toBe("one row");
      // Its set is in the list now, and opens the deck like any other.
      await press(/^Set 1, [^N]/);
      expect(inView()).toBe("the weight");
    });

    it("doesn't open the deck for a finger that drags along a row", async () => {
      await open();
      await press("Show fewer controls");
      const set3 = screen.getByRole("button", { name: /^Set 3, \d/ });
      const at = (pageX: number, pageY: number) => ({
        nativeEvent: { pageX, pageY },
      });
      await fireEvent(set3, "pressIn", at(200, 300));
      await fireEvent.press(set3, at(260, 300));
      expect(inView()).toBe("one row");
      await fireEvent(set3, "pressIn", at(200, 300));
      await fireEvent.press(set3, at(204, 303));
      expect(inView()).toBe("the weight");
      // A scroll takes the finger, and then a screen reader presses the row.
      await press("Show fewer controls");
      await fireEvent(set3, "pressIn", at(200, 300));
      await fireEvent(set3, "pressOut", at(200, 320));
      await later(100);
      expect(inView()).toBe("one row");
      await fireEvent.press(set3, at(0, 0));
      expect(inView()).toBe("the weight");
    });

    it("opens the deck on a drop you tap, and not for the arrow that adds one", async () => {
      await open();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await screen.findByLabelText("Set 3 of 3");
      // The arrow also ends a rest, and that opens the deck. So no rest here.
      await press("Skip rest");
      await later(2000);
      await press("Show fewer controls");
      await press("Add a drop to set 2");
      const drop = await screen.findByRole("button", {
        name: /^Set 2, drop 1, \d/,
      });
      await later(2000);
      expect(inView()).toBe("one row");
      await fireEvent.press(drop);
      expect(inView()).toBe("the weight");
      expect(screen.getByLabelText(/^Set 2 of 3, drop 1/)).toBeTruthy();
    });

    it("puts the keyboard away for the deck, and brings a row the card half covers into view", async () => {
      await open();
      await press("Show fewer controls");
      const { scrollTo } = (
        ScrollView as unknown as { prototype: { scrollTo: jest.Mock } }
      ).prototype;
      const layout = (y: number, height: number) => ({
        nativeEvent: { layout: { x: 0, y, width: 390, height } },
      });
      const bench = screen.getByRole("button", {
        name: `${BENCH_NAME} options`,
      }).parent?.parent;
      if (!bench) throw new Error("no open exercise");
      await fireEvent(bench, "layout", layout(0, 500));
      await fireEvent(
        screen.getAllByRole("button", { name: /^Set 2, / })[0] as never,
        "layout",
        layout(400, 52),
      );
      await fireEvent(
        screen.getByTestId("workout-list"),
        "layout",
        layout(0, 430),
      );
      await later(2000);
      await fireEvent.scroll(screen.getByTestId("workout-list"), {
        nativeEvent: { contentOffset: { x: 0, y: 0 } },
      });
      scrollTo.mockClear();
      jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
      const dismiss = jest.spyOn(Keyboard, "dismiss");
      await press(/^Set 2, \d/);
      await later(100);
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(inView()).toBe("the weight");
      expect(scrollTo).toHaveBeenCalledWith({ y: 30 });
    });

    it("saves what you typed in the card before a tap on a set opens the deck", async () => {
      await open();
      await press("Show fewer controls");
      await press(/^Reps \d/);
      await press("7");
      await press(/^Set 2, \d/);
      await later(500);
      expect(inView()).toBe("the weight");
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      expect(row("SELECT reps FROM sets WHERE id = ?", SET_HEAVY)?.reps).toBe(
        7,
      );
      // A pad you haven't typed on goes too.
      await press("Show fewer controls");
      await press(/^Reps \d/);
      await press(/^Set 2, \d/);
      await later(500);
      expect(inView()).toBe("the weight");
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    });

    it("keeps the deck a tap opened when every set was done, with large text on a small phone", async () => {
      const before = Dimensions.get("window");
      Dimensions.set({
        window: { width: 320, height: 711, scale: 2, fontScale: 2 },
      });
      try {
        await open();
        db().exec(
          `UPDATE sets SET completed_at = '${ago(1)}' WHERE id IN ('${SET_EMPTY}', '${SET_ROW}')`,
        );
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 2 done" }),
        );
        await logged(SET_HEAVY);
        await press("Skip rest");
        await later(1500);
        if (inView() !== "one row") await press("Show fewer controls");
        expect(screen.getByText("All sets done")).toBeTruthy();
        await press(/^Set 1, \d/);
        await later(10_000);
        expect(inView()).toBe("the weight");
      } finally {
        await act(() => Dimensions.set({ window: before }));
      }
    });

    it("opens the deck on a tap on a set with a screen reader, which hears that it will", async () => {
      jest
        .mocked(AccessibilityInfo.isScreenReaderEnabled)
        .mockResolvedValue(true);
      try {
        await open();
        await press("Show fewer controls");
        const set3 = screen.getByRole("button", { name: /^Set 3, \d/ });
        expect(set3).toHaveProp(
          "accessibilityHint",
          "Opens the controls for this set below",
        );
        await fireEvent.press(set3);
        await later(10_000);
        expect(inView()).toBe("the weight");
      } finally {
        jest
          .mocked(AccessibilityInfo.isScreenReaderEnabled)
          .mockResolvedValue(false);
      }
    });

    it("goes back to closing and opening around rests after one starts", async () => {
      await open();
      await press("Show fewer controls");
      await fireEvent.press(check());
      await logged(SET_HEAVY);
      await later(2000);
      expect(inView()).toBe("one row");
      await press("Skip rest");
      await later(1500);
      expect(inView()).toBe("the weight");
    });

    it.each([false, true])("drags closed and open (slides: %s)", async (s) => {
      if (s) slides();
      await open();
      const played = recordHaptics();
      await later(100);
      await pull("deck-drag", 40);
      await later(1500);
      expect(inView()).toBe("the weight");
      expect(played).toEqual([]);
      await pull("deck-drag", 400);
      await later(1500);
      expect(inView()).toBe("one row");
      expect(played.splice(0)).toEqual(["tick"]);
      await pull("card-drag", -40);
      await later(1500);
      expect(inView()).toBe("one row");
      await pull("card-drag", -400);
      await later(1500);
      expect(inView()).toBe("the weight");
      // A short flick is enough. A touch the phone takes away isn't one.
      await pull("deck-drag", 30, { velocity: 900, cancel: true });
      await later(1500);
      expect(inView()).toBe("the weight");
      await pull("deck-drag", 30, { velocity: 900 });
      await later(1500);
      expect(inView()).toBe("one row");
      await pull("card-drag", -30, { velocity: -900 });
      await later(1500);
      expect(inView()).toBe("the weight");
    });

    /** How far up and down a finger goes before it drags. */
    const starts = (id: string) => {
      const { activeOffsetYStart: up, activeOffsetYEnd: down } =
        getByGestureTestId(id).config as Record<string, number>;
      return [up, down];
    };

    it("only drags the way it can go", async () => {
      await open();
      expect(starts("deck-drag")).toEqual([-100_000, 7]);
      await press("Show fewer controls");
      await later(1500);
      expect(starts("card-drag")).toEqual([-10, 100_000]);
    });

    it("drags both ways as it slides", async () => {
      slides();
      await open();
      await later(100);
      jest
        .spyOn(Animated, "spring")
        .mockImplementation(
          () => ({ start() {}, stop() {}, reset() {} }) as never,
        );
      await press("Show fewer controls");
      expect(starts("deck-drag")).toEqual([-7, 7]);
      expect(starts("card-drag")).toEqual([-10, 16]);
    });

    it("closes and opens on a tap on the grabber", async () => {
      await open();
      const grabber = () =>
        screen.getByTestId("deck-grabber", { includeHiddenElements: true });
      await fireEvent.press(grabber());
      expect(inView()).toBe("one row");
      await fireEvent.press(grabber());
      expect(inView()).toBe("the weight");
    });

    it("doesn't drag while the number pad is open", async () => {
      await open();
      await press(/^Weight \d/);
      expect(
        screen.queryByTestId("deck-grabber", { includeHiddenElements: true }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Show fewer controls" }),
      ).toBeNull();
      await press("Done");
      expect(
        screen.getByRole("button", { name: "Show fewer controls" }),
      ).toBeTruthy();
    });

    // On Android a field loses focus, and an empty note goes away, when the deck moves in the layout.
    it("stays over the list when the keyboard comes up for a note", async () => {
      await open();
      const place = () =>
        StyleSheet.flatten(screen.getByTestId("deck-panel").parent?.props.style)
          .position;
      expect(place()).toBe("absolute");
      await act(async () => {
        DeviceEventEmitter.emit("keyboardDidShow", {
          endCoordinates: { screenX: 0, screenY: 500, width: 390, height: 344 },
        });
      });
      expect(place()).toBe("absolute");
      await act(async () => {
        DeviceEventEmitter.emit("keyboardDidHide");
      });
    });

    it("doesn't drag the closed deck while its number pad is open", async () => {
      await open();
      await press("Show fewer controls");
      await press(/^Weight \d/);
      await press("9");
      expect(getByGestureTestId("card-drag").config.enabled).toBe(false);
      await press("Done");
      expect(getByGestureTestId("card-drag").config.enabled).toBe(true);
    });

    it("keeps a deck you closed closed through a rest with a screen reader", async () => {
      jest
        .mocked(AccessibilityInfo.isScreenReaderEnabled)
        .mockResolvedValue(true);
      try {
        await open();
        await press("Show fewer controls");
        await fireEvent.press(check());
        await logged(SET_HEAVY);
        await later(6000);
        expect(inView()).toBe("one row");
        // The rest being over does open it, as with one you closed in the rest.
        await press("Skip rest");
        await later(1500);
        expect(inView()).toBe("the weight");
      } finally {
        jest
          .mocked(AccessibilityInfo.isScreenReaderEnabled)
          .mockResolvedValue(false);
      }
    });

    it("counts a tap on the check while the deck and an exercise slide", async () => {
      slides();
      await open();
      await later(100);
      await fireEvent.press(benchName());
      await press("Show fewer controls");
      // Both decks are there on the way, and a screen reader finds only the one that comes.
      const panel = screen.getByTestId("deck-panel", {
        includeHiddenElements: true,
      });
      expect(panel).toHaveProp("accessibilityElementsHidden", true);
      expect(check()).toBeTruthy();
      // The open deck still covers the card at first, so a finger lands on its check.
      expect(panel).toHaveProp("pointerEvents", "box-none");
      expect(screen.getByTestId("deck-card")).toHaveProp(
        "pointerEvents",
        "none",
      );
      await fireEvent.press(
        within(panel).getByRole("checkbox", {
          name: "This set done",
          includeHiddenElements: true,
        }),
      );
      await logged(SET_HEAVY);
      // Then the card does.
      await later(250);
      expect(panel).toHaveProp("pointerEvents", "none");
      expect(screen.getByTestId("deck-card")).toHaveProp(
        "pointerEvents",
        "auto",
      );
      await later(1500);
      expect(inView()).toBe("one row");
    });

    it("turns the full rest strip into the small one on the way, with one of them to tap", async () => {
      slides();
      await open();
      await fireEvent.press(check());
      await logged(SET_HEAVY);
      await later(2000);
      await later(1500);
      expect(inView()).toBe("one row");
      const all = { includeHiddenElements: true };
      const inCard = () => within(screen.getByTestId("card-rest", all));
      const between = () => screen.queryByTestId("deck-rest-small", all);
      const icon = String.fromCharCode(glyphs.skip_next);
      expect(inCard().getByText(icon, all)).toBeTruthy();
      expect(between()).toBeNull();

      const finger = createGestureController("card-drag");
      await act(async () => {
        finger.begin({});
        finger.activate({ translationY: 0, velocityY: 0 });
      });
      // Both decks are there, and the open one has a copy of the small strip over its own.
      const copy = between();
      if (!copy) throw new Error("no small strip on the way");
      expect(copy).toHaveProp("pointerEvents", "none");
      expect(within(copy).getByText(icon, all)).toBeTruthy();
      expect(
        within(screen.getByTestId("deck-rest", all)).getByText("Skip", all),
      ).toBeTruthy();
      expect(screen.getAllByRole("button", { name: "Skip rest" })).toHaveLength(
        1,
      );
      await act(async () => finger.end({ translationY: -400, velocityY: 0 }));
      await later(1500);
      expect(inView()).toBe("the weight");
      expect(between()).toBeNull();
      expect(
        screen.getByRole("button", { name: "Skip rest" }),
      ).toHaveTextContent("Skip");
      expect(screen.queryByText(icon, all)).toBeNull();
    });

    it("keeps its height when the rest ends under your finger", async () => {
      slides();
      await open();
      await fireEvent.press(check());
      await logged(SET_HEAVY);
      await later(2000);
      await later(1500);
      expect(inView()).toBe("one row");
      const muscles = () =>
        screen.queryByLabelText("Show the muscles", {
          includeHiddenElements: true,
        });
      const finger = createGestureController("card-drag");
      await act(async () => {
        finger.begin({});
        finger.activate({ translationY: 0, velocityY: 0 });
      });
      await later(600_000);
      expect(
        screen.getAllByText("Rest over", { includeHiddenElements: true })
          .length,
      ).toBeGreaterThan(0);
      expect(muscles()).toBeNull();
      await act(async () => finger.end({ translationY: -400, velocityY: 0 }));
      await later(1500);
      expect(inView()).toBe("the weight");
      expect(muscles()).toBeTruthy();
    });

    it("comes back up with the weight, also when you were looking at the muscles", async () => {
      slides();
      await open();
      await later(100);
      await press("Show the muscles");
      await press("Show fewer controls");
      await later(1500);
      expect(inView()).toBe("one row");
      // A finger takes the card and holds it.
      const finger = createGestureController("card-drag");
      await act(async () => {
        finger.begin({});
        finger.activate({ translationY: 0, velocityY: 0 });
      });
      expect(
        screen.queryByLabelText(/^Works /, { includeHiddenElements: true }),
      ).toBeNull();
      await act(async () => finger.end({ translationY: -400, velocityY: 0 }));
      await later(1500);
      expect(inView()).toBe("the weight");
    });

    it.each([false, true])(
      "leaves no gap after a one-digit number, and still lets a finger hit it (closed: %s)",
      async (closed) => {
        await open();
        if (closed) await press("Show fewer controls");
        for (const name of [/^Weight \d/, /^(Reps \d|\d+ reps?$)/]) {
          const [number] = screen.getAllByRole("button", { name });
          if (!number) throw new Error("no number");
          expect(
            StyleSheet.flatten(number.props.style).minWidth,
          ).toBeUndefined();
          const { left, right } = number.props.hitSlop;
          // The narrowest digit is about 14 wide.
          expect(14 + left + right).toBeGreaterThanOrEqual(44);
        }
      },
    );

    it("is where it was going when you come back from Zen, also from halfway", async () => {
      mockKvStore.set(
        "zen",
        JSON.stringify({ started: true, quietSeen: true }),
      );
      slides();
      await open();
      await later(100);
      // Tests end every animation at once. These never do, as when their views go away.
      const endless = () => ({
        start() {},
        stop() {},
        reset() {},
      });
      const springs = [
        jest.spyOn(Animated, "spring").mockImplementation(endless as never),
        jest.spyOn(Animated, "parallel").mockImplementation(endless as never),
      ];
      await fireEvent.press(benchName());
      await press("Show fewer controls");
      const panel = () =>
        StyleSheet.flatten(
          screen.getByTestId("deck-panel", { includeHiddenElements: true })
            .props.style,
        );
      const benchMenu = () =>
        screen.queryByRole("button", {
          name: `${BENCH_NAME} options`,
          includeHiddenElements: true,
        });
      // Both are on their way.
      expect(panel().display).toBeUndefined();
      expect(benchMenu()).toBeTruthy();
      await press("Zen mode");
      await press("Leave Zen");
      expect(panel().display).toBe("none");
      expect(benchMenu()).toBeNull();
      expect(inView()).toBe("one row");
      for (const s of springs) s.mockRestore();
      await press("Show more controls");
      await later(1500);
      expect(inView()).toBe("the weight");
    });

    it("turns back when an exercise is tapped again halfway", async () => {
      slides();
      await open();
      await later(100);
      const chevron = () =>
        screen.getByTestId(`drawer-${BENCH_ENTRY}`, {
          includeHiddenElements: true,
        });
      await fireEvent.press(chevron());
      await later(60);
      await fireEvent.press(chevron());
      await later(1500);
      expect(benchName()).toBeExpanded();
      expect(
        screen.queryByRole("button", {
          name: `${BENCH_NAME}, 1 of 3 sets logged`,
        }),
      ).toBeNull();
    });
  });

  // On the web a bottom, also an undefined one over it, centres the chevron over all the sets.
  it("puts the open exercise's chevron beside its name", async () => {
    await open();
    const place = (id: string) =>
      StyleSheet.flatten(
        screen.getByTestId(`drawer-${id}`, { includeHiddenElements: true })
          .parent?.props.style,
      );
    expect(place(BENCH_ENTRY)).toMatchObject({ top: 8 });
    expect(place(BENCH_ENTRY)).not.toHaveProperty("bottom");
  });

  it("keeps a drop's row in view when the deck opens", async () => {
    await open();
    const { scrollTo } = (
      ScrollView as unknown as { prototype: { scrollTo: jest.Mock } }
    ).prototype;
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    const list = () => screen.getByTestId("workout-list");
    const bench = screen.getByRole("button", {
      name: `${BENCH_NAME} options`,
    }).parent?.parent;
    if (!bench) throw new Error("no open exercise");
    await fireEvent(bench, "layout", layout(0, 500));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await fireEvent.press(
      await screen.findByRole("button", { name: "Add a drop to set 2" }),
    );
    const drop = () =>
      screen.findByRole("button", { name: /^Set 2, drop 1, / });
    // It fits on its set's line, so the exercise keeps its size and gets no new layout.
    await fireEvent(await drop(), "layout", layout(0, 52));
    await fireEvent(
      screen.getByRole("button", { name: "Set 2, drop 1 options" }),
      "layout",
      layout(400, 52),
    );
    await fireEvent.press(
      screen.getByRole("checkbox", { name: "Set 2, drop 1 done" }),
    );
    await screen.findByRole("button", { name: "Skip rest" });
    await fireEvent.press(await drop());
    // A tap just after a tick keeps the deck open.
    await press("Show fewer controls");
    await later(2000);
    expect(inView()).toBe("one row");
    await fireEvent(list(), "layout", layout(0, 600));
    await later(2000);
    scrollTo.mockClear();
    await press("Show more controls");
    await fireEvent(list(), "layout", layout(0, 235));
    await later(50);
    expect(scrollTo.mock.calls).toEqual([[{ y: 225 }]]);
  });

  it("shrinks the deck without 3D and for your own weight too", async () => {
    await open();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await act(async () => glFailed(new Error("no GL")));
    await press("Rest 2 minutes");
    await later(3000);
    expect(inView()).toBe("one row");
    expect(screen.queryByRole("adjustable")).toBeNull();
    await press(/^Weight \d/);
    await press("Done");
    await press("Show more controls");
    expect(inView()).toBe("the weight");
    await press("Show fewer controls");
    await press(/^Set 1, \d/);
    expect(inView()).toBe("the weight");
    await press("Skip rest");
    await act(async () => forgetGlFailure());

    db().exec(
      `UPDATE exercise_entries SET exercise_id = '${exerciseId("Pullups")}' WHERE id = '${BENCH_ENTRY}'`,
    );
    await stepReps();
    await screen.findByRole("adjustable", { name: "Your figure" });
    await press("Rest 2 minutes");
    await later(6000);
    expect(inView()).toBe("one row");
    await press(/^Set 1, [^N]/);
    expect(inView()).toBe("you");
    await press("Show fewer controls");
    await press("Skip rest");
    await later(1000);
    expect(inView()).toBe("you");
  });

  it("keeps the weight in view after the workout's last set, also when you were looking at the muscles", async () => {
    await open();
    db().exec(
      `UPDATE sets SET completed_at = '${ago(1)}' WHERE id IN ('${SET_EMPTY}', '${SET_ROW}')`,
    );
    await press("Show the muscles");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Show the/ })).toBeNull(),
    );
    await later(10_000);
    expect(inView()).toBe("the weight");
  });

  it("leaves the deck open for a screen reader, which would lose its place, until you close it", async () => {
    // Already a mock in tests. Restoring it would leave it with no answer.
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValueOnce(true);
    await open();
    await press("Show the muscles");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByLabelText("Set 3 of 3");
    await later(10_000);
    expect(inView()).toBe("the weight");
    await press("Show fewer controls");
    expect(inView()).toBe("one row");
    // It stays closed in another exercise.
    await press(`${ROW_NAME}, 0 of 1 set logged`);
    await screen.findByRole("button", { name: "Weight – kg" });
    await later(10_000);
    expect(inView()).toBe("one row");
    await later(125_000);
    expect(screen.getByLabelText(/^Rest over/)).toBeTruthy();
    expect(inView()).toBe("the weight");
  });

  it("gets you ready ahead of time, but not under a finger", async () => {
    const warm = jest.spyOn(Director.prototype, "whenShown");
    await open();
    const area = screen.getByTestId("lift-stage");
    const finger = { identifier: "1" };
    await fireEvent(area, "touchStart", {
      nativeEvent: { changedTouches: [finger], touches: [finger] },
    });
    warm.mockClear();
    await later(20_000);
    expect(warm).not.toHaveBeenCalled();
    await fireEvent(area, "touchEnd", {
      nativeEvent: { changedTouches: [finger], touches: [] },
    });
    await later(800);
    expect(warm).not.toHaveBeenCalled();
    await later(1000);
    expect(warm).toHaveBeenCalled();
    warm.mockRestore();
  });

  it("goes back to the weight for another exercise", async () => {
    await open();
    await press("Show the muscles");
    expect(inView()).toBe("you");
    await press(
      /^Bent Over Barbell Row.* sets? logged$|^Bent Over Barbell Row/,
    );
    await screen.findByRole("button", { name: "Weight – kg" });
    expect(inView()).toBe("the weight");
    expect(
      screen.getByRole("button", { name: "Show the muscles" }),
    ).toBeTruthy();
  });

  it("has nothing to switch while the pad is open, or for a lift with your own weight", async () => {
    await open();
    await press("Weight 90 kg");
    expect(
      screen.queryByRole("button", { name: "Show the muscles" }),
    ).toBeNull();
    await press("Done");
    expect(
      screen.getByRole("button", { name: "Show the muscles" }),
    ).toBeTruthy();
    db().exec(
      `UPDATE exercise_entries SET exercise_id = '${exerciseId("Pullups")}' WHERE id = '${BENCH_ENTRY}'`,
    );
    await stepReps();
    await screen.findByRole("adjustable", { name: "Your figure" });
    expect(screen.queryByRole("button", { name: /^Show the/ })).toBeNull();
  });

  it("gets you going again for another set of the same exercise, but not for a write", async () => {
    await open();
    db().exec(
      `UPDATE exercise_entries SET exercise_id = '${exerciseId("Pullups")}' WHERE id = '${BENCH_ENTRY}'`,
    );
    await stepReps();
    await screen.findByRole("adjustable", { name: "Your figure" });
    const wake = jest.spyOn(people, "wake");
    await stepReps();
    await screen.findByRole("button", { name: /^Set 2, 90 × 7/ });
    expect(wake).not.toHaveBeenCalled();
    await press(/^Set 1, .* × /);
    expect(wake).toHaveBeenCalled();
    wake.mockRestore();
  });

  it("puts the shelf back when a save fails under a finger that still holds it", async () => {
    await open();
    db().exec(
      `UPDATE exercise_entries SET exercise_id = '${exerciseId("Dumbbell Shoulder Press")}' WHERE id = '${BENCH_ENTRY}'`,
    );
    await stepReps();
    await screen.findByRole("button", { name: "Heavier" });
    const shown = () => screen.getByLabelText("Weight").props;
    const before = shown().accessibilityValue.text;
    db().exec(
      "CREATE TRIGGER full BEFORE UPDATE OF weight_g ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    let at = 0;
    let last = 200;
    const touch = (x: number) => {
      at += 16;
      const from = last;
      last = x;
      const touches = {
        touchActive: true,
        startPageX: 200,
        startPageY: 60,
        startTimeStamp: 0,
        previousPageX: from,
        previousPageY: 60,
        previousTimeStamp: at - 16,
        currentPageX: x,
        currentPageY: 60,
        currentTimeStamp: at,
      };
      return {
        nativeEvent: { pageX: x, pageY: 60, touches: [{}] },
        touchHistory: {
          touchBank: [touches],
          numberActiveTouches: 1,
          indexOfSingleActiveTouch: 0,
          mostRecentTimeStamp: at,
        },
      };
    };
    await act(async () => {
      shown().onStartShouldSetResponder(touch(200));
      shown().onResponderGrant(touch(200));
      for (const x of [230, 280, 330]) shown().onResponderMove(touch(x));
    });
    // It moved the number, and the save fails with the finger still down.
    expect(
      screen.queryByRole("button", { name: `Weight ${before}` }),
    ).toBeNull();
    await act(() => jest.advanceTimersByTimeAsync(500));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Couldn't save", expect.anything()),
    );
    await screen.findByRole("button", { name: `Weight ${before}` });
    await act(async () => shown().onResponderRelease(touch(330)));
    expect(shown().accessibilityValue.text).toBe(before);
    expect(
      screen.getByRole("button", { name: `Weight ${before}` }),
    ).toBeTruthy();
    db().exec("DROP TRIGGER full");
  });

  it("has the flat stepper and bar when 3D doesn't work", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await open();
    await act(async () => glFailed(new Error("no GL")));
    expect(screen.queryByTestId("lift-stage")).toBeNull();
    expect(screen.getByText("+2.5")).toBeTruthy();
    // The first tap on the reps brings their slider.
    expect(screen.queryByTestId("rep-slider")).toBeNull();
    await press("Reps 5");
    await stepReps();
    await waitFor(() =>
      expect(row("SELECT reps FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        reps: 6,
      }),
    );
    await act(async () => forgetGlFailure());
  });

  it("draws the weight you're typing on the 3D, and the saved one again when you drop it", async () => {
    const set = jest.spyOn(stage, "set");
    /** The plates on both ends of the bar. */
    const drawn = () => {
      const nodes = set.mock.lastCall?.[0] ?? [];
      return nodes.filter((n) => n.id.startsWith("mine-")).length;
    };
    await open();
    await waitFor(() => expect(drawn()).toBeGreaterThan(0));
    const saved = drawn();
    await press("Weight 90 kg");
    expect(drawn()).toBe(saved);
    for (const key of ["6", "0"]) await press(key);
    expect(drawn()).toBeLessThan(saved);
    expect(screen.getByRole("button", { name: "Set 2, 60 × 5" })).toBeTruthy();
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
      weight_g: 90_000,
    });
    // Too heavy to save, so the picture goes back to the saved weight.
    for (const key of ["0", "0", "0"]) await press(key);
    expect(drawn()).toBe(saved);
    await press(/^Weight 60000/);
    expect(
      await screen.findByRole("button", { name: "Weight 90 kg" }),
    ).toBeTruthy();
    expect(drawn()).toBe(saved);
  });

  it("draws the weight you're typing on the flat bar, also while it saves", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await open();
    await act(async () => glFailed(new Error("no GL")));
    await press("Weight 90 kg");
    for (const key of ["1", "0", "0"]) await press(key);
    expect(screen.getByLabelText("25, 15 a side")).toBeTruthy();
    await press("Done");
    expect(screen.getByLabelText("25, 15 a side")).toBeTruthy();
    await waitFor(() =>
      expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
        weight_g: 100_000,
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Weight 100 kg" }),
    ).toBeTruthy();
    await act(async () => forgetGlFailure());
  });

  /** Opens the workout with the flat stepper, and slides a finger along it. */
  const openFlat = async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await open();
    await act(async () => glFailed(new Error("no GL")));
    const { layOut, slide } = sliderTouch("Weight");
    await layOut();
    return (from: number, to: number, lift = true) =>
      slide(from, to, lift ? undefined : "");
  };

  it("adds a step for a tap on the flat stepper, and logs it when you tick at once", async () => {
    const slide = await openFlat();
    const weight = (kg: number) =>
      screen.getByRole("button", { name: `Weight ${kg} kg` });
    // Five slots of 70: -5, -2.5, nothing, +2.5, +5.
    await slide(245, 245);
    expect(weight(92.5)).toBeTruthy();
    // Not saved yet, and the set's row already agrees.
    expect(
      screen.getByRole("button", { name: "Set 2, 92.5 × 5" }),
    ).toBeTruthy();
    await slide(315, 315);
    expect(weight(97.5)).toBeTruthy();
    await slide(105, 105);
    expect(weight(95)).toBeTruthy();
    await slide(175, 175);
    expect(weight(95)).toBeTruthy();
    await slide(245, 245);
    // The tick comes before the taps settle, and still logs what you see.
    await fireEvent.press(
      screen.getByRole("checkbox", { name: "This set done" }),
    );
    await waitFor(() =>
      expect(
        row(
          "SELECT weight_g, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_HEAVY,
        ),
      ).toEqual({ weight_g: 97_500, done: 1 }),
    );
    expect(await screen.findByText(/97.5 kg × 5/)).toBeTruthy();
    await act(async () => forgetGlFailure());
  });

  it("saves a tap on the flat stepper at once when you leave the app", async () => {
    const slide = await openFlat();
    const weight = () =>
      row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)?.weight_g;
    await slide(245, 245);
    expect(weight()).toBe(90_000);
    await appState("background");
    await later(50);
    expect(weight()).toBe(92_500);
    await act(async () => forgetGlFailure());
  });

  it("saves a plate at once when you leave the app", async () => {
    await open();
    const weight = () =>
      row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)?.weight_g;
    await fireEvent.press(
      await screen.findByRole("button", { name: "Add 5 kg each side" }),
    );
    expect(weight()).toBe(90_000);
    await appState("background");
    await later(50);
    expect(weight()).toBe(100_000);
  });

  it("drops a weight still held on the flat stepper when the set is logged", async () => {
    const slide = await openFlat();
    await slide(175, 245, false);
    expect(
      screen.getByRole("button", { name: "Set 2, 92.5 × 5" }),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await waitFor(() =>
      expect(
        row(
          "SELECT weight_g, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_HEAVY,
        ),
      ).toEqual({ weight_g: 90_000, done: 1 }),
    );
    expect(
      await screen.findByRole("button", { name: /^Set 2, 90 × 5/ }),
    ).toBeTruthy();
    await act(async () => forgetGlFailure());
  });

  it.each([
    ["weight", "weight_g"],
    ["reps", "reps"],
  ])(
    "doesn't log the old %s from the flat panel while the new one fails to save",
    async (name, column) => {
      const before = { weight_g: 90_000, reps: 5 };
      let slide: (from: number, to: number) => Promise<void> = await openFlat();
      if (name === "reps") {
        await press("Reps 5");
        const touch = sliderTouch("Reps");
        await touch.layOut();
        slide = touch.slide;
      }
      db().exec(
        `CREATE TRIGGER full BEFORE UPDATE OF ${column} ON sets WHEN NEW.${column} IS NOT OLD.${column} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
      );
      const click = { stopPropagation() {}, preventDefault() {} };
      const check = screen.getByRole("checkbox", { name: "Set 2 done" });
      // In one go, so the save is still on its way when the tick comes.
      await act(async () => {
        const step = slide(175, 245);
        check.props.onClick(click);
        await step;
      });
      await waitFor(() =>
        expect(alertSpy).toHaveBeenCalledWith(
          "Couldn't save",
          expect.anything(),
        ),
      );
      // Time for the tick, but not for Home's pictures, which load the equipment.
      await act(() => jest.advanceTimersByTimeAsync(100));
      const logged = () =>
        row(
          "SELECT weight_g, reps, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
          SET_HEAVY,
        );
      expect(logged()).toEqual({ ...before, done: 0 });
      db().exec("DROP TRIGGER full");
      expect(
        await screen.findByRole("button", { name: "Set 2, 90 × 5" }),
      ).toBeTruthy();
      // The old number is back on screen, so this tick may log it.
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await waitFor(() => expect(logged()).toEqual({ ...before, done: 1 }));
      await act(async () => forgetGlFailure());
    },
  );

  it("forgets the bars when you sign out before a plate is saved", async () => {
    mockKvStore.set("splashSeen", "1");
    await open();
    await press("Weight 90 kg");
    for (const key of ["1", "0", "Done"]) await press(key);
    await screen.findByRole("button", { name: "10 kg bar" });
    await act(async () => expoRouter.push("/settings/account"));
    const signOut = await screen.findByRole("button", { name: "Sign out" });
    await fireEvent.press(signOut);
    // Still under Settings, and not saved yet when the workout goes.
    await fireEvent.press(
      screen.getByRole("button", {
        name: "Add 5 kg each side",
        includeHiddenElements: true,
      }),
    );
    await answerSheet("Sign out");
    await screen.findByRole("header", { name: "Sign in" });
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(mockKvStore.get("exerciseBars")).toBeUndefined();
  });

  it("draws the flat bar with your own bars and plates, and leaves the weight alone", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockKvStore.set(
      "gym",
      JSON.stringify({ kg: { barbell: [18], plates: [20, 10, 5] } }),
    );
    await open();
    await act(async () => glFailed(new Error("no GL")));
    // 90 kg isn't something these make, so 2 kg goes uncovered.
    expect(
      screen.getByLabelText("20, 10, 5 a side, plus 1, 18 kg bar"),
    ).toBeTruthy();
    expect(row("SELECT weight_g FROM sets WHERE id = ?", SET_HEAVY)).toEqual({
      weight_g: 90_000,
    });
    await act(async () => forgetGlFailure());
  });

  it("leaves the rest's dial closed on the next rest after a countdown ends", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Resting / }),
    );
    expect(screen.getByText("Rest")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(95_000));
    expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 3 done" }));
    expect(
      await screen.findByRole("button", { name: /^Resting / }),
    ).toBeTruthy();
    expect(screen.queryByText("Rest")).toBeNull();
  });

  it("keeps the rest's dial open on a tap inside its sheet", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Resting / }),
    );
    await fireEvent.press(screen.getByText("Rest"));
    expect(screen.getByText("Rest")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Rest")).toBeNull();
  });

  const restTime = (name: RegExp) => screen.getByRole("button", { name });
  const tick = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

  it("counts rest down by default, on an install that never chose", async () => {
    await open();
    expect(mockKvStore.has("restDirection")).toBe(false);
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: /^Resting 1:(30|29)$/ });
    expect(mockRestNotification.show).toHaveBeenLastCalledWith(
      expect.any(Number),
      expect.any(Number),
      false,
      expect.any(String),
      expect.any(Boolean),
      "",
    );
    await tick(95_000);
    // It counts from the end of the rest, and never down again.
    expect(screen.getByLabelText(/^Rest over \+0:0[4567]$/)).toBeTruthy();
    expect(screen.getByText(/^\+0:0[4567]$/)).toBeTruthy();
    await tick(10_000);
    expect(screen.getByLabelText(/^Rest over \+0:1[4567]$/)).toBeTruthy();
    await tick(80_000);
    expect(screen.getByLabelText(/^Rest over \+1:3[4567]$/)).toBeTruthy();
  });

  it("keeps Rest over beside the time with large text, so the strip doesn't grow", async () => {
    const before = Dimensions.get("window");
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await tick(95_000);
    try {
      await act(() =>
        Dimensions.set({ window: { ...before, width: 320, fontScale: 2 } }),
      );
      const over = screen.getByText("Rest over");
      expect(StyleSheet.flatten(over.props.style).flex).toBe(1);
      // Like the words on the buttons before it.
      expect(over.props.maxFontSizeMultiplier).toBe(1);
      expect(screen.getByText("Done").props.maxFontSizeMultiplier).toBe(1);
    } finally {
      await act(() => Dimensions.set({ window: before }));
    }
  });

  it.each([false, true])(
    "skips until the rest is over, then says Done (closed: %s)",
    async (closed) => {
      await open();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await later(2000);
      expect(inView()).toBe("one row");
      if (!closed) await press("Show more controls");
      // The open deck has room for the words.
      const icon = (name: "skip_next" | "check") =>
        String.fromCharCode(glyphs[name]);
      const SKIP = closed ? icon("skip_next") : "Skip";
      const DONE = closed ? icon("check") : "Done";
      const skip = () => screen.queryByRole("button", { name: "Skip rest" });
      const done = () => screen.queryByRole("button", { name: "Done resting" });
      await screen.findByRole("button", { name: /^Resting / });
      expect(skip()).toHaveTextContent(SKIP);
      expect(done()).toBeNull();
      await tick(95_000);
      expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
      // The deck opened by itself.
      if (closed) await press("Show fewer controls");
      expect(skip()).toBeNull();
      const button = screen.getByRole("button", { name: "Done resting" });
      expect(button).toHaveTextContent(DONE);
      await fireEvent.press(button);
      expect(done()).toBeNull();
      expect(screen.queryByText("Rest over")).toBeNull();
      expect(mockKvStore.has("rest")).toBe(false);
    },
  );

  it("counts rest up from the set and then from its end, and −15 and +15 only move the end", async () => {
    mockKvStore.set("restDirection", "up");
    const haptics = require("expo-haptics") as {
      performAndroidHapticsAsync: jest.Mock;
    };
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: /^Resting for 0:0[01]$/ });
    const [start = 0, end = 0, countUp] =
      mockRestNotification.show.mock.lastCall ?? [];
    expect(countUp).toBe(true);
    expect(start).toBeGreaterThanOrEqual(NOW);

    await tick(20_000);
    expect(restTime(/^Resting for 0:2[01]$/)).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "15 seconds more" }),
    );
    expect(restTime(/^Resting for 0:2[01]$/)).toBeTruthy();
    await tick(75_000);
    // Past 1:30, but +15 moved the end to 1:45.
    expect(restTime(/^Resting for 1:3[56]$/)).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "15 seconds less" }),
    );
    // The end was 5 seconds ago, so it's the time since then and not since the set.
    expect(await screen.findByLabelText(/^Rest over \+0:0[56]$/)).toBe(
      screen.getByText(/^\+0:0[56]$/),
    );
    expect(mockRestNotification.show).toHaveBeenLastCalledWith(
      start,
      end,
      true,
      expect.any(String),
      expect.any(Boolean),
      "",
    );

    haptics.performAndroidHapticsAsync.mockClear();
    mockRestNotification.show.mockClear();
    await tick(90_000);
    expect(screen.getByLabelText(/^Rest over \+1:3[56]$/)).toBeTruthy();
    // It alerts once, at the end.
    expect(haptics.performAndroidHapticsAsync).not.toHaveBeenCalled();
    expect(mockRestNotification.show).not.toHaveBeenCalled();
  });

  it("keeps counting up from the set when the dial changes the rest", async () => {
    mockKvStore.set("restDirection", "up");
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: /^Resting for / });
    await tick(20_000);
    await fireEvent.press(restTime(/^Resting for 0:2[01]$/));
    // 1:10 is left, and the dial opens at the next quarter.
    expect(
      screen.getByRole("button", { name: "Rest, 1 minute 15 seconds" }),
    ).toBeTruthy();
    // It stands still while the rest goes on, also once under 1:00 is left.
    await tick(12_000);
    expect(
      screen.getByRole("button", { name: "Rest, 1 minute 15 seconds" }),
    ).toBeTruthy();
    // The strip under the sheet has one too.
    const more = () =>
      screen.getAllByRole("button", { name: "15 seconds more" })[1] as never;
    for (let i = 0; i < 3; i++) await fireEvent.press(more());
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    await tick(98_000);
    expect(restTime(/^Resting for 2:1[01]$/)).toBeTruthy();
    await tick(28_000);
    expect(screen.getByLabelText(/^Rest over \+0:0[567]$/)).toBeTruthy();
  });

  it("closes the rest's dial once the rest is up, and opens it afresh for the next", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: /^Resting 1:/ });
    await fireEvent.press(restTime(/^Resting 1:/));
    expect(screen.getByText("From now")).toBeTruthy();
    // Also while you type.
    await fireEvent.press(
      screen.getByRole("button", { name: "Rest, 1 minute 30 seconds" }),
    );
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    await tick(95_000);
    expect(screen.getByLabelText(/^Rest over/)).toBeTruthy();
    // The sheet and its pad are gone.
    expect(screen.queryByText("From now")).toBeNull();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Done resting" }));
    await fireEvent.press(
      screen.getByRole("button", { name: "Rest 3 minutes" }),
    );
    expect(screen.queryByText("From now")).toBeNull();
    await fireEvent.press(restTime(/^Resting /));
    expect(
      screen.getByRole("button", { name: "Rest, 3 minutes" }),
    ).toBeTruthy();
  });

  it("never leaves less than 15 seconds from the dial or the pad", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: /^Resting 1:/ });
    await tick(80_000);
    await fireEvent.press(restTime(/^Resting 0:(10|9)$/));
    const time = () => screen.getByRole("button", { name: "Rest, 15 seconds" });
    // The strip under the sheet has one too.
    await fireEvent.press(
      screen.getAllByRole("button", { name: "15 seconds less" })[1] as never,
    );
    await fireEvent.press(time());
    const done = () => screen.getByRole("button", { name: "Done" });
    await fireEvent.press(screen.getByRole("button", { name: "5" }));
    expect(done()).toBeDisabled();
    await fireEvent.press(screen.getByRole("button", { name: "0" }));
    expect(done()).toBeEnabled();
  });

  describe("rest alerts", () => {
    const haptics = () =>
      (require("expo-haptics") as { performAndroidHapticsAsync: jest.Mock })
        .performAndroidHapticsAsync;
    const logSet2 = async () => {
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await screen.findByRole("button", { name: "Skip rest" });
    };
    /** What the last call put on the lock screen and in the alarm. */
    const shown = () => {
      const [startedAt, endsAt, countUp] =
        mockRestNotification.show.mock.lastCall ?? [];
      if (startedAt === undefined || !endsAt) throw new Error("no rest shown");
      return { startedAt, endsAt, countUp };
    };
    const saved = () =>
      JSON.parse(mockKvStore.get("rest") ?? "null")?.rests?.[0] ?? null;
    const MIN = 60_000;
    /** As a version without sides saved it. */
    const save = (over: object, timer: object = {}) =>
      mockKvStore.set(
        "rest",
        JSON.stringify({
          workoutId: ACTIVE,
          timer: {
            startedAt: NOW - 20_000,
            endsAt: NOW + 70_000,
            readyMs: 90_000,
            ...timer,
          },
          ...over,
        }),
      );
    beforeEach(() => {
      mockRestNotification.show.mockClear();
      mockRestNotification.hide.mockClear();
      haptics().mockClear();
    });

    it("moves the alarm with −15, +15 and the dial, and cancels it on Skip", async () => {
      await open();
      await logSet2();
      const first = shown();
      expect(first.endsAt - first.startedAt).toBe(90_000);

      await fireEvent.press(
        screen.getByRole("button", { name: "15 seconds more" }),
      );
      expect(shown()).toEqual({
        ...first,
        endsAt: first.endsAt + 15_000,
      });
      await fireEvent.press(
        screen.getByRole("button", { name: "15 seconds less" }),
      );
      expect(shown()).toEqual(first);

      await fireEvent.press(restTime(/^Resting 1:/));
      await fireEvent.press(
        screen.getByRole("button", { name: "Rest, 1 minute 30 seconds" }),
      );
      for (const name of ["3", "0", "0", "Done", "Close"])
        await fireEvent.press(screen.getByRole("button", { name }));
      expect(shown().endsAt).toBeGreaterThanOrEqual(NOW + 3 * MIN);
      expect(shown().startedAt).toBe(first.startedAt);
      expect(saved().timer.endsAt).toBe(shown().endsAt);

      const hidden = mockRestNotification.hide.mock.calls.length;
      await fireEvent.press(screen.getByRole("button", { name: "Skip rest" }));
      expect(mockRestNotification.hide).toHaveBeenCalledTimes(hidden + 1);
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
      expect(haptics()).not.toHaveBeenCalledWith("Long_Press");
    });

    describe("settings", () => {
      const set = (settings: object) =>
        mockKvStore.set("restSettings", JSON.stringify(settings));
      const flip = (name: string) =>
        fireEvent.press(screen.getByRole("switch", { name }));
      const press = (name: string | RegExp) =>
        fireEvent.press(screen.getByRole("button", { name }));
      const REST = "Start a rest after each set";
      const AWAKE = "Keep screen on while you rest";
      const openSettings = async () => {
        await act(async () => expoRouter.push("/settings"));
        await screen.findByRole("switch", { name: REST });
      };
      const openMore = async () => {
        await openSettings();
        await press(/^More about rest/);
        await screen.findByRole("switch", { name: AWAKE });
      };
      const pick = (name: string) =>
        fireEvent.press(screen.getByRole("tab", { name }));
      const alerts = () => mockRestNotification.setAlerts.mock.lastCall;
      beforeEach(() => {
        mockRestNotification.setAlerts.mockClear();
      });

      it("tells the notification how to alert, also after a restart", async () => {
        await open();
        await waitFor(() =>
          expect(alerts()).toEqual([false, true, false, false]),
        );
        await openMore();
        // It ends a ring, so another setting mustn't call it.
        mockRestNotification.setAlerts.mockClear();
        await flip(AWAKE);
        expect(alerts()).toBeUndefined();
        await pick("Long");
        expect(alerts()).toEqual([false, true, true, false]);
        await pick("Short");
        await pick("Until I stop it");
        expect(alerts()).toEqual([false, true, false, true]);
        await act(async () => expoRouter.back());
        const more = (about: string) =>
          screen.getByRole("button", { name: `More about rest. ${about}` });
        more("Counts down, buzzes until you stop it, screen on");
        mockRestNotification.setAlerts.mockClear();
        await pick("Both");
        expect(alerts()).toEqual([true, true, false, true]);
        more("Counts down, rings until you stop it, screen on");
        await pick("Sound");
        expect(alerts()).toEqual([true, false, false, true]);
        await press(/^More about rest/);
        await screen.findByRole("tab", { name: "Until I stop it" });
        expect(screen.queryByRole("tab", { name: "Long" })).toBeNull();
        await act(async () => expoRouter.back());
        await pick("Silent");
        expect(mockRestNotification.setAlerts).toHaveBeenCalledTimes(3);
        // Nothing is left to go on ringing.
        more("Counts down, screen on");
        await press(/^More about rest/);
        await screen.findByRole("switch", { name: AWAKE });
        expect(
          screen.queryByRole("tab", { name: "Until I stop it" }),
        ).toBeNull();

        await cleanup();
        mockRestNotification.setAlerts.mockClear();
        await renderRouter("./src/app", { initialUrl: "/settings" });
        await waitFor(() =>
          expect(alerts()).toEqual([false, false, false, true]),
        );
        expect(mockRestNotification.setAlerts).toHaveBeenCalledTimes(1);
      });

      it("tells the native side once that a rest ended in front", async () => {
        await open();
        await logSet2();
        await press("15 seconds less");
        const alerted = () =>
          mockRestNotification.show.mock.calls.filter((c) => c[4]).length;
        expect(alerted()).toBe(0);
        await tick(76_000);
        expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
        expect(alerted()).toBe(1);
        await tick(10 * MIN);
        expect(alerted()).toBe(1);
      });

      it("leaves the haptic out when the native side takes the alert", async () => {
        await open();
        await logSet2();
        mockRestNotification.show.mockReturnValue(true);
        await tick(91_000);
        expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
        expect(haptics()).not.toHaveBeenCalledWith("Long_Press");
        mockRestNotification.show.mockReturnValue(false);
      });

      it("posts silently when you come back, which ends a ring", async () => {
        await open();
        await logSet2();
        const before = shown();
        await appState("background");
        mockRestNotification.show.mockClear();
        await appState("active");
        expect(shown()).toEqual(before);
        expect(mockRestNotification.show.mock.calls.map((c) => c[4])).toEqual([
          false,
        ]);
      });

      it("leaves a rest that ends in the background to the alarm", async () => {
        await open();
        await logSet2();
        await appState("background");
        mockRestNotification.show.mockClear();
        await tick(91_000);
        expect(mockRestNotification.show).not.toHaveBeenCalled();
        await appState("active");
        await tick(500);
        // Once, because a second one would cut short a late alert that starts now.
        expect(mockRestNotification.show).toHaveBeenCalledTimes(1);
        expect(mockRestNotification.show.mock.calls.some((c) => c[4])).toBe(
          false,
        );
        expect(haptics()).not.toHaveBeenCalledWith("Long_Press");
      });

      it("keeps the saved settings under a change made before they're read", async () => {
        set({ defaultSeconds: 135, sound: true });
        const storage = require("expo-sqlite/kv-store").default as {
          getItem: jest.Mock<(key: string) => Promise<string | null>>;
        };
        const read = storage.getItem.getMockImplementation();
        let land = () => {};
        const held = new Promise<void>((resolve) => {
          land = resolve;
        });
        storage.getItem.mockImplementation(async (key) => {
          if (key === "restSettings") await held;
          return mockKvStore.get(key) ?? null;
        });
        await open();
        await openMore();
        await flip(AWAKE);
        await act(async () => land());
        if (read) storage.getItem.mockImplementation(read);
        await waitFor(() =>
          expect(
            JSON.parse(mockKvStore.get("restSettings") ?? ""),
          ).toMatchObject({
            defaultSeconds: 135,
            sound: true,
            keepScreenOn: true,
          }),
        );
      });

      it("plays no haptic at the end with vibration off", async () => {
        set({ vibration: false });
        await open();
        await logSet2();
        await tick(91_000);
        expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
        expect(haptics()).not.toHaveBeenCalledWith("Long_Press");
      });

      it("rests for the typed default, but not where the exercise has its own", async () => {
        await open();
        await openSettings();
        await press("Rest, 1 minute 30 seconds");
        await press("0");
        expect(
          screen.getByRole("button", { name: "Done" }).props.accessibilityState,
        ).toMatchObject({ disabled: true });
        for (const key of ["2", "1", "5"]) await press(key);
        await press("Done");
        expect(
          screen.getByRole("button", {
            name: "Rest, 2 minutes 15 seconds",
          }),
        ).toBeTruthy();
        await act(async () => expoRouter.back());
        await logSet2();
        expect(shown().endsAt - shown().startedAt).toBe(135_000);
        await press(`${BENCH_NAME} options`);
        await press(/^Rest, /);
        for (const key of ["1", "0", "0"]) await press(key);
        await press("Done");
        await press("Close");
        await screen.findByText(/rest 1:00/);
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 3 done" }),
        );
        await waitFor(() =>
          expect(shown().endsAt - shown().startedAt).toBe(60_000),
        );
      });

      describe("by exercise", () => {
        const rests = () =>
          JSON.parse(mockKvStore.get("restSettings") ?? "{}").exercises;
        const length = () => shown().endsAt - shown().startedAt;
        const entryRest = () =>
          row(
            "SELECT rest_seconds FROM exercise_entries WHERE id = ?",
            BENCH_ENTRY,
          );
        const menu = () => press(`${BENCH_NAME} options`);

        it("remembers any typed rest, also after a restart, and forgets it on Default", async () => {
          set({ defaultSeconds: 60 });
          await open();
          await menu();
          await press("Rest, 1 minute");
          await dragSheet(200);
          // Back to the menu.
          expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
          await press("Rest, 1 minute");
          expect(sheetDrags()).toBe(true);
          for (const key of ["2", "1", "5"]) await press(key);
          // A slip would lose what's typed.
          expect(sheetDrags()).toBe(false);
          await dragSheet(200);
          await press("Done");
          await screen.findByText(/rest 2:15/);
          expect(rests()).toEqual({ [BENCH]: 135 });
          expect(entryRest()).toEqual({ rest_seconds: null });

          await cleanup();
          await open();
          await screen.findByText(/rest 2:15/);
          await logSet2();
          expect(length()).toBe(135_000);

          await menu();
          expect(
            screen.getByRole("button", { name: "Rest, 2 minutes 15 seconds" }),
          ).toBeTruthy();
          await press("Back to default, 1:00");
          expect(screen.getByText("Your default rest")).toBeTruthy();
          await waitFor(() => expect(rests()).toEqual({}));
          await press("Close");
          await fireEvent.press(
            screen.getByRole("checkbox", { name: "Set 3 done" }),
          );
          await waitFor(() => expect(length()).toBe(60_000));
        });

        it("keeps both of two quick picks when the first save is slow", async () => {
          await open();
          const storage = require("expo-sqlite/kv-store").default as {
            setItem: jest.Mock<(key: string, value: string) => Promise<void>>;
          };
          const save = storage.setItem.getMockImplementation();
          if (!save) throw new Error("no setItem");
          let land = () => {};
          const held = new Promise<void>((resolve) => {
            land = resolve;
          });
          let saves = 0;
          storage.setItem.mockImplementation(async (key, value) => {
            if (key === "restSettings" && ++saves === 1) await held;
            await save(key, value);
          });
          await menu();
          await press("15 seconds more");
          await press("15 seconds more");
          await act(async () => land());
          storage.setItem.mockImplementation(save);
          await waitFor(() => expect(rests()).toEqual({ [BENCH]: 120 }));
          expect(saves).toBe(2);
        });

        /** Drags the ruler, where 18 points are 15 seconds and left is more. */
        const dragRest = async (dx: number, cancel = false) => {
          const finger = createGestureController("rest-drag");
          await act(async () => {
            finger.begin({});
            finger.activate({ translationX: 0, velocityX: 0 });
            finger.update({ translationX: dx, velocityX: 0 });
            if (cancel) finger.cancel({ translationX: dx, velocityX: 0 });
            else finger.end({ translationX: dx, velocityX: 0 });
          });
        };

        it("saves the time a drag on the ruler stops on, and nothing when it's cut off", async () => {
          await open();
          await menu();
          await dragRest(-36);
          await waitFor(() => expect(rests()).toEqual({ [BENCH]: 120 }));
          await dragRest(-36, true);
          expect(
            screen.getByRole("button", { name: "Rest, 2 minutes" }),
          ).toBeTruthy();
          expect(rests()).toEqual({ [BENCH]: 120 });
        });

        it.each([
          ["longer than the ruler", 600, -5, "Rest, 10 minutes"],
          [
            "longer than the ruler, dragged for more",
            600,
            -90,
            "Rest, 10 minutes",
          ],
          ["between two marks", 100, -5, "Rest, 1 minute 40 seconds"],
        ])(
          "keeps a rest %s when a drag passes no mark",
          async (_, seconds, dx, name) => {
            set({ exercises: { [BENCH]: seconds } });
            await open();
            await menu();
            await dragRest(dx);
            expect(screen.getByRole("button", { name })).toBeTruthy();
            expect(rests()).toEqual({ [BENCH]: seconds });
          },
        );

        it("closes the note's box for the pad, with what you typed saved to the right note", async () => {
          await open();
          await menu();
          await press("Add note");
          await fireEvent.press(
            screen.getByRole("tab", { name: "Today only" }),
          );
          await fireEvent.changeText(
            screen.getByLabelText("Note for today"),
            "Strap on",
          );
          await press(/^Rest, /);
          await press("2");
          await press("0");
          await press("0");
          await press("Done");
          expect(
            await screen.findByRole("button", { name: "Note, Strap on" }),
          ).toBeTruthy();
          expect(screen.queryByLabelText("Note for every time")).toBeNull();
          expect(
            row("SELECT notes FROM exercise_entries WHERE id = ?", BENCH_ENTRY),
          ).toEqual({ notes: "Strap on" });
          expect(row("SELECT count(*) AS n FROM exercise_notes")).toEqual({
            n: 0,
          });
        });

        it("starts no rest after an exercise set to Off", async () => {
          set({ exercises: { [BENCH]: 0 } });
          await open();
          await screen.findByText(/rest off/);
          await fireEvent.press(
            screen.getByRole("checkbox", { name: "Set 2 done" }),
          );
          await screen.findByLabelText(/ 2 of 4 sets done/);
          expect(mockRestNotification.show).not.toHaveBeenCalled();
        });

        it("lets a routine's rest win, and changes that one for this workout only", async () => {
          set({ exercises: { [BENCH]: 45 } });
          const today = active();
          const entry = today.entries[0];
          if (!entry) throw new Error("no entry");
          entry.restSeconds = 180;
          net.server.workouts = [lastWeek(), today];
          await open();
          await screen.findByText(/rest 3:00/);
          await menu();
          // Faster than they save, and each one counts.
          for (let taps = 0; taps < 4; taps++) await press("15 seconds less");
          await waitFor(() =>
            expect(entryRest()).toEqual({ rest_seconds: 120 }),
          );
          await press("Close");
          expect(rests()).toEqual({ [BENCH]: 45 });
          await logSet2();
          expect(length()).toBe(120_000);
          // Default means the default, so it drops both.
          await menu();
          await press("Back to default, 1:30");
          await waitFor(() =>
            expect(entryRest()).toEqual({ rest_seconds: null }),
          );
          expect(rests()).toEqual({});
        });

        it("counts quick picks from the default while Back to default saves", async () => {
          const today = active();
          const entry = today.entries[0];
          if (!entry) throw new Error("no entry");
          entry.restSeconds = 180;
          net.server.workouts = [lastWeek(), today];
          await open();
          await screen.findByText(/rest 3:00/);
          await menu();
          let finish = () => {};
          mockCommitGate = new Promise<void>((resolve) => {
            finish = resolve;
          });
          try {
            await press("Back to default, 1:30");
            await press("15 seconds more");
            await press("15 seconds more");
            expect(
              screen.getByRole("button", { name: "Rest, 2 minutes" }),
            ).toBeTruthy();
          } finally {
            mockCommitGate = null;
            await act(async () => finish());
          }
          await waitFor(() =>
            expect(entryRest()).toEqual({ rest_seconds: null }),
          );
          expect(rests()).toEqual({ [BENCH]: 120 });
          expect(
            await screen.findByRole("button", { name: "Rest, 2 minutes" }),
          ).toBeTruthy();
        });

        it("counts taps that come before the menu draws again", async () => {
          const today = active();
          const entry = today.entries[0];
          if (!entry) throw new Error("no entry");
          entry.restSeconds = 180;
          net.server.workouts = [lastWeek(), today];
          await open();
          await screen.findByText(/rest 3:00/);
          await menu();
          const back = screen.getByRole("button", {
            name: "Back to default, 1:30",
          });
          const plus = screen.getByRole("button", { name: "15 seconds more" });
          await act(async () => {
            for (const button of [back, plus, plus])
              button.props.onClick({ nativeEvent: {} });
          });
          await waitFor(() => expect(rests()).toEqual({ [BENCH]: 120 }));
          expect(
            await screen.findByRole("button", { name: "Rest, 2 minutes" }),
          ).toBeTruthy();
        });

        it("drags the default in Settings no lower than 15 seconds", async () => {
          await open();
          await openSettings();
          await dragRest(400);
          await screen.findByRole("button", { name: "Rest, 15 seconds" });
          await waitFor(() =>
            expect(
              JSON.parse(mockKvStore.get("restSettings") ?? "{}")
                .defaultSeconds,
            ).toBe(15),
          );
        });

        it("lists them in Settings, to change or remove", async () => {
          set({ sound: true, exercises: { [BENCH]: 135, [ROW]: 0 } });
          await open();
          await openMore();
          await press("Rest by exercise. 2 with their own");
          await press(`${ROW_NAME}, Off`);
          expect(
            screen.getByRole("button", { name: "Rest, off" }),
          ).toBeTruthy();
          // It stays open, so each tap counts.
          await press("15 seconds more");
          await press("15 seconds more");
          await waitFor(() => expect(rests()[ROW]).toBe(30));
          // The number types any other time.
          await press("Rest, 30 seconds");
          for (const key of ["1", "0", "0"]) await press(key);
          await press("Done");
          await press("Close");
          await screen.findByRole("button", { name: `${ROW_NAME}, 1:00` });
          await press(`${BENCH_NAME}, 2:15`);
          await press("Back to default, 1:30");
          // That was all, so the sheet is gone too.
          expect(screen.queryByText("Rest after each set")).toBeNull();
          await waitFor(() => expect(rests()).toEqual({ [ROW]: 60 }));
          expect(
            screen.queryByRole("button", { name: `${BENCH_NAME}, 2:15` }),
          ).toBeNull();
          await press(`${ROW_NAME}, 1:00`);
          await press("Back to default, 1:30");
          await act(async () => expoRouter.back());
          await screen.findByRole("switch", { name: AWAKE });
          expect(
            screen.queryByRole("button", { name: /^Rest by exercise/ }),
          ).toBeNull();
          expect(rests()).toEqual({});
          expect(JSON.parse(mockKvStore.get("restSettings") ?? "").sound).toBe(
            true,
          );
        });
      });

      it("refuses a default over an hour", async () => {
        await open();
        await openSettings();
        await press(/^Rest, /);
        for (const key of ["6", "0", "0", "1"]) await press(key);
        expect(
          screen.getByRole("button", { name: "Done" }).props.accessibilityState,
        ).toMatchObject({ disabled: true });
      });

      it("ends the running rest when turned off, and starts none", async () => {
        await open();
        await logSet2();
        await openSettings();
        await flip(REST);
        await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
        expect(mockRestNotification.hide).toHaveBeenCalled();
        expect(screen.queryByRole("tab", { name: "Sound" })).toBeNull();
        await act(async () => expoRouter.back());
        mockRestNotification.show.mockClear();
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 3 done" }),
        );
        await screen.findByLabelText(/ 3 of 4 sets done/);
        expect(mockRestNotification.show).not.toHaveBeenCalled();
        // Hidden, so there is no preset to start one with either.
        expect(
          screen.queryByRole("button", { name: "Rest 1 minute" }),
        ).toBeNull();
      });

      it("ends a rest started before it read that rests are off", async () => {
        set({ on: false });
        const storage = require("expo-sqlite/kv-store").default as {
          getItem: jest.Mock<(key: string) => Promise<string | null>>;
        };
        const read = storage.getItem.getMockImplementation();
        let land = () => {};
        const held = new Promise<void>((resolve) => {
          land = resolve;
        });
        storage.getItem.mockImplementation(async (key) => {
          if (key === "restSettings") await held;
          return mockKvStore.get(key) ?? null;
        });
        await open();
        await logSet2();
        await waitFor(() => expect(mockKvStore.has("rest")).toBe(true));
        await act(async () => land());
        if (read) storage.getItem.mockImplementation(read);
        await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
        expect(mockRestNotification.hide).toHaveBeenCalled();
      });

      it("starts no rest when turned off while the set was saving", async () => {
        await open();
        let land = () => {};
        const held = new Promise<void>((resolve) => {
          land = resolve;
        });
        // The save waits for this between its write and its re-read.
        const trigger = jest
          .spyOn(SyncEngine.prototype, "trigger")
          .mockImplementation((reason) =>
            reason === "local_write"
              ? (held as unknown as undefined)
              : undefined,
          );
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 2 done" }),
        );
        await openSettings();
        await flip(REST);
        await act(async () => land());
        trigger.mockRestore();
        await tick(1000);
        await act(async () => expoRouter.back());
        await screen.findByLabelText(/ 2 of 4 sets done/);
        expect(mockRestNotification.show).not.toHaveBeenCalled();
        expect(mockKvStore.has("rest")).toBe(false);
      });

      it("keeps the screen on while resting, and for as long again after it", async () => {
        set({ keepScreenOn: true });
        await open();
        expect(mockScreen.keptOn).toBe(false);
        await logSet2();
        expect(mockScreen.keptOn).toBe(true);
        await tick(95_000);
        expect(mockScreen.keptOn).toBe(true);
        await tick(90_000);
        expect(mockScreen.keptOn).toBe(false);
      });

      it("leaves the screen alone by default", async () => {
        await open();
        await logSet2();
        expect(mockScreen.keptOn).toBe(false);
      });

      it("steps the default by 15 seconds, and no lower than 15", async () => {
        set({ defaultSeconds: 40 });
        await open();
        await openSettings();
        const saved = () =>
          JSON.parse(mockKvStore.get("restSettings") ?? "").defaultSeconds;
        for (const seconds of [30, 15, 15]) {
          await press("15 seconds less");
          await waitFor(() => expect(saved()).toBe(seconds));
        }
        await press("15 seconds more");
        await waitFor(() => expect(saved()).toBe(30));
      });

      it("has no alerts to pick on an iPhone, only the clock and the screen", async () => {
        await open();
        await openSettings();
        const os = jest.replaceProperty(Platform, "OS", "ios");
        try {
          await press("15 seconds more");
          expect(screen.queryByRole("tab", { name: "Silent" })).toBeNull();
          await press("More about rest. Counts down");
          await screen.findByRole("switch", { name: AWAKE });
          expect(screen.queryByRole("tab", { name: "Once" })).toBeNull();
          expect(screen.queryByRole("tab", { name: "Short" })).toBeNull();
        } finally {
          os.restore();
        }
      });

      it("offers exact alarms only while Android has them off", async () => {
        mockRestNotification.exactAlarmsOff.mockReturnValue(true);
        await open();
        await openSettings();
        // The buzz before a timed set can be late too, and that one has no Silent.
        await fireEvent.press(screen.getByRole("tab", { name: "Silent" }));
        await press("Allow exact alarms");
        expect(mockRestNotification.openExactAlarmSettings).toHaveBeenCalled();
        mockRestNotification.exactAlarmsOff.mockReturnValue(false);
        await appState("active");
        expect(screen.queryByText("Alerts can be late")).toBeNull();
      });
    });

    describe("the notification's buttons", () => {
      /** Presses a button on the notification, as RestAlerts.kt reports it. */
      const press = async (change: object, running = true) => {
        const json = JSON.stringify(change);
        mockRestNotification.pendingChange.mockImplementation((side) =>
          side === "" ? json : "",
        );
        mockRestNotification.acknowledge.mockImplementation((_side, id) => {
          if (id === json)
            mockRestNotification.pendingChange.mockReturnValue("");
        });
        if (running)
          await act(async () => {
            DeviceEventEmitter.emit("restNotificationChanged");
          });
        return json;
      };
      beforeEach(() => {
        mockRestNotification.pendingChange.mockReset().mockReturnValue("");
        mockRestNotification.acknowledge.mockReset();
      });

      /** The next save waits until the returned function runs. */
      const holdSave = () => {
        const storage = require("expo-sqlite/kv-store").default as {
          setItem: jest.Mock<(key: string, value: string) => Promise<void>>;
        };
        let finish = () => {};
        const held = new Promise<void>((resolve) => {
          finish = resolve;
        });
        storage.setItem.mockImplementationOnce(async (key, value) => {
          await held;
          mockKvStore.set(key, value);
        });
        return () => finish();
      };

      it("names the exercise and set, and keeps the name when the rest moves", async () => {
        await open();
        await logSet2();
        const label = () => mockRestNotification.show.mock.lastCall?.[3];
        expect(label()).toMatch(/^.+, set \d$/);
        const first = label();
        await fireEvent.press(
          screen.getByRole("button", { name: "15 seconds more" }),
        );
        expect(label()).toBe(first);
      });

      it("doesn't name a set of an earlier workout for a preset", async () => {
        save({ workoutId: "an-ended-workout", label: "Squat, set 3" });
        await open();
        await fireEvent.press(
          await screen.findByRole("button", { name: "Rest 1 minute" }),
        );
        await waitFor(() => expect(saved()?.workoutId).toBe(ACTIVE));
        expect(saved().label).toBeUndefined();
        expect(mockRestNotification.show.mock.lastCall?.[3]).toBe("");
      });

      it("adds a minute to the running rest, and acknowledges once it's saved", async () => {
        await open();
        await logSet2();
        const { startedAt, endsAt } = shown();
        const finishSave = holdSave();
        const json = await press({
          startedAt,
          knownEnds: [endsAt],
          endsAt: endsAt + MIN,
        });
        expect(shown().endsAt).toBe(endsAt + MIN);
        expect(mockRestNotification.acknowledge).not.toHaveBeenCalled();
        await act(async () => finishSave());
        await waitFor(() =>
          expect(mockRestNotification.acknowledge).toHaveBeenCalledWith(
            "",
            json,
          ),
        );
        expect(saved().timer.endsAt).toBe(endsAt + MIN);
        expect(shown().endsAt).toBe(endsAt + MIN);
        expect(screen.getByLabelText(/^Resting 2:/)).toBeTruthy();
      });

      it("takes a second press that comes before the first is saved", async () => {
        await open();
        await logSet2();
        const { startedAt, endsAt } = shown();
        const once = endsAt + MIN;
        const finishSave = holdSave();
        await press({ startedAt, knownEnds: [endsAt], endsAt: once });
        expect(shown().endsAt).toBe(once);
        const json = await press({
          startedAt,
          knownEnds: [endsAt, once],
          endsAt: once + MIN,
        });
        expect(mockRestNotification.acknowledge).not.toHaveBeenCalled();
        await act(async () => finishSave());
        await waitFor(() =>
          expect(mockRestNotification.acknowledge).toHaveBeenCalledWith(
            "",
            json,
          ),
        );
        expect(shown().endsAt).toBe(once + MIN);
        expect(saved().timer.endsAt).toBe(once + MIN);
      });

      it("ends the rest on Skip or Done", async () => {
        await open();
        await logSet2();
        const { startedAt, endsAt } = shown();
        await press({ startedAt, knownEnds: [endsAt], endsAt: null });
        await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
        expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
      });

      it("plays no haptic for +1 min or Done, also when the rest was over", async () => {
        await open();
        await logSet2();
        const { startedAt, endsAt } = shown();
        await act(() =>
          jest.advanceTimersByTimeAsync(endsAt - Date.now() + 1_000),
        );
        expect(await screen.findByText("Rest over")).toBeTruthy();
        const played = recordHaptics();
        const later = Date.now() + MIN;
        await press({ startedAt, knownEnds: [endsAt], endsAt: later });
        await waitFor(() => expect(shown().endsAt).toBe(later));
        await act(() => jest.advanceTimersByTimeAsync(1_000));
        await press({ startedAt, knownEnds: [endsAt, later], endsAt: null });
        await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
        expect(played).toEqual([]);
      });

      it("ignores a press on a rest that a newer one replaced", async () => {
        await open();
        await logSet2();
        const { startedAt, endsAt } = shown();
        await press({
          startedAt: startedAt - 60_000,
          knownEnds: [endsAt],
          endsAt: null,
        });
        await waitFor(() =>
          expect(mockRestNotification.acknowledge).toHaveBeenCalled(),
        );
        expect(shown().endsAt).toBe(endsAt);
        expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
      });

      it.each([
        ["+1 min", NOW + 130_000],
        ["Stop", null],
      ])(
        "catches up on %s pressed while the app was closed",
        async (_, endsAt) => {
          save({});
          await press(
            { startedAt: NOW - 20_000, knownEnds: [NOW + 70_000], endsAt },
            false,
          );
          jest.useFakeTimers({ now: NOW });
          await renderRouter("./src/app", { initialUrl: "/workout" });
          await waitFor(() =>
            expect(mockRestNotification.acknowledge).toHaveBeenCalledTimes(1),
          );
          expect(saved()?.timer.endsAt ?? null).toBe(endsAt);
          await screen.findByRole("button", { name: "Finish" });
          expect(
            screen.queryAllByRole("button", { name: "Skip rest" }),
          ).toHaveLength(endsAt === null ? 0 : 1);
        },
      );

      it("brings back a rest extended just before it was forgotten", async () => {
        // Over 31 minutes ago, with a minute more half a minute ago.
        const endsAt = NOW - 32.5 * MIN;
        save({}, { startedAt: endsAt - 90_000, endsAt });
        await press(
          {
            startedAt: endsAt - 90_000,
            knownEnds: [endsAt],
            endsAt: NOW + 30_000,
          },
          false,
        );
        jest.useFakeTimers({ now: NOW });
        await renderRouter("./src/app", { initialUrl: "/workout" });
        await waitFor(() =>
          expect(mockRestNotification.acknowledge).toHaveBeenCalledTimes(1),
        );
        expect(saved().timer.endsAt).toBe(NOW + 30_000);
        await screen.findByRole("button", { name: "Skip rest" });
        expect(shown().endsAt).toBe(NOW + 30_000);
      });

      it("opens the workout on a tap, and pops what was over it", async () => {
        const app = await open();
        const tap = () =>
          act(async () => {
            for (const open of linkListeners) open({ url: "lite://workout" });
          });
        await act(async () => expoRouter.push("/settings"));
        await tap();
        await waitFor(() => expect(app.getPathname()).toBe("/workout"));
        const stack = () =>
          JSON.stringify(app.getRouterState()).match(
            /"name":"(workout|settings[^"]*)"/g,
          );
        expect(stack()).toEqual(['"name":"workout"']);
        await tap();
        expect(stack()).toEqual(['"name":"workout"']);
        await act(async () => expoRouter.back());
        expect(app.getPathname()).toBe("/");
        await tap();
        await waitFor(() => expect(app.getPathname()).toBe("/workout"));
        await act(async () => expoRouter.back());
        expect(app.getPathname()).toBe("/");
      });
    });

    it("moves the alarm to the rest of the next logged set", async () => {
      await open();
      await logSet2();
      const first = shown();
      await tick(20_000);
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 3 done" }),
      );
      await waitFor(() =>
        expect(shown().startedAt).toBeGreaterThanOrEqual(
          first.startedAt + 20_000,
        ),
      );
    });

    it("ends the rest when the set that started it is unticked, also after a restart", async () => {
      await open();
      await logSet2();
      // A moved rest still belongs to its set.
      await fireEvent.press(
        screen.getByRole("button", { name: "15 seconds more" }),
      );
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await screen.findByRole("button", { name: "Skip rest" });
      mockRestNotification.hide.mockClear();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
      expect(mockRestNotification.hide).toHaveBeenCalled();
    });

    it("keeps the rest when an earlier set is unticked", async () => {
      await open();
      await logSet2();
      const before = shown();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 1 done" }),
      );
      await screen.findByLabelText(/ 1 of 4 sets done/);
      expect(
        screen.getByRole("checkbox", { name: "Set 1 done" }),
      ).not.toBeChecked();
      expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
      expect(shown()).toEqual(before);
    });

    it("keeps the next set's rest when the set before is unticked while it saves", async () => {
      await open();
      await logSet2();
      const first = shown();
      await tick(20_000);
      // In one act, so the second tap comes after the new rest started and before React drew it.
      const [next, before] = ["Set 3 done", "Set 2 done"].map((name) =>
        screen.getByRole("checkbox", { name }),
      );
      await act(async () => {
        next?.props.onClick({});
        for (
          let i = 0;
          i < 200 && saved()?.timer.startedAt === first.startedAt;
          i++
        )
          await Promise.resolve();
        expect(saved()?.timer.startedAt).not.toBe(first.startedAt);
        before?.props.onClick({});
      });
      await waitFor(() =>
        expect(
          screen.getByRole("checkbox", { name: "Set 2 done" }),
        ).not.toBeChecked(),
      );
      expect(
        screen.getByRole("checkbox", { name: "Set 3 done" }),
      ).toBeChecked();
      expect(shown().startedAt).toBeGreaterThanOrEqual(
        first.startedAt + 20_000,
      );
      expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
      expect(saved()).not.toBeNull();
    });

    it.each(["Finish", "Discard"])("cancels the alarm on %s", async (way) => {
      await open();
      await logSet2();
      mockRestNotification.hide.mockClear();
      if (way === "Finish") {
        await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
        await fireEvent.press(
          within(screen.getByTestId("finish-sheet")).getByRole("button", {
            name: "Finish",
          }),
        );
      } else {
        await fireEvent.press(
          screen.getByRole("button", { name: "Workout options" }),
        );
        await fireEvent.press(
          screen.getByRole("button", { name: "Discard workout" }),
        );
        await answerSheet("Discard");
      }
      await waitFor(() => expect(mockRestNotification.hide).toHaveBeenCalled());
      const shows = mockRestNotification.show.mock.calls.length;
      // The set is a first record, so its plate lands with the same buzz.
      await tick(1_000);
      haptics().mockClear();
      await tick(4 * MIN);
      expect(mockRestNotification.show).toHaveBeenCalledTimes(shows);
      expect(haptics()).not.toHaveBeenCalledWith("Long_Press");
    });

    it("cancels the alarm and forgets the rest when the sign-in ends", async () => {
      await open();
      await logSet2();
      mockRestNotification.hide.mockClear();
      net.server.pushFails = 401;
      await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
      expect(await screen.findByText(/sign-in expired/)).toBeTruthy();
      expect(mockRestNotification.hide).toHaveBeenCalled();
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
    });

    it("comes back with the right time after a restart, and keeps its alarm meanwhile", async () => {
      await open();
      await logSet2();
      const before = shown();
      await tick(20_000);
      mockRestNotification.hide.mockClear();
      mockRestNotification.show.mockClear();
      await cleanup();
      // Closing the app must not end the rest.
      expect(mockRestNotification.hide).not.toHaveBeenCalled();

      await tick(30_000);
      await renderRouter("./src/app", { initialUrl: "/" });
      expect(
        await screen.findByRole("button", { name: /^Resting 0:(40|39|38)$/ }),
      ).toBeTruthy();
      expect(shown()).toEqual(before);
      expect(mockRestNotification.hide).not.toHaveBeenCalledWith("");
      expect(haptics()).not.toHaveBeenCalledWith("Long_Press");
      // It alerts in front as usual.
      await tick(45_000);
      expect(haptics().mock.calls).toEqual([["Long_Press"]]);
    });

    it("comes back over without a haptic when the rest ended while the app was closed", async () => {
      save({}, { startedAt: NOW - 100_000, endsAt: NOW - 10_000 });
      await open();
      expect(await screen.findByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
      await tick(1_000);
      expect(haptics()).not.toHaveBeenCalled();
    });

    it.each([
      [
        "was over long ago",
        () =>
          save(
            {},
            { startedAt: NOW - 63 * MIN, endsAt: NOW - 60 * MIN, readyMs: 60 },
          ),
      ],
      [
        "belongs to a workout that isn't open",
        () => save({ workoutId: "0193c8a1-0000-7000-8000-0000000000b0" }),
      ],
      ["can't be read", () => mockKvStore.set("rest", "{oops")],
    ])("doesn't bring back a rest that %s", async (_, write) => {
      write();
      await open();
      await tick(4 * MIN);
      expect(
        screen.queryByRole("button", { name: /^(Skip rest|Done resting)$/ }),
      ).toBeNull();
      expect(mockRestNotification.show).not.toHaveBeenCalled();
      // Anything the old rest left on the lock screen goes, with its alarm.
      expect(mockRestNotification.hide).toHaveBeenCalled();
      expect(haptics()).not.toHaveBeenCalled();
    });

    it("leaves the alert to the alarm while the app is in the background", async () => {
      await open();
      await logSet2();
      haptics().mockClear();
      await tick(10_000);
      await appState("background");
      await tick(85_000);
      await appState("active");
      await tick(1_000);
      expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
      expect(haptics()).not.toHaveBeenCalled();
    });

    it("counts for half an hour after the end, and then it's gone everywhere", async () => {
      await open();
      await logSet2();
      await tick(90_000 + 29 * MIN);
      expect(screen.getByLabelText(/^Rest over \+(28:5|29:0)\d$/)).toBeTruthy();
      mockRestNotification.hide.mockClear();
      await tick(MIN + 2_000);
      expect(screen.queryByLabelText(/^Rest over/)).toBeNull();
      expect(
        screen.getByRole("button", { name: "Rest 1 minute" }),
      ).toBeTruthy();
      expect(mockRestNotification.hide).toHaveBeenCalled();
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
    });

    it("is gone when you come back after half an hour, though the phone slept and stopped the timers", async () => {
      await open();
      await logSet2();
      await tick(91_000);
      await appState("background");
      jest.setSystemTime(Date.now() + 31 * MIN);
      await appState("active");
      expect(screen.queryByLabelText(/^Rest over/)).toBeNull();
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
    });

    it("ends the alert of the rest before when you log a set", async () => {
      await open();
      await logSet2();
      expect(mockRestNotification.endAlerts).toHaveBeenCalled();
    });

    it("stays quiet when Android paused the app's timers past the end", async () => {
      await open();
      await logSet2();
      haptics().mockClear();
      await appState("background");
      // No timer runs while paused, so the first tick back sees the change.
      jest.setSystemTime(Date.now() + 100_000);
      await appState("active");
      await tick(1_000);
      expect(screen.getByLabelText(/^Rest over \+0:\d\d$/)).toBeTruthy();
      expect(haptics()).not.toHaveBeenCalled();
    });
  });

  describe("split sets", () => {
    const CURL = exerciseId("Dumbbell Bicep Curl");
    const CURL_1 = SET_DONE;
    const CURL_2 = SET_HEAVY;
    const CURL_3 = SET_EMPTY;
    /** A planned set of 20 × 8 a side. */
    const split = (id: Uuid, position: number) => ({
      ...set(id, position, 20, 8, null),
      side: "left" as const,
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: null,
    });
    /** Today: three planned split sets, no rows and no last time. */
    beforeEach(() => {
      const today = active();
      const entry = today.entries[0];
      if (!entry) throw new Error("no entry");
      entry.exerciseId = CURL;
      entry.sets = [CURL_1, CURL_2, CURL_3].map(split);
      today.entries = [entry];
      net.server.workouts = [today];
      mockRestNotification.show.mockClear();
    });
    const start = async () => {
      jest.useFakeTimers({ now: NOW });
      await renderRouter("./src/app", { initialUrl: "/" });
      await screen.findByLabelText(/ 0 of 3 sets done/);
    };
    const press = (name: string | RegExp) =>
      fireEvent.press(screen.getByRole("button", { name }));
    const pickType = async (name: string) => {
      await fireEvent.press(screen.getByRole("tab", { name }));
      await press("Close");
    };
    const logDeck = () =>
      fireEvent.press(
        screen.getByRole("checkbox", { name: /^(This set|\w+ side) done$/ }),
      );
    const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
    const lit = () =>
      screen
        .getAllByRole("radio")
        .filter((r) => r.props.accessibilityState?.checked)
        .map((r) => r.props.accessibilityLabel);
    const stored = (id: Uuid) =>
      row(
        `SELECT side, reps, completed_at IS NOT NULL AS done, other_reps AS otherReps,
           other_completed_at IS NOT NULL AS otherDone FROM sets WHERE id = ?`,
        id,
      );
    const rowOf = (name: string | RegExp) =>
      screen.queryByRole("button", { name });
    const alerting = () =>
      mockRestNotification.show.mock.calls
        .slice(-2)
        .map(([, , , , , side]) => side);

    it("opens the deck on the side you tap in the list", async () => {
      await start();
      await press("Show fewer controls");
      // A tap on the closed deck's letter only switches sides.
      await fireEvent.press(screen.getByRole("button", { name: "Left side" }));
      await wait(500);
      expect(rowOf("Show more controls")).toBeTruthy();
      // Logging a side leaves it closed too.
      await fireEvent(
        screen.getByRole("button", { name: /^Set 1, left, / }),
        "accessibilityAction",
        { nativeEvent: { actionName: "toggle" } },
      );
      await wait(2000);
      expect(stored(CURL_1)).toMatchObject({ done: 1 });
      expect(rowOf("Show more controls")).toBeTruthy();
      await press(/^Set 2, right, /);
      await wait(500);
      expect(rowOf("Show fewer controls")).toBeTruthy();
      expect(screen.getByLabelText("Set 2 of 3, right")).toBeTruthy();
      expect(lit()).toEqual(["Right side"]);
    });

    it("logs one side after the other, with a rest each", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      expect(stored(CURL_1)).toMatchObject({
        side: "left",
        done: 1,
        otherDone: 0,
      });
      // It says so on the side you left.
      expect(
        screen.getByRole("radio", { name: "Left side, logged" }),
      ).toBeTruthy();
      // Only the left rests, so nothing holds you up.
      expect(rowOf(/^Left, resting 1:/)).toBeTruthy();
      expect(rowOf("Skip rest")).toBeNull();
      await wait(2000);
      expect(screen.queryByTestId("lift-stage")).toBeTruthy();

      await wait(20_000);
      mockRestNotification.endAlerts.mockClear();
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      // Also when it's the other side's rest that alerts.
      expect(mockRestNotification.endAlerts).toHaveBeenCalled();
      expect(stored(CURL_1)).toMatchObject({ done: 1, otherDone: 1 });
      // The left is next, so its rest is the large one.
      expect(rowOf(/^Left, resting 1:0/)).toBeTruthy();
      expect(rowOf(/^Right, resting 1:/)).toBeTruthy();
      expect(rowOf("Skip rest")).toBeTruthy();
      expect(alerting().sort()).toEqual(["left", "right"]);
      for (const name of ["15 seconds less", "15 seconds more", "Skip rest"])
        expect(rowOf(name)).toHaveStyle({ minHeight: 48 });
      await press(/^Right, resting /);
      await press("Skip rest");
      await press(/^Left, resting /);
      await waitFor(() => expect(rowOf("Skip rest")).toBeTruthy());
    });

    it("undoes only the side you logged last, and its rest", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(10_000);
      const before = JSON.parse(mockKvStore.get("rest") ?? "null").rests;
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      await wait(600);
      await press("Undo set 1, right");
      await wait(600);
      expect(stored(CURL_1)).toMatchObject({ done: 1, otherDone: 0 });
      expect(lit()).toEqual(["Right side"]);
      expect(JSON.parse(mockKvStore.get("rest") ?? "null").rests).toEqual(
        before,
      );
      expect(rowOf(/^Undo/)).toBeNull();
    });

    it("stays on the side it took back for a double tap on Undo", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(600);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      await wait(600);
      await press("Undo set 1, right");
      await wait(250);
      await press(/^Left, resting /);
      await fireEvent.press(
        screen.getByRole("radio", { name: "Left side, logged" }),
      );
      await wait(200);
      expect(lit()).toEqual(["Right side"]);
      expect(rowOf("Skip rest")).toBeNull();
    });

    it("closes the rest's dial when the other side is next", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(20_000);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      await press(/^Left, resting 1:/);
      expect(screen.getByText("From now")).toBeTruthy();
      await press(/^Right, resting /);
      await waitFor(() => expect(screen.queryByText("From now")).toBeNull());
      expect(rowOf(/^Right, resting /)).toBeTruthy();
    });

    it("draws every part of a split set in the theme's colours", async () => {
      // Lighter last week, so the first side is a record.
      const before = lastWeek();
      const old = before.entries[0];
      if (!old) throw new Error("no entry");
      old.exerciseId = CURL;
      old.sets = old.sets.map((s) => ({ ...s, weightG: 10_000 }));
      net.server.workouts.push(before);
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      expect(rowOf(/^Left, resting /)).toBeTruthy();
      expect(screen.getAllByLabelText("New best").length).toBeGreaterThan(0);
      expect(await themeFaults()).toEqual([]);

      await wait(20_000);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      expect(rowOf(/^Right, resting /)).toBeTruthy();
      expect(await themeFaults()).toEqual([]);

      // The strip is solid once the big one is over, with the small one on it.
      await wait(75_000);
      expect(screen.getByLabelText(/^Left, rest over \+0:/)).toBeTruthy();
      expect(rowOf(/^Right, resting 0:/)).toBeTruthy();
      expect(await themeFaults()).toEqual([]);

      // The small one counts up from its own end.
      await wait(20_000);
      expect(rowOf(/^Right, rest over \+0:/)).toHaveTextContent(/^R \+0:\d\d$/);
      expect(await themeFaults()).toEqual([]);

      // Done ends only that side's rest.
      expect(rowOf("Skip rest")).toBeNull();
      await press("Done resting");
      expect(screen.queryByLabelText(/^Left, rest over/)).toBeNull();
      expect(rowOf(/^Right, /)).toBeTruthy();
    });

    it("starts with the side you pick, and keeps to it in the next set", async () => {
      await start();
      await fireEvent.press(screen.getByRole("radio", { name: "Right side" }));
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Left side"]));
      expect(stored(CURL_1)).toMatchObject({ side: "right", done: 1 });
      await wait(20_000);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, right");
    });

    it("swaps the two rests, and the deck goes along", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(20_000);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      await press(/^Right, resting /);
      await screen.findByLabelText("Set 2 of 3, right");
      expect(alerting().sort()).toEqual(["left", "right"]);
      // Skip ends the large one only.
      await press("Skip rest");
      expect(rowOf(/^Right, resting /)).toBeNull();
      expect(rowOf(/^Left, resting /)).toBeTruthy();
    });

    it("changes the numbers of one side only", async () => {
      await start();
      await fireEvent.press(screen.getByRole("radio", { name: "Right side" }));
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await stepReps("decrement");
      await waitFor(() =>
        expect(stored(CURL_1)).toMatchObject({ reps: 8, otherReps: 7 }),
      );
      expect(rowOf(/^Set 1, right, 20 × 7/)).toBeTruthy();
      expect(rowOf(/^Set 1, left, 20 × 8/)).toBeTruthy();
    });

    it("logs and unticks a side from its row with a screen reader", async () => {
      await start();
      const right = () =>
        screen.getByRole("button", { name: /^Set 1, right,/ });
      expect(right().props.accessibilityActions).toEqual([
        { name: "toggle", label: "Log the right side" },
      ]);
      const toggle = () =>
        fireEvent(right(), "accessibilityAction", {
          nativeEvent: { actionName: "toggle" },
        });
      await toggle();
      await waitFor(() =>
        expect(right().props.accessibilityActions).toEqual([
          { name: "toggle", label: "Untick the right side" },
        ]),
      );
      expect(stored(CURL_1)).toMatchObject({ side: "right", done: 1 });
      expect(rowOf(/^Right, resting /)).toBeTruthy();
      await toggle();
      await waitFor(() => expect(stored(CURL_1)).toMatchObject({ done: 0 }));
      expect(rowOf(/^Right, resting /)).toBeNull();
    });

    it("says before Finish which sets have one side done, and keeps that side", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await press("Finish");
      const sheet = within(screen.getByTestId("finish-sheet"));
      expect(
        sheet.getByText("2 planned sets weren't done and will be dropped."),
      ).toBeTruthy();
      expect(
        sheet.getByText(
          "1 set has one side done. The other side will be dropped.",
        ),
      ).toBeTruthy();
      await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
      await waitFor(() =>
        expect(stored(CURL_1)).toMatchObject({ side: "leftOnly", done: 1 }),
      );
    });

    it("comes back with both rests and the side up next after a restart", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(20_000);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/" });
      expect(
        await screen.findByRole("button", { name: /^Left, resting 1:/ }),
      ).toBeTruthy();
      expect(rowOf(/^Right, resting 1:/)).toBeTruthy();
      expect(rowOf("Skip rest")).toBeTruthy();
    });

    it("rests on when you add a drop with one side still to do", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      expect(rowOf(/^Left, resting /)).toBeTruthy();
      await press("Set 1, Normal");
      await press("Add drop");
      await fireEvent.press(
        await screen.findByRole("button", { name: /^Set 1, drop 1, / }),
      );
      // A drop has no sides, so the rest loses its letter.
      await waitFor(() => expect(rowOf(/^Resting /)).toBeTruthy());
      // The drop first. The set isn't done before its right side is.
      await fireEvent.press(
        await screen.findByRole("checkbox", { name: "This set done" }),
      );
      await waitFor(() =>
        expect(
          row(
            "SELECT count(*) AS n FROM sets WHERE type = 'drop' AND completed_at IS NOT NULL",
          ),
        ).toEqual({ n: 1 }),
      );
      expect(await screen.findByLabelText(/ 0 of 3 sets done/)).toBeTruthy();
    });

    it("rests on when you make the next set a drop with one side still to do", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await press("Set 2, Normal");
      await pickType("Drop set");
      await waitFor(() =>
        expect(row("SELECT type FROM sets WHERE id = ?", CURL_2)).toEqual({
          type: "drop",
        }),
      );
      expect(await screen.findByLabelText(/ 0 of 2 sets done/)).toBeTruthy();
      expect(rowOf(/^Left, resting /)).toBeTruthy();
    });

    it("brings the right side's own numbers back when you try Drop and pick another type", async () => {
      await start();
      await press("Set 2, Normal");
      // Changed after the screen drew the set, like a number still saving.
      row("UPDATE sets SET other_reps = 5 WHERE id = ? RETURNING id", CURL_2);
      await fireEvent.press(screen.getByRole("tab", { name: "Drop set" }));
      await waitFor(() => expect(stored(CURL_2)).toMatchObject({ side: null }));
      await fireEvent.press(screen.getByRole("tab", { name: "Failure" }));
      await waitFor(() =>
        expect(stored(CURL_2)).toMatchObject({ side: "left", otherReps: 5 }),
      );
    });

    it("saves a number still on the pad before a set's menu can join its sides", async () => {
      await start();
      await fireEvent.press(screen.getByRole("radio", { name: "Right side" }));
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await press(/Reps \d/);
      await press("5");
      await press("Set 1, Normal");
      await fireEvent.press(
        await screen.findByRole("tab", { name: "Failure" }),
      );
      await waitFor(() =>
        expect(stored(CURL_1)).toMatchObject({ side: "left", otherReps: 5 }),
      );
    });

    it("keeps a side's rest when you untick a drop of its set", async () => {
      await start();
      await press("Set 2, Normal");
      await pickType("Drop set");
      await screen.findByLabelText(/ 0 of 2 sets done/);
      const tick = async (name: RegExp, id: Uuid, done: 0 | 1) => {
        await fireEvent.press(await screen.findByRole("button", { name }));
        await wait(100);
        await logDeck();
        await waitFor(() => expect(stored(id)).toMatchObject({ done }));
      };
      const drop = /^Set 1, drop 1, /;
      await tick(drop, CURL_2, 1);
      await tick(/^Set 1, right,/, CURL_1, 1);
      expect(rowOf(/^Right, resting /)).toBeTruthy();
      await tick(drop, CURL_2, 0);
      expect(rowOf(/^Resting /)).toBeTruthy();
    });

    it("leaves a closed exercise's cell empty while a side is still to do", async () => {
      const today = active();
      const [entry, next] = today.entries;
      if (!entry || !next) throw new Error("no entries");
      entry.exerciseId = CURL;
      entry.sets = [CURL_1, CURL_2, CURL_3].map(split);
      net.server.workouts = [today];
      jest.useFakeTimers({ now: NOW });
      await renderRouter("./src/app", { initialUrl: "/" });
      await screen.findByLabelText(/ 0 of 4 sets done/);
      await press("Set 2, Normal");
      await pickType("Drop set");
      await fireEvent.press(
        await screen.findByRole("button", { name: /^Set 1, drop 1, / }),
      );
      await wait(100);
      await logDeck();
      await waitFor(() => expect(stored(CURL_2)).toMatchObject({ done: 1 }));
      await press(/^Set 1, left,/);
      await wait(100);
      await logDeck();
      await waitFor(() => expect(stored(CURL_1)).toMatchObject({ done: 1 }));
      await press(`${ROW_NAME}, 0 of 1 set logged`);
      const closed = await screen.findByRole("button", {
        name: "Dumbbell Bicep Curl, 0 of 2 sets logged",
      });
      const [first, second] = within(closed)
        .getAllByText("8")
        .map((t) => StyleSheet.flatten(t.props.style).color);
      expect(second).toBeDefined();
      expect(first).toBe(second);
    });

    describe("next to an exercise that isn't split", () => {
      /** Both sides of the first set rest, the left with 20 s less to go, and the deck turns to the row. */
      const toRow = async () => {
        const today = active();
        const [entry, next] = today.entries;
        if (!entry || !next) throw new Error("no entries");
        entry.exerciseId = CURL;
        entry.sets = [CURL_1, CURL_2, CURL_3].map(split);
        net.server.workouts = [today];
        jest.useFakeTimers({ now: NOW });
        await renderRouter("./src/app", { initialUrl: "/" });
        await screen.findByLabelText(/ 0 of 4 sets done/);
        await logDeck();
        await waitFor(() => expect(lit()).toEqual(["Right side"]));
        await wait(20_000);
        await logDeck();
        await screen.findByLabelText("Set 2 of 3, left");
        expect(rowOf(/^Right, resting 1:/)).toBeTruthy();
        mockRestNotification.show.mockClear();
        mockRestNotification.hide.mockClear();
        await press(`${ROW_NAME}, 0 of 1 set logged`);
        await waitFor(() => expect(rowOf(/^Resting 1:/)).toBeTruthy());
      };
      const back = () => press(/^Dumbbell Bicep Curl, /);
      const noSides = () => {
        expect(rowOf(/^(Left|Right), rest/)).toBeNull();
        expect(screen.queryByLabelText(/^(Left|Right), rest/)).toBeNull();
      };

      it("shows and alerts only the rest that ends last, and both again on the split one", async () => {
        await toRow();
        noSides();
        // One notification and alarm, without a side. Those of the sides are gone.
        expect(alerting()).toEqual([""]);
        for (const side of ["left", "right"])
          expect(mockRestNotification.hide).toHaveBeenCalledWith(side);
        await back();
        await waitFor(() => expect(rowOf(/^Left, resting /)).toBeTruthy());
        expect(rowOf(/^Right, resting /)).toBeTruthy();
        expect(alerting().sort()).toEqual(["left", "right"]);
        expect(mockRestNotification.hide).toHaveBeenLastCalledWith("");
      });

      it("says nothing when the hidden one ends, and counts up from the end of the other", async () => {
        await toRow();
        mockRestNotification.show.mockClear();
        // The left one ends after 70 s, the right one after 90.
        await wait(80_000);
        expect(rowOf(/^Resting 0:/)).toBeTruthy();
        expect(mockRestNotification.show).not.toHaveBeenCalled();
        await wait(20_000);
        expect(screen.getByLabelText(/^Rest over \+0:/)).toBeTruthy();
        expect(mockRestNotification.show).toHaveBeenCalledTimes(1);
        // The hidden one ended, so it doesn't come back.
        await back();
        await waitFor(() =>
          expect(screen.getByLabelText(/^Right, rest over \+0:/)).toBeTruthy(),
        );
        expect(rowOf(/^Left, /)).toBeNull();
      });

      it("ends both with Skip", async () => {
        await toRow();
        await press("Skip rest");
        await waitFor(() => expect(rowOf("Rest 1 minute")).toBeTruthy());
        await back();
        await wait(1_000);
        noSides();
      });

      it("shows one in Zen too, and undoing its set doesn't bring back a hidden one that ended", async () => {
        mockKvStore.set(
          "zen",
          JSON.stringify({ started: true, quietSeen: true }),
        );
        await toRow();
        await press("Zen mode");
        await screen.findByRole("button", { name: "Leave Zen" });
        noSides();
        // The left one ends after 70 s, the right one after 90.
        await wait(80_000);
        await press("Show the rest buttons");
        await press("Undo last set");
        await waitFor(() =>
          expect(stored(CURL_1)).toMatchObject({ done: 1, otherDone: 0 }),
        );
        await wait(1_000);
        expect(screen.queryByLabelText(/rest(ing| over)/i)).toBeNull();
        expect(mockKvStore.get("rest")).toBeUndefined();
      });

      it("takes 15 seconds off the one you see, also past the end of the hidden one", async () => {
        await toRow();
        const shown = () => {
          const { accessibilityLabel } =
            screen.getByLabelText(/^Resting /).props;
          const [, min, s] = /(\d+):(\d\d)$/.exec(accessibilityLabel) ?? [];
          return Number(min) * 60 + Number(s);
        };
        const before = shown();
        await press("15 seconds less");
        await press("15 seconds less");
        await waitFor(() => expect(shown()).toBeLessThanOrEqual(before - 30));
        expect(shown()).toBeGreaterThan(before - 35);
        noSides();
        await wait(62_000);
        expect(screen.getByLabelText(/^Rest over \+0:/)).toBeTruthy();
        expect(
          mockRestNotification.show.mock.calls.filter((c) => c[4]),
        ).toHaveLength(1);
      });
    });

    it("rests for the side you pick while the last one still saves", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(20_000);
      let land = () => {};
      mockCommitGate = new Promise<void>((resolve) => {
        land = resolve;
      });
      try {
        await logDeck();
        const other = screen.getByRole("button", { name: /^Set 2, right,/ });
        // The save ends before the pick is on screen.
        await act(async () => {
          other.props.onClick({ nativeEvent: {}, stopPropagation: () => {} });
          land();
        });
      } finally {
        mockCommitGate = null;
        land();
      }
      await screen.findByLabelText("Set 2 of 3, right");
      expect(alerting().sort()).toEqual(["left", "right"]);
    });

    it("says in the deck which side it's about", async () => {
      await start();
      expect(rowOf("Left side, Weight 20 kg")).toBeTruthy();
      expect(
        screen.getByRole("checkbox", { name: "Left side done" }),
      ).toBeTruthy();
    });

    it("keeps the other side's rest when you log before the rests are read", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(20_000);
      await cleanup();
      const storage = require("expo-sqlite/kv-store").default as {
        getItem: jest.Mock<(key: string) => Promise<string | null>>;
      };
      const read = storage.getItem.getMockImplementation();
      if (!read) throw new Error("no getItem");
      let land = () => {};
      const held = new Promise<void>((resolve) => {
        land = resolve;
      });
      storage.getItem.mockImplementation(async (key) => {
        const value = await read(key);
        if (key === "rest") await held;
        return value;
      });
      try {
        await renderRouter("./src/app", { initialUrl: "/workout" });
        await screen.findByRole("checkbox", { name: "Right side done" });
        await logDeck();
        await waitFor(() =>
          expect(stored(CURL_1)).toMatchObject({ done: 1, otherDone: 1 }),
        );
        await act(async () => land());
        expect(
          await screen.findByRole("button", { name: /^Right, resting / }),
        ).toBeTruthy();
        expect(rowOf("Skip rest")).toBeTruthy();
      } finally {
        storage.getItem.mockImplementation(read);
      }
    });

    it("moves only the side whose notification you pressed while the app was closed", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await wait(20_000);
      await logDeck();
      await screen.findByLabelText("Set 2 of 3, left");
      await cleanup();
      const rests = () =>
        JSON.parse(mockKvStore.get("rest") ?? "null")?.rests as {
          side: string;
          timer: { startedAt: number; endsAt: number };
        }[];
      const [left, right] = rests();
      if (!left || !right) throw new Error("no rests");
      expect([left.side, right.side]).toEqual(["left", "right"]);
      const { startedAt, endsAt } = right.timer;
      const json = JSON.stringify({
        startedAt,
        knownEnds: [endsAt],
        endsAt: endsAt + 60_000,
      });
      mockRestNotification.acknowledge.mockReset();
      mockRestNotification.pendingChange.mockImplementation((side) =>
        side === "right" ? json : "",
      );
      try {
        await renderRouter("./src/app", { initialUrl: "/" });
        await waitFor(() =>
          expect(mockRestNotification.acknowledge).toHaveBeenCalledWith(
            "right",
            json,
          ),
        );
        expect(rests().map((r) => r.timer.endsAt)).toEqual([
          left.timer.endsAt,
          endsAt + 60_000,
        ]);
      } finally {
        mockRestNotification.pendingChange.mockReset().mockReturnValue("");
      }
    });

    it("only logs: a set's menu doesn't change its sides", async () => {
      await start();
      await press("Set 3, Normal");
      await screen.findByRole("tab", { name: "Drop set" });
      expect(
        rowOf(/^(Split|Join) left and right$|^Left and right$|only$/),
      ).toBeNull();
    });

    it("follows the exercise when you change it halfway, and keeps the sets you did", async () => {
      await start();
      await logDeck();
      await waitFor(() => expect(lit()).toEqual(["Right side"]));
      await press("Dumbbell Bicep Curl options");
      await fireEvent.press(
        screen.getByRole("link", { name: "Dumbbell Bicep Curl" }),
      );
      await fireEvent.press(
        await screen.findByRole("button", { name: "Edit" }),
      );
      const each = await screen.findByRole("radio", {
        name: /^The same on each side/,
      });
      expect(
        screen.getByRole("radio", { name: /^Left, then right/ }).props
          .accessibilityState,
      ).toMatchObject({ checked: true });
      await fireEvent.press(each);
      await press("Save changes");
      await waitFor(() => expect(stored(CURL_2)).toMatchObject({ side: null }));
      expect(stored(CURL_3)).toMatchObject({ side: null, reps: 8, done: 0 });
      expect(stored(CURL_1)).toMatchObject({
        side: "left",
        done: 1,
        otherDone: 0,
      });
    });

    it("says when the sets you did keep the old count", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      net.server.workouts = [active()];
      await open();
      await press(`${BENCH_NAME} options`);
      await fireEvent.press(screen.getByRole("link", { name: BENCH_NAME }));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Edit" }),
      );
      await fireEvent.press(
        await screen.findByRole("radio", { name: /^The same on each side/ }),
      );
      await press("Save changes");
      await waitFor(() =>
        expect(alert).toHaveBeenCalledWith(
          "This workout keeps its count",
          expect.stringContaining(BENCH_NAME),
        ),
      );
      expect(
        row("SELECT sides FROM exercise_entries WHERE id = ?", BENCH_ENTRY),
      ).toEqual({ sides: null });
      alert.mockRestore();
    });
  });

  describe("timed sets", () => {
    const PLANK = exerciseId("Plank");
    const PLANK_1 = SET_DONE;
    const PLANK_2 = SET_HEAVY;
    const PLANK_3 = SET_EMPTY;
    const timed = (
      id: Uuid,
      position: number,
      durationS: number | null,
      doneMinAgo: number | null,
    ) => ({ ...set(id, position, null, null, doneMinAgo), durationS });
    let vibrate: jest.SpiedFunction<typeof Vibration.vibrate>;

    /** Today: a plank with 1:05 logged and two planned sets, then rows. Last week: 0:50, 1:00, none. */
    beforeEach(() => {
      const last = lastWeek();
      const today = active();
      const start = 7 * 24 * 60;
      for (const [w, sets] of [
        [
          last,
          [
            timed("0193c8a1-0000-7000-8000-0000000000b2", 0, 50, start - 10),
            timed("0193c8a1-0000-7000-8000-0000000000b3", 1, 60, start - 15),
          ],
        ],
        [
          today,
          [
            timed(PLANK_1, 0, 65, 10),
            timed(PLANK_2, 1, null, null),
            timed(PLANK_3, 2, null, null),
          ],
        ],
      ] as const) {
        const entry = w.entries[0];
        if (!entry) throw new Error("no entry");
        entry.exerciseId = PLANK;
        entry.sets = [...sets];
      }
      net.server.workouts = [last, today];
      vibrate = jest.spyOn(Vibration, "vibrate").mockImplementation(() => {});
      vibrate.mockClear();
    });

    const press = (name: string | RegExp) =>
      fireEvent.press(screen.getByRole("button", { name }));
    const check = (name = "This set done") =>
      fireEvent.press(screen.getByRole("checkbox", { name }));
    const stored = (id: Uuid = PLANK_2) =>
      row(
        "SELECT duration_s AS s, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
        id,
      );
    /** Start, the five seconds, then `seconds` of plank. */
    const run = async (seconds: number) => {
      await press("Start");
      await tick(5_000 + seconds * 1000);
    };

    it("shows the hint, last time and no weight, and logs the hint in one tap", async () => {
      await open();
      expect(
        screen.getByRole("button", { name: "Time 1 minute" }),
      ).toBeTruthy();
      expect(screen.getByLabelText("Last time 1 minute")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Weight/ })).toBeNull();
      expect(
        screen.getByRole("button", { name: /^Set 1, 1 minute 5 seconds/ }),
      ).toBeTruthy();
      await check();
      await waitFor(() => expect(stored()).toEqual({ s: 60, done: 1 }));
      expect(row("SELECT reps FROM sets WHERE id = ?", PLANK_2)).toEqual({
        reps: null,
      });
      // The rest starts and the deck moves on, as for any set.
      expect(
        await screen.findByRole("button", { name: "Skip rest" }),
      ).toBeTruthy();
      expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
    });

    it("offers no drop, because a time has no weight to drop", async () => {
      await open();
      await fireEvent(
        screen.getByRole("button", { name: "Add set" }),
        "longPress",
      );
      expect(screen.getByRole("button", { name: "Failure" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Drop/ })).toBeNull();
      await press("Failure");
      await press("Set 2, Normal");
      expect(screen.getByRole("tab", { name: "Warm-up" })).toBeTruthy();
      expect(screen.queryByRole("tab", { name: /drop/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /^add drop/i })).toBeNull();
    });

    it("offers Start, not Start again, on a time that came from a routine", async () => {
      const planned = net.server.workouts[1]?.entries[0]?.sets[1];
      if (!planned) throw new Error("no set");
      planned.durationS = 75;
      await open();
      expect(
        screen.getByRole("button", { name: "Time 1 minute 15 seconds" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    });

    it("asks for a time when there's none to log", async () => {
      const today = net.server.workouts[1]?.entries[0];
      if (!today) throw new Error("no entry");
      today.exerciseId = exerciseId("Side Bridge");
      today.sets = [timed(PLANK_2, 0, null, null)];
      const rows = net.server.workouts[1]?.entries[1];
      if (!rows) throw new Error("no entry");
      rows.sets = [
        set(SET_ROW, 0, 60, 8, 4),
        set("0193c8a1-0000-7000-8000-0000000000f5", 1, null, null, null),
        set("0193c8a1-0000-7000-8000-0000000000f6", 2, null, null, null),
      ];
      await open();
      // The last logged set is in the rows, so that's what's open.
      await press("Side Bridge, 0 of 1 set logged");
      expect(
        await screen.findByRole("button", { name: "Time 0 seconds" }),
      ).toBeTruthy();
      await check();
      await waitFor(() =>
        expect(alertSpy).toHaveBeenLastCalledWith(
          "Add a time first",
          expect.anything(),
        ),
      );
      expect(stored()).toEqual({ s: null, done: 0 });
    });

    it("opens the deck on a tap on the set being timed, which runs on", async () => {
      await open();
      await run(10);
      await press("Show fewer controls");
      await press(/^Set 2, \d/);
      await tick(5_000);
      expect(
        screen.getByRole("button", { name: "Show fewer controls" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("timer", { name: "Time 15 seconds" }),
      ).toBeTruthy();
      expect(stored()).toEqual({ s: null, done: 0 });
    });

    it("counts down, vibrates once, then counts up in the deck and the row until Stop", async () => {
      await open();
      await press("Start");
      expect(screen.getByRole("timer", { name: "Starts in 5" })).toBeTruthy();
      expect(screen.getByText("Get ready")).toBeTruthy();
      await tick(4_000);
      expect(screen.getByRole("timer", { name: "Starts in 1" })).toBeTruthy();
      expect(vibrate).not.toHaveBeenCalled();
      // Nothing to log yet, from either check.
      await check();
      await check("Set 2 done");
      expect(stored()).toEqual({ s: null, done: 0 });
      await tick(1_000);
      expect(vibrate).toHaveBeenCalledTimes(1);
      await tick(72_000);
      expect(
        screen.getByRole("timer", { name: "Time 1 minute 12 seconds" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Set 2, 1 minute 12 seconds" }),
      ).toBeTruthy();
      await press("Stop");
      await waitFor(() => expect(stored()).toEqual({ s: 72, done: 0 }));
      expect(
        await screen.findByLabelText("Last time 1 minute, 12 s longer"),
      ).toBeTruthy();
      expect(vibrate).toHaveBeenCalledTimes(1);
      // Start again replaces it, and only once there is a new time.
      await press("Start again");
      await press("Cancel the stopwatch");
      expect(stored()).toEqual({ s: 72, done: 0 });
      await press("Start again");
      await tick(35_000);
      await press("Stop");
      await waitFor(() => expect(stored()).toEqual({ s: 30, done: 0 }));
      expect(
        screen.getByLabelText("Last time 1 minute, 30 s shorter"),
      ).toBeTruthy();
    });

    it("ticks each second of the countdown, and stops on Cancel or in the background", async () => {
      await open();
      const played = recordHaptics();
      await press("Start");
      // The tap is the first second's.
      expect(played).toEqual(["tap"]);
      await tick(4_500);
      expect(played.splice(0)).toEqual(["tap", "tick", "tick", "tick", "tick"]);
      await tick(5_000);
      expect(played.splice(0)).toEqual(["start"]);
      await press("Stop");
      await screen.findByRole("button", { name: "Start again" });
      played.length = 0;

      await press("Start again");
      await tick(2_500);
      await press("Cancel the stopwatch");
      await tick(10_000);
      expect(played.splice(0)).toEqual(["tap", "tick", "tick", "tap"]);

      await press("Start again");
      await tick(1_500);
      await appState("background");
      await tick(5_000);
      expect(played).toEqual(["tap", "tick"]);
    });

    it("sets an alarm for the end of the countdown, for when the phone locks", async () => {
      const { setStartAlarm, cancelStartAlarm } = mockRestNotification;
      setStartAlarm.mockClear();
      cancelStartAlarm.mockClear();
      await open();
      const startsAt = Date.now() + 5_000;
      await press("Start");
      expect(setStartAlarm.mock.calls).toEqual([[startsAt]]);
      expect(cancelStartAlarm).not.toHaveBeenCalled();
      // Android runs no timer while paused. Unlocked right after the alarm vibrated, the late one stays quiet.
      await appState("background");
      jest.setSystemTime(startsAt + 300);
      await appState("active");
      await tick(5_000);
      expect(vibrate).not.toHaveBeenCalled();
      expect(setStartAlarm).toHaveBeenCalledTimes(1);
    });

    describe("with a planned time", () => {
      beforeEach(() => {
        const planned = net.server.workouts[1]?.entries[0]?.sets[1];
        if (!planned) throw new Error("no set");
        planned.durationS = 75;
        mockRestNotification.setStartAlarm.mockClear();
      });

      it("shows it, vibrates once when the time gets there, and counts on", async () => {
        const { setStartAlarm } = mockRestNotification;
        await open();
        const startsAt = Date.now() + 5_000;
        await run(74);
        expect(screen.getByText("of 1:15")).toBeTruthy();
        expect(screen.getByLabelText("Last time 1 minute")).toBeTruthy();
        expect(vibrate).toHaveBeenCalledTimes(1);
        // For a phone that locks after the countdown.
        expect(setStartAlarm.mock.calls).toEqual([
          [startsAt],
          [startsAt + 75_000],
        ]);
        await tick(1_000);
        expect(vibrate).toHaveBeenCalledTimes(2);
        await tick(30_000);
        expect(vibrate).toHaveBeenCalledTimes(2);
        expect(
          screen.getByRole("timer", { name: "Time 1 minute 45 seconds" }),
        ).toBeTruthy();
        // The time from the stopwatch isn't a plan.
        await press("Stop");
        await waitFor(() => expect(stored()).toEqual({ s: 105, done: 0 }));
        await press("Start again");
        await tick(120_000);
        expect(screen.queryByText(/^of /)).toBeNull();
        expect(vibrate).toHaveBeenCalledTimes(3);
        await press("Stop");
        await waitFor(() => expect(stored()).toEqual({ s: 115, done: 0 }));
        // A typed one is.
        await press("Time 1 minute 55 seconds");
        for (const key of ["2", "0", "Done"]) await press(key);
        await waitFor(() => expect(stored()).toEqual({ s: 20, done: 0 }));
        await run(20);
        expect(screen.getByText("of 0:20")).toBeTruthy();
        expect(vibrate).toHaveBeenCalledTimes(5);
      });

      it("leaves it to the alarm in the background, and stays quiet on the way back", async () => {
        await open();
        await run(10);
        await appState("background");
        jest.setSystemTime(Date.now() + 65_300);
        await appState("active");
        await tick(70_000);
        expect(vibrate).toHaveBeenCalledTimes(1);
      });

      it("doesn't vibrate at it with Vibration off", async () => {
        mockKvStore.set("restSettings", JSON.stringify({ vibration: false }));
        await open();
        await run(80);
        expect(vibrate).toHaveBeenCalledTimes(1);
        expect(mockRestNotification.setStartAlarm).toHaveBeenCalledTimes(1);
      });
    });

    describe("Still going?", () => {
      const asks = () =>
        screen.queryByRole("header", { name: "Still going?" }) !== null;
      /** Lets the stopwatch, started by `run(0)`, get to `seconds` without the ticks in between. */
      const jumpTo = async (startedAt: number, seconds: number) => {
        jest.setSystemTime(startedAt + seconds * 1000 - 500);
        await tick(500);
      };
      const start = async () => {
        await run(0);
        vibrate.mockClear();
        return Date.now();
      };

      it("waits, without a sound, while another question is open", async () => {
        await open();
        const t0 = await start();
        await act(async () => {
          void confirmAction({ title: "Delete this set?", confirm: "Delete" });
        });
        await jumpTo(t0, 600);
        expect(vibrate).not.toHaveBeenCalled();
        await answerSheet("Cancel");
        expect(asks()).toBe(true);
      });

      it("asks at 10:00 with one vibration, and again at twice the time you kept going", async () => {
        const announce = jest.spyOn(
          AccessibilityInfo,
          "announceForAccessibility",
        );
        await open();
        const t0 = await start();
        await jumpTo(t0, 599);
        expect(asks()).toBe(false);
        await jumpTo(t0, 600);
        expect(asks()).toBe(true);
        // It needs an answer.
        expect(sheetDrags()).toBe(false);
        await dragSheet(200);
        expect(asks()).toBe(true);
        expect(
          screen.getByLabelText("Your Plank timer is at 10 minutes."),
        ).toBeTruthy();
        expect(announce).toHaveBeenLastCalledWith(
          "Still going? Your Plank timer is at 10 minutes.",
        );
        expect(vibrate).toHaveBeenCalledTimes(1);
        await tick(10_000);
        await press("Keep going");
        expect(asks()).toBe(false);
        expect(stored()).toEqual({ s: null, done: 0 });
        await jumpTo(t0, 1219);
        expect(asks()).toBe(false);
        await jumpTo(t0, 1220);
        expect(asks()).toBe(true);
        expect(vibrate).toHaveBeenCalledTimes(2);
        // The time runs on until you tap.
        await jumpTo(t0, 7200);
        await press("Stop at 2 hours");
        await waitFor(() => expect(stored()).toEqual({ s: 7200, done: 0 }));
        expect(asks()).toBe(false);
        expect(
          screen.getByRole("button", { name: "Start again" }),
        ).toBeTruthy();
      });

      it.each([
        ["a tap outside", "press"],
        ["Android's back", "requestClose"],
      ])("keeps going on %s", async (_, event) => {
        await open();
        const t0 = await start();
        await jumpTo(t0, 700);
        await fireEvent(
          screen.getByTestId("still-going-sheet-scrim", {
            includeHiddenElements: true,
          }),
          event,
        );
        expect(asks()).toBe(false);
        await jumpTo(t0, 1399);
        expect(asks()).toBe(false);
        await jumpTo(t0, 1400);
        expect(asks()).toBe(true);
        expect(stored()).toEqual({ s: null, done: 0 });
      });

      it("fills in last time's time instead, unlogged", async () => {
        await open();
        await jumpTo(await start(), 600);
        await press("Use last time, 1 minute");
        await waitFor(() => expect(stored()).toEqual({ s: 60, done: 0 }));
        expect(asks()).toBe(false);
        expect(mockKvStore.has("stopwatch")).toBe(false);
        // Last time isn't a plan.
        await press("Start again");
        await tick(6_000);
        expect(screen.queryByText(/^of /)).toBeNull();
      });

      it("offers the planned time over last time's, and keeps it as the plan", async () => {
        const planned = net.server.workouts[1]?.entries[0]?.sets[1];
        if (!planned) throw new Error("no set");
        planned.durationS = 75;
        await open();
        await jumpTo(await start(), 600);
        expect(screen.queryByRole("button", { name: /^Use last/ })).toBeNull();
        await press("Use planned time, 1 minute 15 seconds");
        await waitFor(() => expect(asks()).toBe(false));
        expect(stored()).toEqual({ s: 75, done: 0 });
        await press("Start");
        await tick(6_000);
        expect(screen.getByText("of 1:15")).toBeTruthy();
      });

      it("goes by today's sets when last time has no match, and doesn't offer them", async () => {
        const above = net.server.workouts[1]?.entries[0]?.sets[1];
        if (!above) throw new Error("no set");
        above.durationS = 1800;
        await open();
        await press(/^Set 3, \d/);
        const t0 = await start();
        await jumpTo(t0, 3599);
        expect(asks()).toBe(false);
        await jumpTo(t0, 3600);
        expect(asks()).toBe(true);
        expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
      });

      it("asks without a vibration when you come back to the workout", async () => {
        const router = await open();
        const t0 = await start();
        await press("Leave workout");
        await waitFor(() => expect(router.getPathname()).toBe("/"));
        await jumpTo(t0, 7200);
        expect(asks()).toBe(false);
        await fireEvent.press(await screen.findByTestId("workout-bar"));
        await waitFor(() => expect(asks()).toBe(true));
        // Closing the app doesn't answer it.
        await cleanup();
        await renderRouter("./src/app", { initialUrl: "/workout" });
        await waitFor(() => expect(asks()).toBe(true));
        await press("Keep going");
        // In the background it waits too.
        await appState("background");
        await jumpTo(t0, 30_000);
        expect(asks()).toBe(false);
        await appState("active");
        await tick(250);
        expect(asks()).toBe(true);
        expect(vibrate).not.toHaveBeenCalled();
        expect(stored()).toEqual({ s: null, done: 0 });
      });

      it("waits for another sheet to close, and stays quiet with Vibration off", async () => {
        mockKvStore.set("restSettings", JSON.stringify({ vibration: false }));
        await open();
        const t0 = await start();
        await press("Workout options");
        await jumpTo(t0, 600);
        expect(asks()).toBe(false);
        await press("Close");
        await waitFor(() => expect(asks()).toBe(true));
        await press("Keep going");
        await jumpTo(t0, 1300);
        expect(asks()).toBe(true);
        expect(vibrate).not.toHaveBeenCalled();
      });

      it("asks in Zen too", async () => {
        mockKvStore.set(
          "zen",
          JSON.stringify({ started: true, quietSeen: true }),
        );
        await open();
        await press("Zen mode");
        const t0 = await start();
        await jumpTo(t0, 600);
        expect(asks()).toBe(true);
        expect(vibrate).toHaveBeenCalledTimes(1);
        await press("Keep going");
        expect(asks()).toBe(false);
        await jumpTo(t0, 1200);
        await press("Stop at 20 minutes");
        await waitFor(() => expect(stored()).toEqual({ s: 1200, done: 0 }));
        expect(asks()).toBe(false);
        expect(screen.getByRole("button", { name: "Leave Zen" })).toBeTruthy();
      });

      it("waits for the Zen sheet that opens over Zen", async () => {
        // As 1.3 saved it, so the sheet shows once more over a workout that opens in Zen.
        mockKvStore.set("zen", JSON.stringify({ started: true, every: true }));
        const startedAt = NOW - 700_000;
        mockKvStore.set(
          "stopwatch",
          JSON.stringify({
            workoutId: active().id,
            setId: PLANK_2,
            startedAt,
            targetS: null,
            askAtS: 600,
          }),
        );
        jest.useFakeTimers({ now: NOW });
        await renderRouter("./src/app", { initialUrl: "/workout" });
        await screen.findByRole("button", { name: "Start Zen" });
        await tick(1_000);
        expect(asks()).toBe(false);
        await press("Close");
        await tick(250);
        expect(asks()).toBe(true);
        expect(screen.getByRole("button", { name: "Leave Zen" })).toBeTruthy();
        expect(stored()).toEqual({ s: null, done: 0 });
      });

      it("doesn't wait on the normal screen for a Zen sheet that isn't open", async () => {
        mockKvStore.set("zen", JSON.stringify({ started: true }));
        await open();
        await jumpTo(await start(), 600);
        expect(asks()).toBe(true);
      });

      it("stays open when the time can't be saved", async () => {
        await open();
        await jumpTo(await start(), 600);
        db().exec(
          "CREATE TRIGGER full BEFORE UPDATE OF duration_s ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
        );
        await press("Stop at 10 minutes");
        await waitFor(() =>
          expect(alertSpy).toHaveBeenCalledWith(
            "Couldn't save",
            expect.anything(),
          ),
        );
        expect(asks()).toBe(true);
        db().exec("DROP TRIGGER full");
      });
    });

    it("cancels the countdown without a time or a vibration", async () => {
      await open();
      await press("Start");
      await tick(3_000);
      mockRestNotification.cancelStartAlarm.mockClear();
      await press("Cancel the stopwatch");
      expect(mockRestNotification.cancelStartAlarm).toHaveBeenCalledTimes(1);
      await tick(10_000);
      expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
      expect(stored()).toEqual({ s: null, done: 0 });
      expect(vibrate).not.toHaveBeenCalled();
      expect(mockKvStore.has("stopwatch")).toBe(false);
    });

    it.each(["This set done", "Set 2 done"])(
      "stops and logs in one tap on %s, then moves on and rests",
      async (name) => {
        await open();
        await run(42);
        await check(name);
        await waitFor(() => expect(stored()).toEqual({ s: 42, done: 1 }));
        expect(
          await screen.findByRole("button", { name: "Skip rest" }),
        ).toBeTruthy();
        expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
        // The next hint is the set above.
        expect(
          screen.getByRole("button", { name: "Time 42 seconds" }),
        ).toBeTruthy();
        expect(mockKvStore.has("stopwatch")).toBe(false);
      },
    );

    it("ends a running rest on Start", async () => {
      await open();
      await check();
      await screen.findByRole("button", { name: "Skip rest" });
      await press("Start");
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
      expect(mockKvStore.has("rest")).toBe(false);
    });

    it("keeps running when the time can't be saved", async () => {
      await open();
      await run(20);
      db().exec(
        "CREATE TRIGGER full BEFORE UPDATE OF duration_s ON sets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      await press("Stop");
      await waitFor(() =>
        expect(alertSpy).toHaveBeenCalledWith(
          "Couldn't save",
          expect.anything(),
        ),
      );
      db().exec("DROP TRIGGER full");
      await tick(10_000);
      await press("Stop");
      await waitFor(() => expect(stored()).toEqual({ s: 30, done: 0 }));
    });

    it.each([
      ["another set", /^Set 3, \d/, "Set 3 of 3"],
      ["another exercise", new RegExp(`^${ROW_NAME}, 0 of 1`), "Set 1 of 1"],
      ["Add set", "Add set", "Set 4 of 4"],
    ])("stops and keeps the time on a move to %s", async (_, name, deck) => {
      await open();
      await run(42);
      await press(name);
      await waitFor(() => expect(stored()).toEqual({ s: 42, done: 0 }));
      expect(await screen.findByLabelText(deck)).toBeTruthy();
      expect(mockKvStore.has("stopwatch")).toBe(false);
    });

    it("stops and keeps the time on Finish, which drops the unlogged set as usual", async () => {
      await open();
      await run(42);
      await press("Finish");
      expect(await screen.findByTestId("finish-sheet")).toBeTruthy();
      expect(stored()).toEqual({ s: 42, done: 0 });
      expect(
        screen.getByText("3 planned sets weren't done and will be dropped."),
      ).toBeTruthy();
    });

    it("runs on off the workout screen, in the bar and through a restart", async () => {
      const router = await open();
      await run(10);
      await press("Leave workout");
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      expect(
        (await screen.findByTestId("workout-bar")).props.accessibilityLabel,
      ).toMatch(/, stopwatch at 10 seconds$/);
      await cleanup();
      await tick(50_000);
      await renderRouter("./src/app", { initialUrl: "/workout" });
      expect(
        await screen.findByRole("timer", {
          name: /^Time 1 minute( [12] seconds?)?$/,
        }),
      ).toBeTruthy();
      // The set being timed is in the deck.
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
      await press("Stop");
      await waitFor(() =>
        expect(stored()).toEqual({ s: expect.anything(), done: 0 }),
      );
      expect((stored() as { s: number }).s).toBeGreaterThanOrEqual(60);
    });

    it("forgets the stopwatch on Discard", async () => {
      await open();
      await run(10);
      await press("Workout options");
      await press("Discard workout");
      await answerSheet("Discard");
      await screen.findByRole("button", { name: "Choose a workout" });
      expect(mockKvStore.has("stopwatch")).toBe(false);
    });

    it("forgets the stopwatch when the sign-in ends", async () => {
      await open();
      await run(10);
      net.server.pushFails = 401;
      await fireEvent.changeText(
        screen.getByLabelText("Workout title"),
        "Core",
      );
      await fireEvent(screen.getByLabelText("Workout title"), "blur");
      expect(await screen.findByText(/sign-in expired/)).toBeTruthy();
      await waitFor(() => expect(mockKvStore.has("stopwatch")).toBe(false));
    });

    it("ends the stopwatch when its set is deleted", async () => {
      await open();
      await run(10);
      await press("Set 2, Normal");
      await press("Delete set");
      await waitFor(() => expect(mockKvStore.has("stopwatch")).toBe(false));
      expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    });

    it.each(["logs", "deletes"])(
      "ends the stopwatch off the workout screen when another phone %s its set",
      async (does) => {
        const router = await open();
        await run(10);
        await press("Leave workout");
        await waitFor(() => expect(router.getPathname()).toBe("/"));
        const today = net.server.workouts[1];
        const plank = today?.entries[0];
        if (!today || !plank) throw new Error("no entry");
        const sets =
          does === "logs"
            ? plank.sets.map((s) =>
                s.id === PLANK_2
                  ? { ...s, durationS: 30, completedAt: ago(0) }
                  : s,
              )
            : plank.sets.filter((s) => s.id !== PLANK_2);
        net.server.next = [
          {
            ...today,
            updatedAt: new Date(NOW + 60_000).toISOString(),
            entries: [{ ...plank, sets }, ...today.entries.slice(1)],
          },
        ];
        await net.changed();
        await waitFor(() =>
          expect(
            screen.getByTestId("workout-bar").props.accessibilityLabel,
          ).not.toMatch(/stopwatch/),
        );
        expect(mockKvStore.has("stopwatch")).toBe(false);
      },
    );

    it("types a time from the right, in place of the button", async () => {
      await open();
      await press("Time 1 minute");
      expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
      for (const key of ["1", "1", "0"]) await press(key);
      expect(screen.getByText("1:10")).toBeTruthy();
      await press("Done");
      await waitFor(() => expect(stored()).toEqual({ s: 70, done: 0 }));
      expect(
        screen.getByLabelText("Last time 1 minute, 10 s longer"),
      ).toBeTruthy();
    });

    it("saves the typed time on Back and on the check, and refuses 0:00", async () => {
      await open();
      await press("Time 1 minute");
      await press("0");
      expect(
        screen.getByRole("checkbox", { name: "This set done" }).props
          .accessibilityState,
      ).toMatchObject({ disabled: true });
      await press("Finish");
      expect(alertSpy).toHaveBeenLastCalledWith(
        "Can't save that time",
        expect.anything(),
      );
      await press("Delete");
      for (const key of ["4", "5"]) await press(key);
      await act(async () => void DeviceEventEmitter.emit("hardwareBackPress"));
      await waitFor(() => expect(stored()).toEqual({ s: 45, done: 0 }));
      await press("Time 45 seconds");
      for (const key of ["9", "0"]) await press(key);
      await check();
      await waitFor(() => expect(stored()).toEqual({ s: 90, done: 1 }));
    });
  });

  it("counts up from the end of a rest in the bar on other screens", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: "Skip rest" });
    await act(async () => expoRouter.push("/settings/rest"));
    const bar = () =>
      screen.getByTestId("workout-bar").props.accessibilityLabel;
    await tick(100_000);
    expect(bar()).toMatch(/, rest over \+0:(09|1[012])$/);
    expect(screen.getByText(/^\+0:(09|1[012])$/)).toBeTruthy();
    await tick(90_000);
    expect(bar()).toMatch(/, rest over \+1:(39|4[012])$/);
  });

  it("switches a running rest from Settings at once, and remembers it after a restart", async () => {
    const router = await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await screen.findByRole("button", { name: "Skip rest" });
    await tick(20_000);
    await act(async () => expoRouter.push("/settings/rest"));
    const bar = () =>
      screen.getByTestId("workout-bar").props.accessibilityLabel;
    const down = await screen.findByRole("tab", { name: "Counts down" });
    expect(down.props.accessibilityState.selected).toBe(true);
    expect(bar()).toMatch(/, resting 1:(10|09)$/);

    mockRestNotification.show.mockClear();
    const played = recordHaptics();
    await fireEvent.press(screen.getByRole("tab", { name: "Counts up" }));
    expect(bar()).toMatch(/, resting for 0:2[01]$/);
    // One repost with the new direction, and only the chip's own tick for it.
    expect(mockRestNotification.show.mock.calls.map((c) => c[2])).toEqual([
      true,
    ]);
    expect(played).toEqual(["tick"]);

    await tick(75_000);
    // Over, it's the time since the end here too.
    expect(bar()).toMatch(/, rest over \+0:0[567]$/);
    expect(router.getPathname()).toBe("/settings/rest");

    // A fresh launch reads it back.
    await cleanup();
    await renderRouter("./src/app", { initialUrl: "/settings/rest" });
    const up = await screen.findByRole("tab", { name: "Counts up" });
    await waitFor(() =>
      expect(up.props.accessibilityState.selected).toBe(true),
    );
  });

  it("says so when the rest direction can't be saved, and still uses it", async () => {
    await open();
    await act(async () => expoRouter.push("/settings/rest"));
    const storage = require("expo-sqlite/kv-store").default as {
      setItem: jest.Mock<() => Promise<void>>;
    };
    storage.setItem.mockRejectedValueOnce(new Error("disk full"));
    const up = await screen.findByRole("tab", { name: "Counts up" });
    await fireEvent.press(up);
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Couldn't save the rest timer setting",
        "It may switch back when you restart lite.",
      ),
    );
    expect(
      screen.getByRole("tab", { name: "Counts up" }).props.accessibilityState
        .selected,
    ).toBe(true);
  });

  it("adds a set that copies the set above and moves the deck to it", async () => {
    await open();
    // Set 3 is empty, so it shows set 2's 90 × 5 as its hint.
    expect(
      screen.getByRole("button", { name: "Set 3, 90 × 5, preset" }),
    ).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
    expect(
      await screen.findByRole("button", { name: "Set 4, 90 × 5, preset" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Set 4 of 4")).toBeTruthy();

    // One tap on its check logs the copied numbers.
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 4 done" }));
    await waitFor(() =>
      expect(
        db()
          .prepare(
            "SELECT weight_g AS weightG, reps FROM sets WHERE entry_id = ? AND position = 3",
          )
          .get(BENCH_ENTRY),
      ).toEqual({ weightG: 90_000, reps: 5 }),
    );
  });

  it("scrolls to a set or an exercise added under the deck, not to one another phone adds", async () => {
    await open();
    // Jest's ScrollView has one mock `scrollTo` for every list.
    const { scrollTo } = (
      ScrollView as unknown as { prototype: { scrollTo: jest.Mock } }
    ).prototype;
    scrollTo.mockClear();
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    const list = () => screen.getByTestId("workout-list");
    const bench = () => {
      const head = screen.getByRole("button", {
        name: `${BENCH_NAME} options`,
      }).parent;
      if (!head?.parent) throw new Error("no open exercise");
      return head.parent;
    };
    await fireEvent(bench(), "layout", layout(0, 380));
    expect(scrollTo).not.toHaveBeenCalled();

    // The exercise's layout comes before the list's, which the deck just made smaller.
    await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
    await screen.findByRole("button", { name: "Set 4, 90 × 5, preset" });
    await fireEvent(bench(), "layout", layout(0, 432));
    await fireEvent(list(), "layout", layout(0, 400));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(scrollTo.mock.calls).toEqual([[{ y: 32 }]]);
    await fireEvent.scroll(list(), {
      nativeEvent: { contentOffset: { x: 0, y: 32 } },
    });

    // Leaving the picker without a pick, then a set another phone adds, which changes the height too.
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add exercise" }));
    await screen.findByLabelText("Search exercises");
    await act(() => expoRouter.back());
    const more = active();
    more.updatedAt = ago(0);
    more.entries[1]?.sets.push(
      set("0193c8a1-0000-7000-8000-0000000000f9", 1, null, null, null),
    );
    net.server.next = [more];
    await net.changed();
    const rows = await screen.findByRole("button", {
      name: `${ROW_NAME}, 0 of 2 sets logged`,
    });
    await fireEvent(rows, "layout", layout(432, 61));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(scrollTo).toHaveBeenCalledTimes(1);

    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add exercise" }));
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell curl",
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Barbell Curl, / }),
    );
    const curl = await screen.findByRole("button", {
      name: "Barbell Curl, 0 of 1 set logged",
    });
    await fireEvent(curl, "layout", layout(493, 61));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 154 });
  });

  it("leaves the list where it is when a warm-up lands among the sets", async () => {
    await open();
    const { scrollTo } = (
      ScrollView as unknown as { prototype: { scrollTo: jest.Mock } }
    ).prototype;
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    const bench = () => {
      const head = screen.getByRole("button", {
        name: `${BENCH_NAME} options`,
      }).parent;
      if (!head?.parent) throw new Error("no open exercise");
      return head.parent;
    };
    await fireEvent(
      screen.getByTestId("workout-list"),
      "layout",
      layout(0, 400),
    );
    await fireEvent(bench(), "layout", layout(0, 380));
    await act(() => jest.advanceTimersByTimeAsync(50));
    scrollTo.mockClear();

    const add = async (type: string, badge: string) => {
      await fireEvent.press(
        screen.getByRole("button", {
          name: "Add a warm-up, drop or failure set",
        }),
      );
      await fireEvent.press(await screen.findByRole("button", { name: type }));
      await screen.findByRole("button", { name: badge });
    };
    await add("Warm-up", "Set W, Warm-up");
    await fireEvent(bench(), "layout", layout(0, 432));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(scrollTo).not.toHaveBeenCalled();

    // Its row turns out to be above what you see, so the list goes up to it.
    await fireEvent.scroll(screen.getByTestId("workout-list"), {
      nativeEvent: { contentOffset: { x: 0, y: 200 } },
    });
    const row = screen.getByRole("button", { name: "Set W, Warm-up" });
    let box = row.parent;
    while (box && !box.props.onLayout) box = box.parent;
    if (!box) throw new Error("no row");
    await fireEvent(box, "layout", layout(120, 52));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(scrollTo.mock.calls).toEqual([[{ y: 112 }]]);
    scrollTo.mockClear();

    // One at the end scrolls into view.
    await fireEvent.scroll(screen.getByTestId("workout-list"), {
      nativeEvent: { contentOffset: { x: 0, y: 0 } },
    });
    await add("Failure", "Set F, Failure");
    await fireEvent(bench(), "layout", layout(0, 484));
    await act(() => jest.advanceTimersByTimeAsync(50));
    expect(scrollTo).toHaveBeenCalled();
  });

  it("says when the server can't be reached, with the count waiting", async () => {
    await open();
    net.server.pushFails = "network";
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(
      await screen.findByText("Can't reach your server, 1 not synced yet"),
    ).toBeTruthy();
    expect(screen.queryByText(/^\d+ not synced yet/)).toBeNull();

    // The next retry gets through and the line goes away.
    net.server.pushFails = null;
    await act(() => jest.advanceTimersByTimeAsync(120_000));
    await waitFor(() =>
      expect(screen.queryByText(/Can't reach your server/)).toBeNull(),
    );
  });

  it("gives the number pad the sync warning's room, with large text on a small phone", async () => {
    const before = Dimensions.get("window");
    Dimensions.set({
      window: { width: 320, height: 711, scale: 2, fontScale: 2 },
    });
    try {
      await open();
      net.server.pushFails = "network";
      await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
      await act(() => jest.advanceTimersByTimeAsync(3_000));
      expect(await screen.findByText(/Can't reach your server/)).toBeTruthy();
      await press("Show more controls");
      expect(screen.getByText(/Can't reach your server/)).toBeTruthy();
      await fireEvent.press(
        screen.getByRole("button", { name: /^Weight \d+ kg/ }),
      );
      expect(screen.queryByText(/Can't reach your server/)).toBeNull();
    } finally {
      net.server.pushFails = null;
      await act(() => Dimensions.set({ window: before }));
    }
  });

  it("says when the server refuses to sync and opens Settings", async () => {
    await open();
    net.server.pushFails = 422;
    await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
    const link = await screen.findByRole("link", {
      name: "Your server refused to sync. Check your account",
    });
    expect(screen.queryByText(/not synced yet/)).toBeNull();
    await fireEvent.press(link);
    expect(await screen.findByText("Sync paused")).toBeTruthy();
    expect(
      screen.getByText(
        "The server refused to sync: Bad batch 1 change waiting.",
      ),
    ).toBeTruthy();
  });

  it("asks before removing an exercise with logged sets", async () => {
    await open();
    // A note typed but never blurred goes with the exercise, without an error.
    await fireEvent.press(
      screen.getByRole("button", { name: `${BENCH_NAME} options` }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add note" }));
    await fireEvent.press(screen.getByRole("tab", { name: "Today only" }));
    await fireEvent.changeText(
      await screen.findByLabelText("Note for today"),
      "Typed, then removed",
    );
    await fireEvent.press(
      screen.getByRole("button", { name: `Remove ${BENCH_NAME}` }),
    );
    expect(askedOnSheet()).toEqual({
      title: `Remove ${BENCH_NAME}?`,
      message: "Its 1 logged set will be deleted.",
    });
    await answerSheet("Remove");
    await waitFor(() =>
      expect(
        row("SELECT id FROM exercise_entries WHERE id = ?", BENCH_ENTRY),
      ).toBeUndefined(),
    );
    expect(await screen.findByLabelText(/ 0 of 1 set done/)).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalledWith(
      "Couldn't save",
      expect.anything(),
    );

    // One exercise is enough to move Add exercise into the menu.
    expect(screen.queryByRole("button", { name: "Add exercise" })).toBeNull();
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));

    // Rows has nothing logged, so it goes without asking.
    await fireEvent.press(
      screen.getByRole("button", { name: `${ROW_NAME} options` }),
    );
    await fireEvent.press(
      screen.getByRole("button", { name: `Remove ${ROW_NAME}` }),
    );
    expect(await screen.findByText("Empty workout")).toBeTruthy();
    expect(askedOnSheet()).toBeNull();

    // Nothing left to log, so the list offers Add exercise again and the menu doesn't repeat it.
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    expect(
      screen.getByRole("button", { name: "Discard workout" }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Add exercise" }),
    ).toHaveLength(1);
  });

  describe("haptics", () => {
    const button = (name: string | RegExp) =>
      fireEvent.press(screen.getByRole("button", { name }));
    const check = (name: string) =>
      fireEvent.press(screen.getByRole("checkbox", { name }));

    it("plays one for a set: a PR, an untick, then a plain set", async () => {
      await open();
      const played = recordHaptics();
      await check("Set 2 done");
      expect(await screen.findByText("3 new PRs")).toBeTruthy();
      expect(played).toEqual(["success"]);
      await check("Set 1 done");
      await screen.findByLabelText(/ 1 of 4 sets done/);
      expect(played).toEqual(["success", "tick"]);
      await check("Set 3 done");
      await screen.findByLabelText(/ 2 of 4 sets done/);
      expect(played).toEqual(["success", "tick", "confirm"]);
    });

    it("ticks as you go from one exercise without sets to another", async () => {
      const mine = active();
      for (const e of mine.entries) e.sets = [];
      net.server.workouts = [mine];
      await open(/no sets yet/);
      const played = recordHaptics();
      // The last one is open.
      await button(new RegExp(`^${BENCH_NAME}, `));
      expect(
        await screen.findByRole("button", { name: BENCH_NAME }),
      ).toBeExpanded();
      expect(played).toEqual(["tick"]);
    });

    it("leaves a typed weight's haptic to the check that logs it", async () => {
      await open();
      // Set 2 is planned at 90, and its hint is the set above's 80.
      await button("Weight 90 kg");
      const played = recordHaptics();
      for (const key of ["8", "0"]) await button(key);
      expect(played).toEqual(["tap", "tap"]);
      await check("This set done");
      await screen.findByLabelText(/ 2 of 4 sets done/);
      expect(played.slice(2)).toHaveLength(1);
      expect(played[2]).not.toBe("tap");
    });

    it("confirms last time's weight on the pad's Done, and taps for any other", async () => {
      await open();
      const played = recordHaptics();
      await button("Weight 90 kg");
      for (const key of ["8", "0"]) await button(key);
      await button("Done");
      await screen.findByRole("button", { name: "Weight 80 kg" });
      expect(played).toEqual(["tap", "tap", "tap", "confirm"]);
      await button("Weight 80 kg");
      for (const key of ["8", "5"]) await button(key);
      await button("Done");
      await screen.findByRole("button", { name: "Weight 85 kg" });
      expect(played.slice(4)).toEqual(["tap", "tap", "tap", "tap"]);
    });

    it("rejects a set without reps, and a number the pad can't save, once each", async () => {
      await open();
      await button(new RegExp(`^${ROW_NAME}, 0 of 1`));
      const played = recordHaptics();
      await check("Set 1 done");
      await waitFor(() =>
        expect(alertSpy).toHaveBeenLastCalledWith(
          "Add reps first",
          expect.anything(),
        ),
      );
      expect(played).toEqual(["reject"]);

      await button(/^Weight/);
      for (const key of ["9", "9", "9", "9"]) await button(key);
      played.length = 0;
      for (const name of ["Finish", "Add set", "Leave workout"]) {
        await button(name);
        expect(played.splice(0)).toEqual(["reject"]);
      }
    });

    it("ticks for a rest preset, −15 and +15, and taps for Skip", async () => {
      await open();
      const played = recordHaptics();
      await button("Rest 2 minutes");
      await button("15 seconds less");
      await button("15 seconds more");
      await button("Skip rest");
      expect(played).toEqual(["tick", "tick", "tick", "tap"]);
    });

    it("taps to open the set's menu and ticks for its type, tapped or held", async () => {
      await open();
      const played = recordHaptics();
      await button("Set 2, Normal");
      await fireEvent.press(screen.getByRole("tab", { name: "Warm-up" }));
      expect(played).toEqual(["tap", "tick"]);
      const badge = await screen.findByRole("button", {
        name: "Set W, Warm-up",
      });
      await fireEvent(badge, "longPress");
      expect(played).toEqual(["tap", "tick", "tick"]);
    });

    it("taps once to add a set of a type, picked or held", async () => {
      await open();
      const played = recordHaptics();
      await button("Add a warm-up, drop or failure set");
      expect(played).toEqual(["tap"]);
      expect(
        screen.getByRole("button", { name: "Failure" }).props.accessibilityHint,
      ).toBe("Until you can't do another");
      await button("Failure");
      await screen.findByRole("button", { name: "Set F, Failure" });
      expect(played).toEqual(["tap", "tap"]);
      await fireEvent(
        screen.getByRole("button", { name: "Add set" }),
        "longPress",
      );
      expect(screen.getByRole("button", { name: "Failure" })).toBeTruthy();
      expect(played).toEqual(["tap", "tap", "tap"]);
    });

    it("confirms a finished workout once", async () => {
      const router = await open();
      const played = recordHaptics();
      await button("Finish");
      const sheet = await screen.findByTestId("finish-sheet");
      expect(played).toEqual(["tap"]);
      await fireEvent.press(
        within(sheet).getByRole("button", { name: "Finish" }),
      );
      await waitFor(() =>
        expect(router.getPathname()).toBe(`/history/${ACTIVE}`),
      );
      expect(played).toEqual(["tap", "confirm"]);
    });

    it("stays silent for screens, back and what another phone changed", async () => {
      const router = await open();
      const played = recordHaptics();
      // Opening the menu taps. The item that opens a screen adds nothing.
      await button(`${BENCH_NAME} options`);
      await fireEvent.press(screen.getByRole("link", { name: BENCH_NAME }));
      await waitFor(() =>
        expect(router.getPathname()).toBe(`/exercises/${BENCH}`),
      );
      await act(async () => expoRouter.back());
      expect(played.splice(0)).toEqual(["tap"]);
      await button("Workout options");
      await button("Add exercise");
      await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
      expect(played.splice(0)).toEqual(["tap"]);
      await act(async () => expoRouter.back());
      await button("Leave workout");
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      await fireEvent.press(await screen.findByTestId("workout-bar"));

      const changed = active(["reps"]);
      const heavy = changed.entries[0]?.sets[1];
      if (!heavy) throw new Error("no set");
      heavy.completedAt = ago(0);
      heavy.prKinds = ["weight"];
      net.server.next = [
        { ...changed, updatedAt: new Date(NOW + 1000).toISOString() },
      ];
      await net.changed();
      expect(await screen.findByLabelText(/ 2 of 4 sets done/)).toBeTruthy();
      expect(played).toEqual([]);
    });
  });

  it("pops the check for a set ticked here, not when another phone ticks it again", async () => {
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(false);
    const pops = jest.spyOn(Animated, "sequence");
    await open();
    pops.mockClear();
    const set2 = () => screen.getByRole("checkbox", { name: "Set 2 done" });
    await fireEvent.press(set2());
    await waitFor(() => expect(set2()).toBeChecked());
    expect(pops).toHaveBeenCalled();

    // Another phone unticks it, then ticks it again.
    const pull = async (completedAt: string | null, updatedMs: number) => {
      const next = active();
      const heavy = next.entries[0]?.sets[1];
      if (!heavy) throw new Error("no set");
      heavy.completedAt = completedAt;
      net.server.next = [
        { ...next, updatedAt: new Date(NOW + updatedMs).toISOString() },
      ];
      await net.changed();
    };
    await pull(null, 1000);
    await waitFor(() => expect(set2()).not.toBeChecked());
    pops.mockClear();
    await pull(ago(0), 2000);
    await waitFor(() => expect(set2()).toBeChecked());
    expect(pops).not.toHaveBeenCalled();
  });

  it("celebrates a PR from a live tap, and never from a pull", async () => {
    const haptics = require("expo-haptics") as {
      notificationAsync: jest.Mock;
    };
    await open();
    expect(screen.queryByText(/^(New .* PRs?|\d+ new PRs)$/)).toBeNull();

    // 90 kg × 5 beats last week's 80 kg × 5.
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    expect(await screen.findByText("3 new PRs")).toBeTruthy();
    expect(screen.getByText("90 kg × 5, Estimated max 105 kg")).toBeTruthy();
    // The logged set carries the PR mark.
    expect(
      screen.getByRole("button", { name: "Set 2, 90 × 5, new best" }),
    ).toBeTruthy();
    expect(haptics.notificationAsync).toHaveBeenCalledWith("Success");
    // It lies over the list and not over the header, so Finish stays free.
    const card = screen.getByTestId("pr-banner");
    const around = within(card.parent?.parent as typeof card); // Past the gesture detector.
    // Once on the card, once in the list.
    expect(around.getAllByText(BENCH_NAME)).toHaveLength(2);
    expect(around.queryByRole("button", { name: "Finish" })).toBeNull();

    expect(screen.queryByRole("button", { name: /Dismiss/ })).toBeNull();
    await fireEvent(screen.getByTestId("pr-banner"), "accessibilityAction", {
      nativeEvent: { actionName: "activate" },
    });
    expect(screen.queryByText(/^(New .* PRs?|\d+ new PRs)$/)).toBeNull();

    // Another phone gives the first set a PR. The badge shows; the banner doesn't.
    net.server.next = [
      { ...active(["reps"]), updatedAt: new Date(NOW + 1000).toISOString() },
    ];
    await net.changed();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Set 1, .*, new best$/ }),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/^(New .* PRs?|\d+ new PRs)$/)).toBeNull();
  });

  it("hides the PR banner on its own after a few seconds", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    expect(await screen.findByText("3 new PRs")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(6_500));
    expect(screen.queryByText(/^(New .* PRs?|\d+ new PRs)$/)).toBeNull();
  });

  it("keeps the PR banner while a finger is on it, and starts its time over after", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    expect(await screen.findByText("3 new PRs")).toBeTruthy();
    const finger = createGestureController("pr-drag");
    await act(async () => finger.begin({}));
    await act(() => jest.advanceTimersByTimeAsync(20_000));
    expect(screen.getByText("3 new PRs")).toBeTruthy();
    await act(async () => finger.fail({}));
    await act(() => jest.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText("3 new PRs")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    expect(screen.queryByText("3 new PRs")).toBeNull();
  });

  it("lets a banner that's still on its way out dismiss only its own PR", async () => {
    await open();
    const tick = async () => {
      await apart();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
    };
    await tick();
    await screen.findByText("3 new PRs");
    const { onAccessibilityTap: dismissFirst } =
      screen.getByTestId("pr-banner").props;
    await tick();
    await waitFor(() => expect(screen.queryByText("3 new PRs")).toBeNull());
    await tick();
    await screen.findByText("3 new PRs");
    await act(async () => dismissFirst());
    expect(screen.getByText("3 new PRs")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(6_500));
    expect(screen.queryByText("3 new PRs")).toBeNull();
  });

  it("leaves the workout running, shows the bar elsewhere and resumes from it", async () => {
    const router = await open();
    // Logging a set starts its rest, which must keep counting off screen.
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    expect(
      await screen.findByRole("button", { name: "Skip rest" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("workout-bar")).toBeNull();

    await fireEvent.press(
      screen.getByRole("button", { name: "Leave workout" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    const bar = await screen.findByTestId("workout-bar");
    expect(bar.props.accessibilityLabel).toMatch(
      /^Workout in progress, Upper, 20 min, resting 1:(30|29)$/,
    );
    // The bar takes Start's place, and nothing ended.
    expect(
      screen.queryByRole("button", { name: "Choose a workout" }),
    ).toBeNull();
    expect(
      row("SELECT finished_at FROM workouts WHERE id = ?", ACTIVE),
    ).toEqual({ finished_at: null });

    await act(() => jest.advanceTimersByTimeAsync(10_000));
    expect(screen.getByTestId("workout-bar").props.accessibilityLabel).toMatch(
      /resting 1:(20|19)$/,
    );

    // On Friends too.
    await fireEvent.press(screen.getByRole("tab", { name: "Friends" }));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await fireEvent.press(await screen.findByTestId("workout-bar"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/ 2 of 4 sets done/)).toBeTruthy();
    // Same rest, still running.
    expect(
      screen.getByRole("button", { name: /^Resting 1:(20|19)$/ }),
    ).toBeTruthy();
    expect(screen.queryByTestId("workout-bar")).toBeNull();

    // Back goes to the screen underneath, and the workout keeps running.
    await act(async () => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(await screen.findByTestId("workout-bar")).toBeTruthy();

    // From the workout's own Friends button, the bar goes back to that same workout screen.
    await fireEvent.press(await screen.findByTestId("workout-bar"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    await fireEvent.press(
      await screen.findByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Friends" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await fireEvent.press(await screen.findByTestId("workout-bar"));
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    const stack = router.getRouterState()?.routes[0]?.state as
      | { routes: { name: string }[] }
      | undefined;
    expect(stack?.routes.map((r) => r.name)).toEqual([
      "index",
      "friends",
      "workout",
    ]);
  });

  it("keeps a deep-linked screen on top of a running workout and shows the bar", async () => {
    jest.useFakeTimers({ now: NOW });
    const router = await renderRouter("./src/app", { initialUrl: "/friends" });
    const bar = await screen.findByTestId("workout-bar");
    expect(bar.props.accessibilityLabel).toMatch(
      /^Workout in progress, Upper,/,
    );
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(router.getPathname()).toBe("/friends");
  });

  /** Another phone finishes today's workout, and maybe starts the next one. */
  async function finishElsewhere(next?: PullWorkout) {
    const updatedAt = new Date(NOW + 1000).toISOString();
    net.server.next = [
      { ...active(), updatedAt, finishedAt: updatedAt },
      ...(next ? [next] : []),
    ];
    await net.changed();
  }

  it("keeps the screen you're on when the workout ends on another phone", async () => {
    const router = await open();
    await act(async () => expoRouter.push("/friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await finishElsewhere();
    expect(router.getPathname()).toBe("/friends");
    expect(screen.queryByTestId("workout-bar")).toBeNull();
    // The ended workout underneath leaves by itself when you get back to it.
    await act(async () => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("goes home when the workout ends on another phone while you're on it", async () => {
    const router = await open();
    await finishElsewhere();
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("still leaves an ended workout after a Finish that couldn't save", async () => {
    const router = await open();
    db().exec(
      "CREATE TRIGGER full BEFORE UPDATE OF finished_at ON workouts BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    await fireEvent.press(
      within(screen.getByTestId("finish-sheet")).getByRole("button", {
        name: "Finish",
      }),
    );
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Couldn't save",
        "Nothing changed. Try again.",
      ),
    );
    expect(router.getPathname()).toBe("/workout");
    db().exec("DROP TRIGGER full");
    await finishElsewhere();
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("doesn't call a set unsaved when only the re-read after it failed", async () => {
    await open();
    jest
      .spyOn(readWorkout, "readActiveWorkout")
      .mockRejectedValueOnce(new Error("disk I/O error"));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls).toEqual([
      [
        "Couldn't load your workout",
        "Leave this screen and come back to try again.",
      ],
    ]);
  });

  it("drops the rest when another phone finishes this workout and starts the next", async () => {
    await open();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 2 done" }));
    expect(
      await screen.findByRole("button", { name: "Skip rest" }),
    ).toBeTruthy();
    const next = active();
    await finishElsewhere({
      ...next,
      id: "0193c8a1-0000-7000-8000-0000000000c0",
      title: "Lower",
      startedAt: new Date(NOW + 1000).toISOString(),
      updatedAt: new Date(NOW + 1000).toISOString(),
      entries: [],
    });
    expect(await screen.findByDisplayValue("Lower")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
  });

  it("finishes after naming the sets it drops, then opens the summary", async () => {
    const router = await open();
    // A note typed with the keyboard still up, never blurred, still saves.
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Add note" }));
    await fireEvent.changeText(
      await screen.findByLabelText("Workout notes"),
      "Typed then finished",
    );
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    const sheet = within(screen.getByTestId("finish-sheet"));
    expect(
      sheet.getByText("3 planned sets weren't done and will be dropped."),
    ).toBeTruthy();
    await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${ACTIVE}`),
    );
    expect(await screen.findByText("vs last time")).toBeTruthy();
    // The workout ended, so no bar.
    expect(screen.queryByTestId("workout-bar")).toBeNull();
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

  it.each(["Done", "Android's back"])(
    "goes home from the summary with %s, not to the screen under the workout",
    async (way) => {
      const router = await open();
      await fireEvent.press(
        screen.getByRole("button", { name: "Leave workout" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      await fireEvent.press(screen.getByRole("tab", { name: "Friends" }));
      await waitFor(() => expect(router.getPathname()).toBe("/friends"));
      await fireEvent.press(await screen.findByTestId("workout-bar"));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Finish" }),
      );
      const sheet = within(screen.getByTestId("finish-sheet"));
      await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
      const done = await screen.findByRole("button", { name: "Done" });
      if (way === "Done") await fireEvent.press(done);
      else
        await act(
          async () => void DeviceEventEmitter.emit("hardwareBackPress"),
        );
      await waitFor(() => expect(router.getPathname()).toBe("/"));
    },
  );

  const isPrivate = () =>
    row("SELECT private FROM workouts WHERE id = ?", ACTIVE);

  // At large text, both are taller than the screen.
  it.each([
    ["Finish", /^Finish .*\?$/],
    ["Zen mode", /^One set at a time\./],
  ])("closes the %s sheet by a drag only from its top", async (name, text) => {
    await open();
    await fireEvent.press(await screen.findByRole("button", { name }));
    // These reach the list the text is in.
    const inside = () => screen.getByText(text);
    const scrollTo = (y: number) =>
      fireEvent(inside(), "scroll", {
        nativeEvent: { contentOffset: { x: 0, y } },
      });
    await fireEvent(inside(), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 300 } },
    });
    await fireEvent(inside(), "contentSizeChange", 320, 900);
    await scrollTo(50);
    expect(sheetDrags()).toBe(false);
    await dragSheet(200);
    expect(inside()).toBeTruthy();
    await scrollTo(0);
    expect(sheetDrags()).toBe(true);
    await dragSheet(200);
    expect(screen.queryByText(text)).toBeNull();
  });

  it("asks who can see it when Finish is held, for this workout only", async () => {
    await open();
    const sheet = () => within(screen.getByTestId("finish-sheet"));
    const selected = (name: string) =>
      sheet().getByRole("tab", { name }).props.accessibilityState.selected;
    const hold = () =>
      fireEvent(screen.getByRole("button", { name: "Finish" }), "longPress");
    await hold();
    expect(selected("Friends")).toBe(true);
    await fireEvent.press(sheet().getByRole("tab", { name: "Only me" }));
    expect(selected("Only me")).toBe(true);

    // Keep going drops the pick, and nothing was saved.
    await fireEvent.press(
      sheet().getAllByRole("button", { name: "Keep going" }).at(-1) as never,
    );
    await hold();
    expect(selected("Friends")).toBe(true);
    expect(isPrivate()).toEqual({ private: 0 });

    await fireEvent.press(sheet().getByRole("tab", { name: "Only me" }));
    await fireEvent.press(sheet().getByRole("button", { name: "Finish" }));
    expect(await screen.findByText("Only you can see this")).toBeTruthy();
    expect(isPrivate()).toEqual({ private: 1 });
    // The default isn't touched.
    expect(
      row("SELECT count(*) AS n FROM outbox WHERE entity = ?", "profile"),
    ).toEqual({ n: 0 });

    // Right after Finish there's no header, so the menu sits by the title.
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("tab", { name: "Friends see it" }));
    await waitFor(() =>
      expect(screen.queryByText("Only you can see this")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(isPrivate()).toEqual({ private: 0 });
  });

  // Another phone may have changed it, so the choice has to be said.
  it.each([
    { how: "hold", hidden: 0, sent: [0] },
    { how: "hold", hidden: 1, sent: [1] },
    { how: "tap", hidden: 0, sent: [] },
    { how: "tap", hidden: 1, sent: [] },
  ])(
    "finishing a workout (private $hidden) with a $how sends $sent",
    async (c) => {
      // Keeps the ops in the outbox.
      net.server.pushFails = "network";
      await open();
      // As a pull leaves it, with nothing in the outbox.
      db()
        .prepare("UPDATE workouts SET private = ? WHERE id = ?")
        .run(c.hidden, ACTIVE);
      await fireEvent.press(
        screen.getByRole("button", { name: "Leave workout" }),
      );
      await fireEvent.press(await screen.findByTestId("workout-bar"));
      const finish = await screen.findByRole("button", { name: "Finish" });
      if (c.how === "hold") await fireEvent(finish, "longPress");
      else await fireEvent.press(finish);
      const sheet = within(screen.getByTestId("finish-sheet"));
      await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
      await screen.findByRole("button", { name: "Done" });
      expect(
        db()
          .prepare(
            `SELECT json_extract(fields_json, '$.private') AS private FROM outbox
           WHERE entity = 'workout' AND private IS NOT NULL`,
          )
          .all()
          .map((op) => op.private),
      ).toEqual(c.sent);
    },
  );

  it("finishes on a tap without asking who can see it", async () => {
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    const sheet = within(screen.getByTestId("finish-sheet"));
    expect(sheet.queryByRole("tab", { name: "Friends" })).toBeNull();
    expect(sheet.queryByText("Only you can see this")).toBeNull();
    expect(
      sheet.getByText("3 planned sets weren't done and will be dropped."),
    ).toBeTruthy();
  });

  it("offers the choice as a screen reader action on Finish", async () => {
    await open();
    const finish = screen.getByRole("button", { name: "Finish" });
    expect(finish.props.accessibilityActions).toEqual([
      { name: "longpress", label: "Finish and choose who can see it" },
    ]);
    // A hold without a label would be an action with no name.
    expect(
      screen.getByRole("button", { name: "Add set" }).props
        .accessibilityActions,
    ).toBeUndefined();
    await fireEvent(finish, "accessibilityAction", {
      nativeEvent: { actionName: "longpress" },
    });
    const sheet = within(screen.getByTestId("finish-sheet"));
    expect(sheet.getByRole("tab", { name: "Friends" })).toBeTruthy();
  });

  it("keeps a note in the menu, and saves it when the menu closes", async () => {
    await open();
    const press = async (name: string) =>
      fireEvent.press(await screen.findByRole("button", { name }));
    await press("Workout options");
    await press("Add note");
    // Never blurred: a tap outside takes the field away while you type.
    await fireEvent.changeText(
      screen.getByLabelText("Workout notes"),
      "Slept badly",
    );
    await press("Close");
    await waitFor(() =>
      expect(row("SELECT notes FROM workouts WHERE id = ?", ACTIVE)).toEqual({
        notes: "Slept badly",
      }),
    );
    // The page is only your exercises.
    expect(screen.queryByDisplayValue("Slept badly")).toBeNull();
    expect(screen.queryByText("Slept badly")).toBeNull();
    await press("Workout options");
    await press("Note, Slept badly");
    expect(screen.getByLabelText("Workout notes").props.value).toBe(
      "Slept badly",
    );
  });

  it("counts the friends who train now in its menu", async () => {
    const friend = "0193c8a1-0000-7000-8000-0000000000c0";
    net.server.owners.push({
      userId: friend,
      self: false,
      displayName: "Mira",
      friendsSince: null,
    });
    const live = active();
    live.id = "0193c8a1-0000-7000-8000-0000000000c1";
    live.ownerId = friend;
    live.entries = [];
    net.server.workouts.push(live);
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    // Not before the live connection has caught up.
    expect(screen.getByRole("button", { name: "Friends" })).toBeTruthy();
    await act(async () =>
      sockets.at(-1)?.onmessage?.({
        data: JSON.stringify({ t: "hello", v: PROTOCOL_VERSION }),
      }),
    );
    await net.changed();
    expect(
      await screen.findByRole("button", { name: "Friends, 1 training" }),
    ).toBeTruthy();
  });

  it("hides a running workout from its menu, and Finish keeps it hidden", async () => {
    await open();
    expect(screen.getByLabelText(/, 1 of 4 sets done$/)).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(screen.getByRole("tab", { name: "Only me" }));
    expect(
      await screen.findByLabelText(/, 1 of 4 sets done, private$/),
    ).toBeTruthy();
    expect(isPrivate()).toEqual({ private: 1 });
    await fireEvent.press(screen.getByRole("tab", { name: "Friends see it" }));
    await waitFor(() => expect(isPrivate()).toEqual({ private: 0 }));
    await fireEvent.press(screen.getByRole("tab", { name: "Only me" }));
    await waitFor(() => expect(isPrivate()).toEqual({ private: 1 }));

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    const sheet = within(screen.getByTestId("finish-sheet"));
    expect(sheet.getByText("Only you can see this")).toBeTruthy();
    expect(sheet.queryByRole("tab", { name: "Only me" })).toBeNull();
    await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
    expect(
      await screen.findByText(
        "It isn't on leaderboards. It still counts in your own stats.",
      ),
    ).toBeTruthy();
    expect(isPrivate()).toEqual({ private: 1 });
  });

  it("finishes without covering a screen the user opened meanwhile", async () => {
    const router = await open();
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    const finish = within(screen.getByTestId("finish-sheet")).getByRole(
      "button",
      { name: "Finish" },
    );
    // The user moves on before the finish lands, as a slow write lets them.
    await act(async () => {
      expoRouter.push("/exercises");
    });
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    await fireEvent.press(finish);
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
    expect(screen.queryByTestId("workout-bar")).toBeNull();
    // Back skips the finished workout.
    await act(async () => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  describe("undo", () => {
    const later = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
    const check = (name = "This set done") =>
      screen.getByRole("checkbox", { name });
    const tap = async (name?: string) => {
      await fireEvent.press(check(name));
      await later(600);
    };
    const undo = (name: string) => screen.queryByRole("button", { name });
    const pressUndo = async (name: string) => {
      await press(name);
      await later(600);
    };
    const stored = (id: Uuid) =>
      row(
        "SELECT weight_g / 1000 AS kg, reps, completed_at IS NOT NULL AS done, pr_kinds_json AS prs FROM sets WHERE id = ?",
        id,
      );
    const rests = () =>
      JSON.parse(mockKvStore.get("rest") ?? '{"rests":[]}').rests as {
        setId: string | null;
        timer: { startedAt: number; endsAt: number };
      }[];

    // The deck closes 1.4 s after a log, and not after half a second as without motion.
    beforeEach(() => {
      jest
        .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
        .mockResolvedValue(false);
    });

    it("isn't there before you log a set", async () => {
      await open();
      await later(600);
      expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    });

    it.each(["This set done", "Set 2 done"])(
      "takes back the set you logged with %s, and its rest and PR",
      async (from) => {
        await open();
        await later(600);
        const played = recordHaptics();
        await tap(from);
        expect(stored(SET_HEAVY)).toMatchObject({ done: 1 });
        expect(stored(SET_HEAVY)?.prs).not.toBe("[]");
        expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
        expect(screen.getByText(/PRs?$/)).toBeTruthy();
        played.length = 0;
        mockRestNotification.hide.mockClear();
        await pressUndo("Undo set 2");
        expect(stored(SET_HEAVY)).toMatchObject({
          kg: 90,
          reps: 5,
          done: 0,
          prs: "[]",
        });
        expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
        expect(screen.queryByText(/PRs?$/)).toBeNull();
        expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
        expect(mockRestNotification.hide).toHaveBeenCalled();
        expect(rests()).toEqual([]);
        expect(played).toEqual(["tick"]);
        // Once, so a second tap can't take back the set before.
        expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
      },
    );

    it("takes back a set from the closed deck", async () => {
      await open();
      await later(600);
      await tap("Set 2 done");
      await later(6000);
      expect(screen.queryByTestId("lift-stage")).toBeNull();
      await tap();
      await later(6000);
      expect(undo("Undo set 3")).toHaveStyle({ minHeight: 48, minWidth: 48 });
      await pressUndo("Undo set 3");
      expect(stored(SET_EMPTY)).toMatchObject({ done: 0 });
      expect(screen.getByRole("button", { name: BENCH_NAME })).toBeExpanded();
      expect(check("Set 3 done")).not.toBeChecked();
    });

    it("closes the deck again if you had closed it, but not if you opened it on a set since", async () => {
      await open();
      await later(600);
      const closed = () => screen.queryByTestId("lift-stage") === null;
      await press("Show fewer controls");
      await later(2000);
      await tap();
      await later(6000);
      await pressUndo("Undo set 2");
      await later(6000);
      expect(closed()).toBe(true);
      await tap();
      await later(6000);
      await press(/^Set 2, \d/);
      await later(2000);
      expect(closed()).toBe(false);
      await pressUndo("Undo set 2");
      await later(6000);
      expect(closed()).toBe(false);
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
      expect(stored(SET_HEAVY)).toMatchObject({ done: 0 });
    });

    it("opens the exercise again after its last set", async () => {
      await open();
      await later(600);
      await tap();
      await tap();
      expect(screen.getByRole("button", { name: ROW_NAME })).toBeExpanded();
      await pressUndo("Undo set 3");
      expect(screen.getByRole("button", { name: BENCH_NAME })).toBeExpanded();
      expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
    });

    it("brings back the rest that ran before, if it still runs", async () => {
      await open();
      await later(600);
      await tap();
      const [first] = rests();
      await later(20_000);
      await tap();
      expect(rests()[0]?.setId).toBe(SET_EMPTY);
      await pressUndo("Undo set 3");
      expect(rests()).toEqual([first]);
      await tap();
      await later(100_000);
      // The first one is over by now.
      await pressUndo("Undo set 3");
      expect(rests()).toEqual([]);
    });

    it("is there without a rest, on both decks", async () => {
      mockKvStore.set("restSettings", JSON.stringify({ on: false }));
      await open();
      await later(600);
      await tap();
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
      await press("Show fewer controls");
      await later(2000);
      await pressUndo("Undo set 2");
      expect(stored(SET_HEAVY)).toMatchObject({ done: 0 });
      // You closed it, so it stays closed.
      expect(screen.queryByTestId("lift-stage")).toBeNull();
    });

    it("is there after the last set of the workout", async () => {
      await open();
      await later(600);
      db().exec(
        `UPDATE sets SET weight_g = 60000, reps = 8 WHERE id = '${SET_ROW}'`,
      );
      await tap();
      await tap();
      await tap();
      expect(screen.getByLabelText(/ 4 of 4 sets done/)).toBeTruthy();
      await pressUndo("Undo set 1");
      expect(stored(SET_ROW)).toMatchObject({ done: 0 });
      expect(screen.getByLabelText("Set 1 of 1")).toBeTruthy();
    });

    it("takes back an older set you opened", async () => {
      await open();
      await later(600);
      await tap();
      await press(/^Set 1, 80 × 5/);
      await later(600);
      expect(check()).toBeChecked();
      await pressUndo("Undo set 1");
      expect(stored(SET_DONE)).toMatchObject({ done: 0 });
      expect(stored(SET_HEAVY)).toMatchObject({ done: 1 });
      // The rest is from set 2, and so is Undo once set 1 is open again.
      expect(rests()[0]?.setId).toBe(SET_HEAVY);
      expect(undo("Undo set 2")).toBeTruthy();
    });

    it("takes back one set for a double tap on Undo of an older set", async () => {
      await open();
      await later(600);
      await tap();
      await press(/^Set 1, 80 × 5/);
      await later(600);
      await press("Undo set 1");
      await later(250);
      await press("Undo set 2");
      await later(600);
      expect(stored(SET_DONE)).toMatchObject({ done: 0 });
      expect(stored(SET_HEAVY)).toMatchObject({ done: 1 });
    });

    it("keeps the last set logged when Undo shows up under a double tap", async () => {
      await open();
      await later(600);
      db().exec(
        `UPDATE sets SET weight_g = 60000, reps = 8 WHERE id = '${SET_ROW}'`,
      );
      await tap();
      await tap();
      await fireEvent.press(check());
      await later(250);
      await press(/^Undo set 1/);
      await later(600);
      expect(screen.getByText("All sets done")).toBeTruthy();
    });

    it("doesn't log a set of the next exercise that slid under a double tap", async () => {
      await open();
      await later(600);
      await tap("Set 2 done");
      await fireEvent.press(check("Set 3 done"));
      await later(250);
      expect(screen.getByRole("button", { name: ROW_NAME })).toBeExpanded();
      await fireEvent.press(check("Set 1 done"));
      await later(600);
      expect(check("Set 1 done")).not.toBeChecked();
    });

    it("still takes back the last set after a restart, and brings back the rest before it", async () => {
      await open();
      await later(600);
      await tap();
      const [first] = rests();
      await later(20_000);
      await tap();
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await screen.findByRole("button", { name: "Skip rest" });
      await pressUndo("Undo set 3");
      expect(stored(SET_EMPTY)).toMatchObject({ done: 0 });
      expect(rests()).toEqual([first]);
      expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    });

    it("still takes back the last set after a restart in its rest", async () => {
      await open();
      await later(600);
      await tap();
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await screen.findByRole("button", { name: "Skip rest" });
      await pressUndo("Undo set 2");
      expect(stored(SET_HEAVY)).toMatchObject({ done: 0 });
      expect(rests()).toEqual([]);
    });

    it.each(["This set done", "Set 2 done"])(
      "logs one set for a double tap on %s",
      async (name) => {
        await open();
        await later(600);
        await fireEvent.press(check(name));
        await later(250);
        await fireEvent.press(check(name));
        await later(600);
        expect(stored(SET_HEAVY)).toMatchObject({ done: 1 });
        expect(stored(SET_EMPTY)).toMatchObject({ done: 0 });
      },
    );

    it("starts no rest for a double tap on the closed deck's Undo", async () => {
      await open();
      await later(600);
      await tap();
      await later(6000);
      await press("Undo set 2");
      await later(250);
      await press("Rest 1 minute");
      await later(600);
      expect(stored(SET_HEAVY)).toMatchObject({ done: 0 });
      expect(rests()).toEqual([]);
    });

    it("keeps the rest's dial closed for a double tap on the closed deck's Undo", async () => {
      await open();
      await later(600);
      await press("Show fewer controls");
      await later(2000);
      await tap();
      await later(6000);
      await tap();
      await later(6000);
      await press("Undo set 3");
      await later(250);
      await press(/^Resting /);
      await later(600);
      expect(screen.queryByText("Rest")).toBeNull();
      await press(/^Resting /);
      expect(screen.getByText("Rest")).toBeTruthy();
    });

    it("opens no number pad for a double tap on the closed deck's Undo", async () => {
      mockKvStore.set("restSettings", JSON.stringify({ on: false }));
      await open();
      await later(600);
      await press("Show fewer controls");
      await later(2000);
      await tap();
      await press("Undo set 2");
      await later(250);
      await press(/^Weight \d/);
      await later(600);
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      await press(/^Weight \d/);
      await later(600);
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    });

    // After the last set, the reps slider comes where Undo was.
    it("takes no tap in either deck for half a second after Undo", async () => {
      const takes = (deck: string) =>
        screen.getByTestId(deck).props.pointerEvents;
      await open();
      await later(600);
      await tap();
      await press("Undo set 2");
      await later(400);
      expect(takes("deck-panel")).toBe("box-only");
      await later(200);
      expect(takes("deck-panel")).toBe("box-none");
      await press("Show fewer controls");
      await later(2000);
      await tap();
      expect(takes("deck-card")).toBe("auto");
      await press("Undo set 2");
      await later(400);
      expect(takes("deck-card")).toBe("box-only");
      await later(200);
      expect(takes("deck-card")).toBe("auto");
    });

    it("brings back a rest that wasn't read yet when you logged", async () => {
      await open();
      await later(600);
      await tap();
      const [first] = rests();
      await cleanup();
      const storage = require("expo-sqlite/kv-store").default as {
        getItem: jest.Mock<(key: string) => Promise<string | null>>;
      };
      const read = storage.getItem.getMockImplementation();
      let land = () => {};
      const held = new Promise<void>((resolve) => {
        land = resolve;
      });
      storage.getItem.mockImplementation(async (key) => {
        if (key === "rest") await held;
        return mockKvStore.get(key) ?? null;
      });
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await screen.findByRole("checkbox", { name: "Set 3 done" });
      await later(600);
      await tap("Set 3 done");
      await act(async () => land());
      if (read) storage.getItem.mockImplementation(read);
      await later(600);
      expect(rests()[0]?.setId).toBe(SET_EMPTY);
      await pressUndo("Undo set 3");
      expect(rests()).toEqual([first]);
    });

    it("takes back one set for a double tap on Undo", async () => {
      await open();
      await later(600);
      await tap();
      await press("Undo set 2");
      await later(100);
      // The check is open again, and the second tap may land on it.
      await fireEvent.press(check());
      await later(600);
      expect(stored(SET_HEAVY)).toMatchObject({ done: 0 });
      expect(stored(SET_DONE)).toMatchObject({ done: 1 });
    });

    it("tells a screen reader which set is open again", async () => {
      const said = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
      await open();
      await later(600);
      await tap();
      await pressUndo("Undo set 2");
      expect(said).toHaveBeenCalledWith("Set 2 is open again");
    });
  });

  describe("Zen", () => {
    const press = (name: string | RegExp) =>
      fireEvent.press(screen.getByRole("button", { name }));
    const button = (name: string | RegExp) =>
      screen.findByRole("button", { name });
    const bench = () => {
      const entry = net.server.workouts[1]?.entries[0];
      if (!entry) throw new Error("no entry");
      return entry;
    };
    const stored = (id: Uuid) =>
      row(
        "SELECT weight_g AS g, reps, completed_at IS NOT NULL AS done FROM sets WHERE id = ?",
        id,
      );
    const savedRest = () =>
      JSON.parse(mockKvStore.get("rest") ?? "").rests[0].timer;
    const saved = () => JSON.parse(mockKvStore.get("zen") ?? "{}");
    /** Zen was used before, so there's no sheet. */
    const used = (more: object = {}) =>
      mockKvStore.set(
        "zen",
        JSON.stringify({ started: true, quietSeen: true, ...more }),
      );
    const openZen = async () => {
      used();
      await open(/ \d of \d sets? done/);
      await press("Zen mode");
      await button("Leave Zen");
    };
    /** How much of the screen is the accent. */
    const level = () => {
      const { transform } = StyleSheet.flatten(
        screen.getByTestId("zen-accent", { includeHiddenElements: true }).props
          .style,
      ) as { transform: [{ translateY: number }] };
      return 1 - transform[0].translateY / Dimensions.get("window").height;
    };
    const isNormal = () => screen.queryByLabelText("Workout title") !== null;

    beforeEach(() => {
      // Heavier than the set before it, so there's something to load.
      bench().sets[2] = set(SET_EMPTY, 2, 95, 5, null);
    });
    // React Native's own mock, which restoreAllMocks leaves as the test set it.
    afterEach(() => {
      jest
        .mocked(AccessibilityInfo.isScreenReaderEnabled)
        .mockResolvedValue(false);
    });

    it("opens from its sheet the first time, and in one tap after that", async () => {
      await open();
      await press("Zen mode");
      expect(
        screen.getByRole("switch", { name: "Keep screen on" }).props
          .accessibilityState,
      ).toMatchObject({ checked: true });
      expect(
        screen.getByRole("switch", { name: "Every workout" }).props
          .accessibilityState,
      ).toMatchObject({ checked: false });
      await press("Close");
      expect(isNormal()).toBe(true);
      await press("Zen mode");
      await press("Start Zen");
      await button("Leave Zen");
      expect(isNormal()).toBe(false);
      expect(screen.getByRole("header", { name: BENCH_NAME })).toBeTruthy();
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Finish" })).toBeNull();
      expect(level()).toBe(1);
      expect(mockScreen.keptOn).toBe(true);

      await press("Leave Zen");
      expect(isNormal()).toBe(true);
      expect(mockScreen.keptOn).toBe(false);
      await press("Zen mode");
      await button("Leave Zen");
      expect(screen.queryByRole("button", { name: "Start Zen" })).toBeNull();
    });

    it("flips a switch in its sheet once from a tap on its text", async () => {
      await open();
      await press("Zen mode");
      const every = () => screen.getByRole("switch", { name: "Every workout" });
      expect(every().props.accessibilityHint).toBe("Open workouts like this.");
      const haptic = jest.spyOn(Haptic, "toggle");
      await fireEvent.press(screen.getByText("Open workouts like this."));
      expect(every()).toBeChecked();
      expect(haptic.mock.calls).toEqual([[true]]);
      await fireEvent.press(screen.getByText("Every workout"));
      expect(every()).not.toBeChecked();
      expect(haptic.mock.calls).toEqual([[true], [false]]);
    });

    it("doesn't leave the PR banner held when it opens under a finger", async () => {
      used();
      await open();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      await screen.findByText("3 new PRs");
      await act(async () => createGestureController("pr-drag").begin({}));
      await press("Zen mode");
      await button("Leave Zen");
      await press("Leave Zen");
      expect(await screen.findByText("3 new PRs")).toBeTruthy();
      await act(() => jest.advanceTimersByTimeAsync(6_500));
      expect(screen.queryByText("3 new PRs")).toBeNull();
    });

    it("asks Android for Do Not Disturb once, after the first Start Zen", async () => {
      const { quietAllowed, openQuietSettings, setQuiet } =
        mockRestNotification;
      quietAllowed.mockReturnValue(false);
      openQuietSettings.mockClear();
      try {
        await open();
        await press("Zen mode");
        const quiet = { name: "Quiet other apps" };
        expect(
          screen.getByRole("switch", quiet).props.accessibilityState,
        ).toMatchObject({ checked: true });
        expect(screen.getByText(/pick Lite/)).toBeTruthy();
        expect(openQuietSettings).not.toHaveBeenCalled();
        await press("Start Zen");
        await button("Leave Zen");
        expect(openQuietSettings).toHaveBeenCalledTimes(1);
        // Refused: Zen goes on, and doesn't ask again.
        await press("Leave Zen");
        await press("Zen mode");
        await button("Leave Zen");
        expect(openQuietSettings).toHaveBeenCalledTimes(1);

        await act(async () => expoRouter.push("/settings/zen"));
        const allow = await screen.findByRole("button", {
          name: "Allow Do Not Disturb",
        });
        expect(
          screen.getByText(
            "Android has to allow Do Not Disturb. Pick Lite in the list.",
          ),
        ).toBeTruthy();
        await fireEvent.press(allow);
        expect(openQuietSettings).toHaveBeenCalledTimes(2);
        setQuiet.mockClear();
        await fireEvent.press(
          screen.getByRole("switch", { name: "Quiet other apps in Zen" }),
        );
        expect(saved()).toMatchObject({ quiet: false });
        expect(setQuiet).toHaveBeenLastCalledWith(false);
        expect(
          screen.queryByRole("button", { name: "Allow Do Not Disturb" }),
        ).toBeNull();
      } finally {
        quietAllowed.mockReturnValue(true);
      }
    });

    describe("someone who saw the sheet before it had Quiet other apps", () => {
      /** As 1.3 saved it. */
      const sawOldSheet = (every: boolean) =>
        mockKvStore.set(
          "zen",
          JSON.stringify({ keepScreenOn: false, every, started: true }),
        );
      const sheet = () => screen.queryByRole("button", { name: "Start Zen" });
      const launch = async () => {
        await cleanup();
        jest.useFakeTimers({ now: NOW });
        await renderRouter("./src/app", { initialUrl: "/workout" });
      };

      it("gets it once more on the next tap, with their choices", async () => {
        sawOldSheet(false);
        await open();
        await press("Zen mode");
        expect(
          screen.getByRole("switch", { name: "Keep screen on" }).props
            .accessibilityState,
        ).toMatchObject({ checked: false });
        await press("Start Zen");
        await button("Leave Zen");
        expect(sheet()).toBeNull();
        expect(saved()).toMatchObject({ keepScreenOn: false, every: false });
        await press("Leave Zen");
        await press("Zen mode");
        await button("Leave Zen");
        expect(sheet()).toBeNull();
      });

      it("gets it over a workout that opens in Zen, and stays in that workout", async () => {
        sawOldSheet(true);
        await launch();
        await button("Start Zen");
        expect(
          screen.getByRole("switch", { name: "Every workout" }).props
            .accessibilityState,
        ).toMatchObject({ checked: true });
        await press("Start Zen");
        expect(sheet()).toBeNull();
        expect(await button("Leave Zen")).toBeTruthy();
        expect(await button("Done")).toBeTruthy();
        expect(saved()).toMatchObject({ keepScreenOn: false, every: true });
        await launch();
        await button("Leave Zen");
        expect(sheet()).toBeNull();
      });

      it("isn't asked again after closing it over Zen", async () => {
        sawOldSheet(true);
        await launch();
        await button("Start Zen");
        await press("Close");
        expect(sheet()).toBeNull();
        expect(await button("Done")).toBeTruthy();
        expect(saved()).toMatchObject({ keepScreenOn: false, every: true });
        await launch();
        await button("Leave Zen");
        expect(sheet()).toBeNull();
      });

      it("doesn't get it where the phone can't quiet other apps", async () => {
        mockRestNotification.quietSupported.mockReturnValue(false);
        try {
          sawOldSheet(true);
          await launch();
          await button("Leave Zen");
          expect(sheet()).toBeNull();
          await press("Leave Zen");
          await press("Zen mode");
          await button("Leave Zen");
          expect(sheet()).toBeNull();
        } finally {
          mockRestNotification.quietSupported.mockReturnValue(true);
        }
      });
    });

    it("hides Quiet other apps where the phone can't", async () => {
      mockRestNotification.quietSupported.mockReturnValue(false);
      try {
        await open();
        await press("Zen mode");
        expect(screen.queryByText("Quiet other apps")).toBeNull();
        await act(async () => expoRouter.push("/settings/zen"));
        await screen.findByRole("switch", {
          name: "Open every workout in Zen",
        });
        expect(screen.queryByText("Quiet other apps")).toBeNull();
      } finally {
        mockRestNotification.quietSupported.mockReturnValue(true);
      }
    });

    it("quiets other apps only while Zen shows, and not with the switch off", async () => {
      const { setQuiet } = mockRestNotification;
      const last = () => setQuiet.mock.lastCall?.[0];
      await openZen();
      expect(last()).toBe(true);
      await press("Leave Zen");
      expect(isNormal()).toBe(true);
      expect(last()).toBe(false);
      await cleanup();
      used({ quiet: false });
      setQuiet.mockClear();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await button("Zen mode");
      await press("Zen mode");
      await button("Leave Zen");
      expect(setQuiet).not.toHaveBeenCalledWith(true);
    });

    it("logs a set, shows the rest with what to load, and holds the record until you leave", async () => {
      await openZen();
      const played = recordHaptics();
      await press("Done");
      expect(
        await screen.findByRole("timer", { name: /^Resting 1:(30|29)$/ }),
      ).toBeTruthy();
      expect(stored(SET_HEAVY)).toEqual({ g: 90_000, reps: 5, done: 1 });
      expect(played).toEqual(["success"]);
      expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
      expect(screen.getByText("95 kg × 5")).toBeTruthy();
      expect(screen.getByText("Add 2.5 kg each side")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      expect(level()).toBe(0);
      await tick(46_000);
      expect(level()).toBe(0.5);
      expect(screen.queryByText(/new PR/)).toBeNull();
      // Over: the screen is full and it's your turn, with how late you are.
      expect(screen.queryByText(/^Rest over/)).toBeNull();
      await tick(45_000);
      expect(screen.getByText(/^Rest over \+0:0\d$/)).toBeTruthy();
      expect(level()).toBe(1);
      expect(await button("Weight 95 kg")).toBeTruthy();
      expect(await button("Done")).toBeTruthy();
      await press("Leave Zen");
      expect(await screen.findByText(/new PR/)).toBeTruthy();
    });

    it("shows the rest's buttons for five seconds after a tap", async () => {
      await openZen();
      await press("Done");
      await button("Show the rest buttons");
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();
      await press("Show the rest buttons");
      await tick(4_000);
      const before = savedRest().endsAt;
      await press("15 seconds more");
      await waitFor(() => expect(savedRest().endsAt).toBe(before + 15_000));
      await press("15 seconds less");
      await tick(4_000);
      expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
      await tick(1_500);
      expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();

      await press("Show the rest buttons");
      await press("Skip rest");
      expect(await button("Done")).toBeTruthy();
      expect(level()).toBe(1);
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
    });

    it("doesn't log the next set with the second tap of a double tap on Skip", async () => {
      await openZen();
      await press("Done");
      await button("Show the rest buttons");
      await press("Show the rest buttons");
      await press("Skip rest");
      await press("Done");
      await tick(500);
      expect(stored(SET_EMPTY)).toMatchObject({ done: 0 });
      await press("Done");
      await waitFor(() => expect(stored(SET_EMPTY)).toMatchObject({ done: 1 }));
    });

    it("stops an alert that keeps ringing without logging the set", async () => {
      mockKvStore.set("restSettings", JSON.stringify({ keepRinging: true }));
      await openZen();
      const stop = () => screen.queryByRole("button", { name: "Stop ringing" });
      await press("Done");
      await button("Show the rest buttons");
      expect(stop()).toBeNull();
      const { endsAt } = savedRest();
      await tick(endsAt - Date.now() + 500);
      expect(await button("Done")).toBeTruthy();
      await press("Stop ringing");
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
      expect(stop()).toBeNull();
      expect(stored(SET_EMPTY)).toMatchObject({ done: 0 });
    });

    it("undoes the last set, and logs it again", async () => {
      await openZen();
      await press("Done");
      await button("Show the rest buttons");
      await press("Show the rest buttons");
      await tick(500);
      await press("Undo last set");
      expect(await button("Weight 90 kg")).toBeTruthy();
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
      expect(stored(SET_HEAVY)).toMatchObject({ done: 0 });
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(false));
      await tick(500);
      await press("Done");
      await waitFor(() => expect(stored(SET_HEAVY)).toMatchObject({ done: 1 }));
    });

    it("changes the weight and the reps in the deck's steps", async () => {
      await openZen();
      expect(screen.queryByRole("button", { name: "2.5 kg more" })).toBeNull();
      await press("Weight 90 kg");
      await press("2.5 kg more");
      expect(await button("Weight 92.5 kg")).toBeTruthy();
      await waitFor(() =>
        expect(stored(SET_HEAVY)).toMatchObject({ g: 92_500 }),
      );
      await press("Reps 5");
      expect(screen.queryByRole("button", { name: "2.5 kg more" })).toBeNull();
      await press("1 rep less");
      await waitFor(() => expect(stored(SET_HEAVY)).toMatchObject({ reps: 4 }));

      // Holding repeats, and saves once you let go.
      const more = await button("1 rep more");
      await fireEvent(more, "pressIn");
      await tick(1_000);
      expect(stored(SET_HEAVY)).toMatchObject({ reps: 4 });
      await fireEvent(more, "pressOut");
      await fireEvent.press(more);
      await waitFor(() => expect(stored(SET_HEAVY)).toMatchObject({ reps: 7 }));
      await press("Done");
      await waitFor(() =>
        expect(stored(SET_HEAVY)).toEqual({ g: 92_500, reps: 7, done: 1 }),
      );
    });

    it.each([
      ["weight", "weight_g", "Weight 90 kg", "2.5 kg more"],
      ["reps", "reps", "Reps 5", "1 rep more"],
    ])(
      "doesn't log the old %s while the new one fails to save",
      async (_, column, number, more) => {
        await openZen();
        await press(number);
        db().exec(
          `CREATE TRIGGER full BEFORE UPDATE OF ${column} ON sets WHEN NEW.${column} IS NOT OLD.${column} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
        );
        const step = await button(more);
        const done = await button("Done");
        // In one go, so the save is still on its way when Done comes.
        await act(async () => {
          for (const node of [step, done])
            node.props.onClick({ stopPropagation() {}, preventDefault() {} });
        });
        await waitFor(() =>
          expect(alertSpy).toHaveBeenCalledWith(
            "Couldn't save",
            expect.anything(),
          ),
        );
        // Time for the tick, but not for Home's pictures, which load the equipment.
        await tick(100);
        const before = { g: 90_000, reps: 5 };
        expect(stored(SET_HEAVY)).toEqual({ ...before, done: 0 });
        expect(await button(number)).toBeTruthy();
        db().exec("DROP TRIGGER full");
        await press("Done");
        await waitFor(() =>
          expect(stored(SET_HEAVY)).toEqual({ ...before, done: 1 }),
        );
      },
    );

    it("saves a step at once when you leave the app before the press has ended", async () => {
      await openZen();
      await press("Weight 90 kg");
      await fireEvent(await button("2.5 kg more"), "pressIn");
      expect(stored(SET_HEAVY)).toMatchObject({ g: 90_000 });
      await appState("background");
      await tick(50);
      expect(stored(SET_HEAVY)).toMatchObject({ g: 92_500 });
    });

    it("shows the reps for the weight you're stepping to before it's saved", async () => {
      const last = lastWeek();
      last.entries[0]?.sets.splice(
        0,
        2,
        set("0193c8a1-0000-7000-8000-0000000000b2", 0, 5, 7, 10_070),
        set("0193c8a1-0000-7000-8000-0000000000b3", 1, 5, 10, 10_065),
        set("0193c8a1-0000-7000-8000-0000000000b4", 2, 5, 7, 10_060),
      );
      const today = active();
      today.entries[0]?.sets.splice(
        0,
        3,
        set(SET_DONE, 0, 5, 10, 10),
        set(SET_HEAVY, 1, 5, 10, 5),
        set(SET_EMPTY, 2, null, null, null),
      );
      net.server.workouts = [last, today];
      await openZen();
      expect(await button("Reps 7")).toBeTruthy();
      await press("Weight 5 kg");
      const more = await button("2.5 kg more");
      await fireEvent(more, "pressIn");
      // Last time's 7 reps were for 5 kg.
      expect(await button("Weight 7.5 kg")).toBeTruthy();
      expect(await button("Reps 10")).toBeTruthy();
      expect(stored(SET_EMPTY)).toMatchObject({ g: null, reps: null });
      await fireEvent(more, "pressOut");
      await press("Done");
      await waitFor(() =>
        expect(stored(SET_EMPTY)).toEqual({ g: 7_500, reps: 10, done: 1 }),
      );
    });

    it("refuses a set without reps, like the deck", async () => {
      bench().sets = [set(SET_DONE, 0, 80, 5, 10)];
      await openZen();
      expect(screen.getByRole("header", { name: ROW_NAME })).toBeTruthy();
      expect(await button("No reps yet")).toBeTruthy();
      await press("Done");
      await waitFor(() =>
        expect(alertSpy).toHaveBeenLastCalledWith(
          "Add reps first",
          expect.anything(),
        ),
      );
      expect(stored(SET_ROW)).toMatchObject({ done: 0 });
    });

    it("goes straight to the next set with rests off", async () => {
      mockKvStore.set("restSettings", JSON.stringify({ on: false }));
      await openZen();
      await press("Done");
      expect(await button("Weight 95 kg")).toBeTruthy();
      expect(level()).toBe(1);
      expect(await button("Done")).toBeTruthy();
    });

    it("names the next exercise from the start of the rest, without a load for it", async () => {
      bench().sets = [
        set(SET_DONE, 0, 80, 5, 10),
        set(SET_HEAVY, 1, 90, 5, null),
      ];
      const rows = net.server.workouts[1]?.entries[1];
      if (!rows) throw new Error("no entry");
      rows.sets = [set(SET_ROW, 0, 60, 8, null)];
      await openZen();
      await press("Done");
      expect(
        await screen.findByRole("header", { name: ROW_NAME }),
      ).toBeTruthy();
      expect(screen.getByText("60 kg × 8")).toBeTruthy();
      expect(screen.queryByText(/each side/)).toBeNull();
    });

    it("runs a timed set, and empties the screen at its planned time", async () => {
      bench().exerciseId = exerciseId("Plank");
      bench().sets = [
        { ...set(SET_HEAVY, 0, null, null, null), durationS: 60 },
      ];
      await openZen();
      expect(screen.getByRole("timer", { name: "Time 1 minute" })).toBeTruthy();
      await press("Start");
      expect(screen.getByRole("timer", { name: "Starts in 5" })).toBeTruthy();
      await press("Cancel");
      await press("Start");
      await tick(4_000);
      expect(screen.getByRole("timer", { name: "Starts in 1" })).toBeTruthy();
      expect(level()).toBe(1);
      await tick(31_100);
      expect(screen.getByText("of 1:00")).toBeTruthy();
      expect(level()).toBe(0.5);
      // Leaving and coming back leaves it running.
      await press("Leave Zen");
      expect(await button("Stop")).toBeTruthy();
      await press("Zen mode");
      await tick(35_000);
      expect(screen.getByText("Past 1:00")).toBeTruthy();
      expect(level()).toBe(0);
      await press("Done");
      await waitFor(() =>
        expect(
          row("SELECT duration_s AS s FROM sets WHERE id = ?", SET_HEAVY),
        ).toEqual({ s: 65 }),
      );
      expect(
        await screen.findByRole("header", { name: ROW_NAME }),
      ).toBeTruthy();
    });

    it("comes back in the same rest after a restart", async () => {
      await openZen();
      await press("Done");
      await screen.findByRole("timer", { name: /^Resting/ });
      await waitFor(() => expect(mockKvStore.has("rest")).toBe(true));
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      expect(
        await screen.findByRole("timer", { name: /^Resting 1:2\d$/ }),
      ).toBeTruthy();
      expect(screen.getByLabelText("Set 3 of 3")).toBeTruthy();
    });

    it("goes to the normal screen with Android's back, in the same workout", async () => {
      await openZen();
      await act(async () => void DeviceEventEmitter.emit("hardwareBackPress"));
      expect(isNormal()).toBe(true);
      expect(saved().picked).toEqual({ workoutId: ACTIVE, on: false });
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
    });

    it("counts the sets at the end, and finishes the normal way", async () => {
      bench().sets = [
        set(SET_DONE, 0, 80, 5, 10),
        set(SET_HEAVY, 1, 90, 5, null),
        { ...set(SET_EMPTY, 2, 60, 5, null), type: "drop" },
      ];
      net.server.workouts[1]?.entries.pop();
      await openZen();
      await press("Done");
      // The drop comes next, without a rest.
      expect(await screen.findByLabelText("Set 2 of 2, drop 1")).toBeTruthy();
      await tick(500);
      await press("Done");
      expect(await screen.findByText("sets done")).toBeTruthy();
      expect(screen.getByText("2")).toBeTruthy();
      expect(screen.getByText("1 new record")).toBeTruthy();
      expect(level()).toBe(1);
      await press("Finish");
      const sheet = within(screen.getByTestId("finish-sheet"));
      await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
      await waitFor(() =>
        expect(
          row(
            "SELECT finished_at IS NOT NULL AS done FROM workouts WHERE id = ?",
            ACTIVE,
          ),
        ).toEqual({ done: 1 }),
      );
      await waitFor(() => expect(screen).toHavePathname(`/history/${ACTIVE}`));
    });

    it("does a split set one side at a time", async () => {
      bench().exerciseId = exerciseId("Dumbbell Bicep Curl");
      bench().sets = [SET_DONE, SET_HEAVY].map((id, i) => ({
        ...set(id, i, 20, 8, null),
        side: "left" as const,
        otherWeightG: 18_000,
        otherReps: 7,
        otherCompletedAt: null,
      }));
      net.server.workouts[1]?.entries.splice(1);
      const sides = (id: Uuid) =>
        row(
          `SELECT side, completed_at IS NOT NULL AS done, other_weight_g AS otherG,
             other_completed_at IS NOT NULL AS otherDone FROM sets WHERE id = ?`,
          id,
        );
      await openZen();
      expect(screen.getByText("Left side")).toBeTruthy();
      expect(await button("Weight 20 kg")).toBeTruthy();
      await press("Done");
      // The right side hasn't worked yet, so there's nothing to wait for.
      expect(await screen.findByText("Right side")).toBeTruthy();
      expect(sides(SET_DONE)).toMatchObject({ done: 1, otherDone: 0 });
      await press("Weight 18 kg");
      const plus = screen.getByRole("button", { name: /kg more$/ });
      await fireEvent(plus, "pressIn");
      await fireEvent(plus, "pressOut");
      await tick(500);
      await press("Done");
      await waitFor(() =>
        expect(sides(SET_DONE)).toMatchObject({ done: 1, otherDone: 1 }),
      );
      expect(sides(SET_DONE)?.["otherG"]).toBeGreaterThan(18_000);
      // Now the left side rests, and it's next.
      await button("Show the rest buttons");
      expect(screen.getByText("Left side")).toBeTruthy();
      expect(screen.getByLabelText("Set 2 of 2")).toBeTruthy();
      await press("Show the rest buttons");
      await tick(500);
      await press("Undo last set");
      expect(await screen.findByText("Right side")).toBeTruthy();
      expect(sides(SET_DONE)).toMatchObject({ done: 1, otherDone: 0 });
      expect(screen.getByLabelText("Set 1 of 2")).toBeTruthy();
    });

    it("sends a set it can't log to the normal screen, with that set open", async () => {
      bench().exerciseId = exerciseId("Running, Treadmill");
      await openZen();
      expect(screen.getByText("Zen can't log this set.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      await press("Normal screen");
      expect(isNormal()).toBe(true);
      expect(screen.getByLabelText("Set 2 of 3")).toBeTruthy();
    });

    it("opens every workout in Zen when Settings says so, unless you left it", async () => {
      await open();
      await act(async () => expoRouter.push("/settings/zen"));
      await fireEvent.press(
        await screen.findByRole("switch", {
          name: "Open every workout in Zen",
        }),
      );
      await fireEvent.press(
        screen.getByRole("switch", { name: "Keep screen on in Zen" }),
      );
      expect(saved()).toMatchObject({ every: true, keepScreenOn: false });
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await button("Leave Zen");
      expect(mockScreen.keptOn).toBe(false);
      await press("Leave Zen");
      await cleanup();
      await renderRouter("./src/app", { initialUrl: "/workout" });
      await screen.findByLabelText("Workout title");
    });

    it("keeps a workout that starts empty on the normal screen, also with exercises added", async () => {
      used({ every: true });
      const today = net.server.workouts[1];
      if (!today) throw new Error("no workout");
      const { entries } = today;
      net.server.workouts[1] = { ...today, entries: [] };
      jest.useFakeTimers({ now: NOW });
      await renderRouter("./src/app", { initialUrl: "/" });
      await act(async () => expoRouter.push("/workout"));
      await screen.findByText("Empty workout");
      expect(screen.queryByRole("button", { name: "Zen mode" })).toBeNull();
      net.server.next = [{ ...today, entries, updatedAt: ago(1) }];
      await net.changed();
      expect(await button("Zen mode")).toBeTruthy();
      expect(isNormal()).toBe(true);
    });

    it("reads in every theme, from the sheet to all sets done", async () => {
      bench().sets = [
        set(SET_DONE, 0, 80, 5, 10),
        set(SET_HEAVY, 1, 90, 5, null),
      ];
      const plank = net.server.workouts[1]?.entries[1];
      if (!plank) throw new Error("no entry");
      plank.exerciseId = exerciseId("Plank");
      plank.sets = [{ ...set(SET_ROW, 0, null, null, null), durationS: 60 }];
      mockKvStore.set("restSettings", JSON.stringify({ keepRinging: true }));
      await open(/ 1 of 3 sets done/);
      await press("Zen mode");
      await button("Start Zen");
      expect(await themeFaults()).toEqual([]);

      await press("Start Zen");
      await press(/^Weight /);
      await button("2.5 kg more");
      expect(await themeFaults()).toEqual([]);

      // Half the rest, so both copies of the text show, with the rest's buttons.
      await press("Done");
      await button("Show the rest buttons");
      await tick(46_000);
      await press("Show the rest buttons");
      expect(level()).toBeCloseTo(0.5, 1);
      expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
      expect(await themeFaults()).toEqual([]);

      await tick(45_000);
      await button("Stop ringing");
      expect(await themeFaults()).toEqual([]);

      await press("Start");
      await tick(35_100);
      expect(screen.getByText("of 1:00")).toBeTruthy();
      expect(await themeFaults()).toEqual([]);

      await press("Done");
      await screen.findByText(/^sets? done$/);
      expect(await themeFaults()).toEqual([]);
    });

    describe("the status bar's icons", () => {
      const insets = jest.mocked(SafeArea.useSafeAreaInsets);
      const none = { top: 0, bottom: 0, left: 0, right: 0 };
      /** From the last mounted StatusBar, which is the one that counts. */
      const icons = () =>
        (
          StatusBar as unknown as {
            _propsStack: { barStyle: { value: string } | null }[];
          }
        )._propsStack.findLast((entry) => entry.barStyle)?.barStyle?.value;

      // Half of it is 7.5% of the height, which the accent gets to in the last seven seconds of a rest.
      beforeEach(() => {
        const { height } = Dimensions.get("window");
        insets.mockReturnValue({ ...none, top: height * 0.15 });
      });
      afterEach(async () => {
        insets.mockReturnValue(none);
        await act(async () => changeAppearance(DEFAULT_APPEARANCE));
      });

      it("read on the accent, and on a screen opened over it", async () => {
        await openZen();
        // Lite's orange takes black, also in dark mode.
        expect(icons()).toBe("dark-content");
        await act(async () => changeAppearance({ mode: "dark" }));
        expect(icons()).toBe("dark-content");
        await act(async () =>
          changeAppearance({ mode: "light", light: "iris" }),
        );
        expect(icons()).toBe("light-content");
        await act(async () => expoRouter.push("/history"));
        await waitFor(() => expect(icons()).toBe("dark-content"));
        await act(async () => expoRouter.back());
        await waitFor(() => expect(icons()).toBe("light-content"));
      });

      it.each([
        [
          "just before the accent is up",
          "dark-content",
          () =>
            jest
              .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
              .mockResolvedValue(false),
        ],
        [
          "not before the last step with Remove animations",
          "light-content",
          () =>
            jest
              .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
              .mockResolvedValue(true),
        ],
        [
          "not before the end with a screen reader, which gets no accent",
          "light-content",
          () => {
            // With Remove animations on as well, the icons would wait anyway.
            jest
              .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
              .mockResolvedValue(false);
            jest
              .mocked(AccessibilityInfo.isScreenReaderEnabled)
              .mockResolvedValue(true);
          },
        ],
      ])("change in a rest %s", async (_, near, setUp) => {
        setUp();
        // The phone is in light mode, so this also needs the app's own mode.
        await act(async () => changeAppearance({ mode: "dark", dark: "iris" }));
        await openZen();
        expect(icons()).toBe("dark-content");
        await press("Done");
        await button("Show the rest buttons");
        await tick(46_000);
        expect(icons()).toBe("light-content");
        await tick(40_000);
        expect(icons()).toBe(near);
        await tick(5_000);
        expect(icons()).toBe("dark-content");
      });
    });

    describe("Android's own buttons", () => {
      const insets = jest.mocked(SafeArea.useSafeAreaInsets);
      const none = { top: 0, bottom: 0, left: 0, right: 0 };
      /** The strip's colour and whether the buttons are dark, as last sent to Android. */
      const bar = () => mockPaint.mock.calls.at(-1);
      const { lite, iris } = PALETTES;

      // Half of it is 7.5% of the height, which the accent gets to in the first seven seconds of a rest.
      beforeEach(() => {
        const { height } = Dimensions.get("window");
        insets.mockReturnValue({ ...none, bottom: height * 0.15 });
      });
      afterEach(async () => {
        insets.mockReturnValue(none);
        await act(async () => changeAppearance(DEFAULT_APPEARANCE));
      });

      it("fit the accent, and the screen once you leave Zen", async () => {
        await openZen();
        expect(bar()).toEqual([lite.light.accent, true]);
        await act(async () =>
          changeAppearance({ mode: "light", light: "iris" }),
        );
        expect(bar()).toEqual([iris.light.accent, false]);
        await press("Leave Zen");
        expect(bar()).toEqual([iris.light.surface, true]);
      });

      it("follow the accent up from the bottom in a rest", async () => {
        await act(async () => changeAppearance({ mode: "dark" }));
        await openZen();
        await press("Done");
        await button("Show the rest buttons");
        expect(bar()).toEqual([lite.dark.background, false]);
        await tick(15_000);
        expect(bar()).toEqual([lite.dark.accent, true]);
      });

      it("fit the deck, the docked bar, and the screen without it, in the app's mode and not the phone's", async () => {
        await open();
        // The phone is in light mode.
        await act(async () =>
          changeAppearance({ mode: "dark", nav: "material" }),
        );
        expect(bar()).toEqual([lite.dark.surface, false]);
        await act(async () => expoRouter.back());
        await waitFor(() => expect(bar()).toEqual([lite.dark.surface, false]));
        await act(async () => changeAppearance({ nav: "one-ui" }));
        expect(bar()).toEqual([lite.dark.background, false]);
        await act(async () => changeAppearance({ mode: "light" }));
        expect(bar()).toEqual([lite.light.background, true]);
      });

      it("fit the docked in-progress bar on a screen with no tabs, which turns accent when the rest is up", async () => {
        await act(async () =>
          changeAppearance({ mode: "light", light: "iris", nav: "material" }),
        );
        await openZen();
        await press("Done");
        await button("Show the rest buttons");
        await act(async () => expoRouter.push("/settings/appearance"));
        await waitFor(() => expect(bar()).toEqual([iris.light.surface, true]));
        await tick(91_000);
        expect(bar()).toEqual([iris.light.accent, false]);
        // Zen is still under this screen, and has its colour back once you return.
        await act(async () => expoRouter.back());
        await waitFor(() =>
          expect(screen.queryByTestId("workout-bar")).toBeNull(),
        );
        expect(bar()).toEqual([iris.light.accent, false]);
      });
    });

    it("covers the One UI bar, which is back once you leave the workout", async () => {
      const bar = () => screen.queryByTestId("floating-bar");
      await act(async () => changeAppearance({ nav: "one-ui" }));
      try {
        await openZen();
        expect(bar()).toBeNull();
        expect(screen.queryByTestId("workout-bar")).toBeNull();
        await press("Leave Zen");
        expect(isNormal()).toBe(true);
        expect(bar()).toBeNull();
        await act(async () => expoRouter.back());
        await waitFor(() => expect(bar()).toBeTruthy());
        expect(
          screen.getByRole("button", { name: "Back to workout" }),
        ).toBeTruthy();
        await press("Back to workout");
        await button("Zen mode");
        expect(bar()).toBeNull();
      } finally {
        await act(async () => changeAppearance(DEFAULT_APPEARANCE));
      }
    });

    it("gives a screen reader one copy, and leaves it the rest's buttons", async () => {
      jest
        .spyOn(AccessibilityInfo, "isScreenReaderEnabled")
        .mockResolvedValue(true);
      await openZen();
      await press("Done");
      await button("Show the rest buttons");
      expect(
        screen.queryByTestId("zen-accent", { includeHiddenElements: true }),
      ).toBeNull();
      await press("Show the rest buttons");
      await tick(20_000);
      expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
    });
  });

  describe("achievements after Finish", () => {
    /** `record` logs the 90 kg set first, which is your first record. */
    async function finish({ record = true } = {}) {
      const router = await open();
      if (record)
        await fireEvent.press(
          screen.getByRole("checkbox", { name: "Set 2 done" }),
        );
      await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
      const sheet = within(screen.getByTestId("finish-sheet"));
      await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
      await waitFor(() =>
        expect(router.getPathname()).toBe(`/history/${ACTIVE}`),
      );
      return router;
    }
    const seeWorkout = () =>
      screen.findByRole("button", { name: "See the workout" });
    const moment = () =>
      screen.queryByRole("button", { name: "See the workout" });
    const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
    const buzzes = () =>
      (
        require("expo-haptics") as { performAndroidHapticsAsync: jest.Mock }
      ).performAndroidHapticsAsync.mock.calls.filter(
        ([type]) => type === "Long_Press",
      ).length;
    const plate = () => screen.findByRole("button", { name: /^1 record\./ });

    it("shows the plate once with one buzz, then keeps it on the summary", async () => {
      const announce = jest.spyOn(
        AccessibilityInfo,
        "announceForAccessibility",
      );
      const before = buzzes();
      const router = await finish();
      const button = await seeWorkout();
      expect(screen.getByText("1 record")).toBeTruthy();
      expect(screen.getByText("10 is next")).toBeTruthy();
      expect(announce).toHaveBeenCalledWith("Reached today: 1 record");
      // The summary isn't under it for a screen reader to find.
      expect(screen.queryByText("vs last time")).toBeNull();
      expect(buzzes()).toBe(before + 1);

      await fireEvent.press(button);
      expect(await screen.findByText("vs last time")).toBeTruthy();
      expect(moment()).toBeNull();
      expect(screen.getByText("Reached today")).toBeTruthy();
      expect(await plate()).toBeTruthy();
      expect(buzzes()).toBe(before + 1);

      // Opened again later, the plate is there and the moment isn't.
      await fireEvent.press(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      await act(async () => expoRouter.push(`/history/${ACTIVE}`));
      expect(await screen.findByText("Reached here")).toBeTruthy();
      expect(moment()).toBeNull();
      expect(buzzes()).toBe(before + 1);

      await fireEvent.press(await plate());
      await waitFor(() =>
        expect(router.getPathname()).toBe("/achievements/records"),
      );
    });

    it("drops the plate in when motion is on, and buzzes when it lands", async () => {
      jest
        .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
        .mockResolvedValue(false);
      const timing = jest.spyOn(Animated, "timing");
      const before = buzzes();
      await finish();
      await seeWorkout();
      await wait(1_000);
      expect(timing.mock.calls.map(([, config]) => config.duration)).toContain(
        420,
      );
      expect(buzzes()).toBe(before + 1);
    });

    it("goes straight to the summary when nothing was reached", async () => {
      await finish({ record: false });
      expect(await screen.findByText("vs last time")).toBeTruthy();
      await wait(1_000);
      expect(moment()).toBeNull();
      expect(screen.queryByText("Reached today")).toBeNull();
    });

    it("shows everything a first workout reached on one screen", async () => {
      net.server.workouts = [active()];
      await finish({ record: false });
      const button = await seeWorkout();
      // The highest bench plate only, and it's the big one.
      expect(screen.getByText("80 kg bench press")).toBeTruthy();
      expect(screen.queryByText("60 kg bench press")).toBeNull();
      expect(screen.getByText("1 workout")).toBeTruthy();
      await fireEvent.press(button);
      expect(
        await screen.findByRole("button", { name: /^80 kg bench press/ }),
      ).toBeTruthy();
      expect(moment()).toBeNull();
    });

    it("closes the moment with Android's back, then goes home with the next one", async () => {
      const router = await finish();
      await seeWorkout();
      const back = () =>
        act(async () => void DeviceEventEmitter.emit("hardwareBackPress"));
      await back();
      expect(await screen.findByText("vs last time")).toBeTruthy();
      expect(router.getPathname()).toBe(`/history/${ACTIVE}`);
      await back();
      await waitFor(() => expect(router.getPathname()).toBe("/"));
    });

    it("doesn't keep the summary waiting for a slow read, and adds the plate when it comes", async () => {
      let release = () => {};
      mockReachedGate = new Promise((r) => {
        release = r;
      });
      await finish();
      await wait(700);
      expect(screen.getByText("vs last time")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
      await act(async () => release());
      expect(await plate()).toBeTruthy();
      expect(moment()).toBeNull();
    });

    it("shows the summary as usual when the read fails", async () => {
      mockReachedGate = Promise.reject(new Error("disk I/O error"));
      mockReachedGate.catch(() => {});
      await finish();
      expect(await screen.findByText("vs last time")).toBeTruthy();
      expect(moment()).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it("shows nothing before the first sync is done", async () => {
      const exec = () =>
        db().exec("UPDATE sync_meta SET first_sync_done = 0 WHERE id = 1");
      net.server.pushFails = "network";
      const router = await open();
      await fireEvent.press(
        screen.getByRole("checkbox", { name: "Set 2 done" }),
      );
      exec();
      await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
      const sheet = within(screen.getByTestId("finish-sheet"));
      await fireEvent.press(sheet.getByRole("button", { name: "Finish" }));
      await waitFor(() =>
        expect(router.getPathname()).toBe(`/history/${ACTIVE}`),
      );
      expect(await screen.findByText("vs last time")).toBeTruthy();
      await wait(1_000);
      expect(moment()).toBeNull();
      expect(screen.queryByText("Reached today")).toBeNull();
    });
  });

  it("discards the workout after confirming and goes back to Home", async () => {
    await open();
    // A title typed but never blurred goes with the workout, without an error.
    await fireEvent.changeText(
      screen.getByLabelText("Workout title"),
      "Typed, then discarded",
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Discard workout" }),
    );
    expect(askedOnSheet()).toEqual({
      title: "Discard workout?",
      message: "This deletes its 1 logged set for good.",
    });
    await answerSheet("Discard");
    expect(
      await screen.findByRole("button", { name: "Choose a workout" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("workout-bar")).toBeNull();
    expect(row("SELECT id FROM workouts WHERE id = ?", ACTIVE)).toBeUndefined();
    expect(alertSpy).not.toHaveBeenCalledWith(
      "Couldn't save",
      expect.anything(),
    );
  });
});
