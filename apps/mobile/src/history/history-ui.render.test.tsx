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
  type PullOwner,
  type PullResponse,
  type PullWorkout,
  type PushRequest,
  type PushResponse,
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
  AppState,
  Dimensions,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import * as safeArea from "react-native-safe-area-context";
import { people } from "@/stage/engine";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import { changeAppearance } from "@/ui/appearance";
import { contrast } from "@/ui/color-math";
import { answerSheet, askedOnSheet } from "@/ui/confirm-sheet.testing";
import { PALETTES } from "@/ui/palettes";
import * as tabRoom from "@/ui/tab-room";
import { DEFAULT_APPEARANCE } from "@/ui/themes";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
/** Reads wait for this when a test sets it. */
let mockReadGate: Promise<void> | null = null;

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => {
    if (!mockSqliteDb) throw new Error("test database not initialized");
    const { fakeExpoDatabase } = require("@/data/fake-expo-database");
    const fake = fakeExpoDatabase(mockSqliteDb);
    return {
      ...fake,
      getFirstAsync: async (sql: string, params: never[]) => {
        await mockReadGate;
        return fake.getFirstAsync(sql, params);
      },
      getAllAsync: async (sql: string, params: never[]) => {
        await mockReadGate;
        return fake.getAllAsync(sql, params);
      },
    };
  }),
}));

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockKvStore.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockKvStore.set(key, value);
    }),
    setItemSync: jest.fn((key: string, value: string) => {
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

// Wednesday, so a workout yesterday lands in this week's strip.
const NOW = Date.parse("2026-06-17T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const DAY_MIN = 24 * 60;

const SERVER_URL = "https://lite.example.test";
const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const MIRA: Uuid = "0193c8a1-0000-7000-8000-0000000000a1";
const JUN: Uuid = "0193c8a1-0000-7000-8000-0000000000a2";

const exerciseId = (name: string) => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise ${name}`);
  return e.id;
};
const BENCH_NAME = "Barbell Bench Press - Medium Grip";
const BENCH = exerciseId(BENCH_NAME);
const ROW = exerciseId("Bent Over Barbell Row");
const SQUAT = exerciseId("Barbell Squat");
const CURL = exerciseId("Barbell Curl");

let seq = 0x500;
const nextUuid = (): Uuid =>
  `0193c8a1-0000-7000-8000-${(seq++).toString(16).padStart(12, "0")}`;

/** A finished workout of yours `daysAgo` days back, one set per [exercise, kg, reps]. */
function finished(
  title: string,
  daysAgo: number,
  lifts: [Uuid, number, number][],
): PullWorkout {
  const start = daysAgo * DAY_MIN + 90;
  return {
    id: nextUuid(),
    ownerId: USER_ID,
    updatedAt: ago(start - 55),
    title,
    notes: null,
    startedAt: ago(start),
    finishedAt: ago(start - 55),
    routineId: null,
    source: "app",
    private: false,
    reactions: [],
    comments: [],
    entries: lifts.map(([exercise, kg, reps], i) => ({
      id: nextUuid(),
      exerciseId: exercise,
      position: i,
      supersetGroup: null,
      restSeconds: null,
      notes: null,
      sets: [
        {
          id: nextUuid(),
          position: 0,
          type: "normal",
          weightG: kg * 1000,
          reps,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: ago(start - 10 - i),
          prKinds: [],
        },
      ],
    })),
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
    { userId: MIRA, self: false, displayName: "Mira", friendsSince: null },
    { userId: JUN, self: false, displayName: "Jun", friendsSince: null },
  ];
  const server = {
    workouts: [] as PullWorkout[],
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
        // The first pull brings everything; later pulls bring nothing new.
        const first = url.searchParams.get("cursor") === null;
        const res: PullResponse = {
          serverTime: new Date(Date.now()).toISOString(),
          owners,
          profile: null,
          workouts: first ? server.workouts : [],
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

const topHeaderHidden = () =>
  screen.container
    .queryAll((n) => n.type === "RNSScreenStackHeaderConfig")
    .at(-1)?.props.hidden;

/** Opens a finished workout's menu. */
const openMenu = async () =>
  fireEvent.press(
    await screen.findByRole("button", { name: "Workout options" }),
  );

describe("home, history and progress", () => {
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
    mockReadGate = null;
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
      forgetGlFailure();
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

  async function open(url: string) {
    jest.useFakeTimers({ now: NOW });
    return renderRouter("./src/app", { initialUrl: url });
  }

  /** Four workouts: yesterday, three days ago, nine days ago and forty days ago. */
  function seedHistory() {
    const push = finished("Push", 1, [
      [BENCH, 100, 5],
      [CURL, 30, 10],
    ]);
    const pull = finished("Pull", 3, [[ROW, 70, 8]]);
    const legs = finished("Legs", 9, [[SQUAT, 120, 5]]);
    const old = finished("Old bench", 40, [[BENCH, 90, 5]]);
    net.server.workouts.push(push, pull, legs, old);
    const benchSet = push.entries[0]?.sets[0];
    if (!benchSet) throw new Error("fixture");
    push.reactions = [MIRA, JUN].map((ownerId, i) => ({
      id: nextUuid(),
      ownerId,
      updatedAt: ago(60 - i),
      setId: benchSet.id,
      emoji: i === 0 ? "👏" : "🔥",
    }));
    push.reactions.push({
      id: nextUuid(),
      ownerId: MIRA,
      updatedAt: ago(50),
      setId: null,
      emoji: "💪",
    });
    return { push, pull, legs, old, benchSet };
  }

  /** From a finished workout's first page to one of its exercises. */
  const turnTo = async (name: string) =>
    fireEvent.press(
      await screen.findByRole("button", {
        name: new RegExp(`^Show ${name}, \\d`),
      }),
    );

  it("shows this week, reactions and what came before on Home", async () => {
    const { push } = seedHistory();
    const router = await open("/");

    // Last week and this one.
    expect(await screen.findByText("2 weeks in a row")).toBeTruthy();
    expect(screen.getByLabelText("Wednesday 17, today")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Tuesday 16, trained" }),
    ).toBeTruthy();

    expect(
      screen.getByRole("button", { name: "Choose a workout" }),
    ).toBeTruthy();
    // The tab bar has Routines and Friends, so Home has no button for either.
    for (const name of ["Routines", "Friends"]) {
      expect(screen.getByRole("tab", { name })).toBeTruthy();
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    for (const name of ["June", /^Achievements/, "Exercises"])
      expect(screen.getByRole("button", { name })).toBeTruthy();

    // Three recent workouts, newest first; the oldest one waits in History.
    expect(screen.getByRole("button", { name: /^Push, / })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Pull, / })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Legs, / })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Old bench, / })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: /^Push, / }));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    expect(await screen.findByLabelText("Workout title")).toBeTruthy();
    await turnTo(BENCH_NAME);
    // Oldest first on the set itself.
    expect(
      screen.getByLabelText("Mira reacted 👏, Jun reacted 🔥"),
    ).toBeTruthy();
  });

  it("leaves a workout finished with no sets out of Home", async () => {
    seedHistory();
    net.server.workouts.push(finished("Empty", 0, []));
    await open("/");
    expect(await screen.findByRole("button", { name: /^Push, / })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Empty, / })).toBeNull();
    expect(screen.getByRole("button", { name: /^Legs, / })).toBeTruthy();
  });

  it("adds the month on Home to a workout from an earlier one", async () => {
    net.server.workouts.push(
      finished("Push", 1, [[BENCH, 100, 5]]),
      finished("May legs", 20, [[SQUAT, 120, 5]]),
    );
    await open("/");
    const may = await screen.findByRole("button", { name: /^May legs, / });
    expect(within(may).getByText("May")).toBeTruthy();
    const push = screen.getByRole("button", { name: /^Push, / });
    expect(within(push).queryByText("Jun")).toBeNull();
  });

  it("leaves the bottom inset under Start to the docked tab bar", async () => {
    await act(async () => changeAppearance({ nav: "material" }));
    jest
      .spyOn(safeArea, "useSafeAreaInsets")
      .mockReturnValue({ top: 0, right: 0, bottom: 34, left: 0 });
    await open("/");
    const start = await screen.findByRole("button", {
      name: "Choose a workout",
    });
    const padding = () =>
      StyleSheet.flatten(start.parent?.props.style).paddingBottom;
    expect(padding()).toBe(16);
    // The add-friend sheet shows home under it, without the tab bar.
    await act(() => expoRouter.push("/add-friend"));
    expect(padding()).toBe(50);
  });

  it("leaves exercises with nothing logged off a finished workout, unless they have a note", async () => {
    const push = finished("Push", 1, [
      [BENCH, 100, 5],
      [CURL, 30, 10],
      [ROW, 70, 8],
    ]);
    const [, curl, rowEntry] = push.entries;
    if (!curl || !rowEntry) throw new Error("fixture");
    curl.sets = [];
    rowEntry.sets = [];
    rowEntry.notes = "Skipped, sore back";
    net.server.workouts.push(push);
    await open(`/history/${push.id}`);
    expect(
      await screen.findByRole("button", {
        name: `Show ${BENCH_NAME}, 2 of 3`,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Barbell Curl")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Bent Over Barbell Row, Not done" }),
    ).toBeTruthy();
    expect(screen.getByText(/^1\sset in /)).toBeTruthy();
    await turnTo("Bent Over Barbell Row");
    expect(await screen.findByText("Skipped, sore back")).toBeTruthy();
  });

  it("names the others in a superset", async () => {
    const push = finished("Push", 1, [
      [BENCH, 100, 5],
      [CURL, 30, 10],
      [ROW, 70, 8],
    ]);
    for (const entry of push.entries.slice(0, 2)) entry.supersetGroup = 1;
    net.server.workouts.push(push);
    await open(`/history/${push.id}`);
    await turnTo(BENCH_NAME);
    expect(await screen.findByText("Superset with Barbell Curl")).toBeTruthy();
    await turnTo("Barbell Curl");
    expect(await screen.findByText(`Superset with ${BENCH_NAME}`)).toBeTruthy();
    await turnTo("Bent Over Barbell Row");
    await waitFor(() => expect(screen.queryByText(/^Superset/)).toBeNull());
  });

  it("turns from the whole workout to each exercise with a swipe or a tap, and back to comment", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);
    const shown = () =>
      screen
        .getAllByRole("button", { name: /^Show .*, \d of 3/ })
        .findIndex((b) => b.props.accessibilityState.selected);
    expect(
      await screen.findByRole("button", { name: "Add a note" }),
    ).toBeTruthy();
    expect(shown()).toBe(0);

    // The line of an exercise opens its page, where its sets are.
    // Its page is beside this one, where a screen reader doesn't find it yet.
    await fireEvent.press(
      screen.getByRole("button", { name: /^Barbell Curl, 30\skg/ }),
    );
    expect(shown()).toBe(2);
    expect(screen.getByText("30 kg × 10")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a note" })).toBeNull();

    // The way there passes the pages between, and stays on the one you chose.
    const { width } = Dimensions.get("window");
    const scrollTo = (x: number) =>
      fireEvent.scroll(screen.getByTestId("lift-pager"), {
        nativeEvent: { contentOffset: { x, y: 0 } },
      });
    for (const x of [0.1, 0.9, 1.4, 1.9, 2]) {
      await scrollTo(x * width);
      expect(shown()).toBe(2);
    }

    await scrollTo(width);
    expect(shown()).toBe(1);
    expect(screen.getByText("100 kg × 5")).toBeTruthy();

    // A finger that takes over on the way decides where it stops.
    await fireEvent.press(
      screen.getByRole("button", { name: /^Show the whole workout/ }),
    );
    await fireEvent(screen.getByTestId("lift-pager"), "scrollBeginDrag");
    await scrollTo(width);
    expect(shown()).toBe(1);

    // Also when it stops right on a page, and nothing scrolls after that.
    await fireEvent.press(
      screen.getByRole("button", { name: /^Show the whole workout/ }),
    );
    await scrollTo(width);
    await fireEvent(screen.getByTestId("lift-pager"), "scrollBeginDrag");
    expect(shown()).toBe(0);
    await fireEvent(screen.getByTestId("lift-pager"), "scrollEndDrag", {
      nativeEvent: { contentOffset: { x: width, y: 0 } },
    });
    expect(shown()).toBe(1);

    // Turning the phone moves it back to the same page, past the others.
    await fireEvent(screen.getByTestId("lift-pager"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width, height: 400 } },
    });
    await scrollTo(0);
    expect(shown()).toBe(1);

    // Comments are on the first page, so posting one turns back to it.
    await fireEvent.changeText(
      screen.getByLabelText("Add a comment"),
      "Felt light",
    );
    await fireEvent.press(screen.getByRole("button", { name: "Post comment" }));
    expect(await screen.findByText("Felt light")).toBeTruthy();
    expect(shown()).toBe(0);
  });

  it("hides an empty note behind a small button, and goes back to it when you leave the field blank", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);
    const add = { name: "Add a note" };
    await fireEvent.press(await screen.findByRole("button", add));
    const field = screen.getByLabelText("Workout notes");
    expect(field.props.autoFocus).toBe(true);
    await fireEvent(field, "focus");
    await fireEvent(field, "blur");
    expect(screen.queryByLabelText("Workout notes")).toBeNull();
    expect(screen.getByRole("button", add)).toBeTruthy();
  });

  it("draws a notes field as a box you can tap, in light and dark", async () => {
    const { push } = seedHistory();
    push.notes = "Felt strong";
    await open(`/history/${push.id}`);
    await screen.findByLabelText("Workout notes");
    for (const mode of ["light", "dark"] as const) {
      await act(async () => changeAppearance({ ...DEFAULT_APPEARANCE, mode }));
      const field = screen.getByLabelText("Workout notes");
      const style = StyleSheet.flatten(field.props.style);
      const { background, surface, secondary, text } = PALETTES.lite[mode];
      expect(style.borderLeftWidth).toBeUndefined();
      expect(style.borderRadius).toBe(8);
      expect(style.minHeight).toBeGreaterThanOrEqual(48);
      expect(style.paddingHorizontal).toBeGreaterThanOrEqual(12);
      expect(style.paddingVertical).toBeGreaterThanOrEqual(12);
      expect(style.backgroundColor).toBe(mode === "dark" ? secondary : surface);
      // Its edge shows on both grounds it sits on.
      expect(style.borderWidth).toBeGreaterThan(0);
      expect([background, surface]).not.toContain(style.borderColor);
      expect(
        contrast(field.props.placeholderTextColor, style.backgroundColor),
      ).toBeGreaterThanOrEqual(4.5);
      const edge = () =>
        StyleSheet.flatten(screen.getByLabelText("Workout notes").props.style)
          .borderColor;
      await fireEvent(field, "focus");
      expect(edge()).toBe(text);
      await fireEvent(field, "blur");
      expect(edge()).toBe(style.borderColor);
    }
  });

  it("says a link to no screen doesn't work, and goes home from it", async () => {
    const router = await open("/no/such/screen");
    expect(await screen.findByText("This link doesn't work")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Go to Home" }));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await screen.findByText("Load your first bar")).toBeTruthy();
  });

  it("leaves a workout finished with no sets out of History", async () => {
    seedHistory();
    net.server.workouts.push(finished("Empty", 0, []));
    await open("/history");
    expect(await screen.findByRole("button", { name: /Push, / })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Empty, / })).toBeNull();
    expect(screen.getByText("4 workouts")).toBeTruthy();
  });

  it("reads past this week's workouts with no sets", async () => {
    seedHistory();
    for (let i = 0; i < 16; i++)
      net.server.workouts.push(finished(`Empty ${i}`, 0, []));
    await open("/");
    expect(await screen.findByText("Earlier")).toBeTruthy();
  });

  it("keeps the way to older workouts when the newest ones have no sets", async () => {
    for (let i = 0; i < 16; i++)
      net.server.workouts.push(finished(`Empty ${i}`, 9, []));
    await open("/");
    expect(
      await screen.findByRole("button", { name: "All workouts" }),
    ).toBeTruthy();
    expect(screen.queryByText("Earlier")).toBeNull();
  });

  it("moves Home to the new day at midnight", async () => {
    const lateMs = new Date(NOW).setHours(23, 59, 0, 0);
    const today = (ms: number) =>
      new RegExp(` ${new Date(ms).getDate()}, today`);
    jest.useFakeTimers({ now: lateMs });
    await renderRouter("./src/app", { initialUrl: "/" });
    expect(await screen.findByLabelText(today(lateMs))).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(61_000));
    expect(screen.getByLabelText(today(lateMs + 61_000))).toBeTruthy();
  });

  it("opens all history from Home", async () => {
    seedHistory();
    const router = await open("/");
    await fireEvent.press(
      await screen.findByRole("button", { name: "All workouts" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/history"));
    expect(
      await screen.findByRole("button", { name: /Old bench, / }),
    ).toBeTruthy();
    expect(screen.getByText("4 workouts")).toBeTruthy();
  });

  it("shows an empty Home for a new account", async () => {
    await open("/");
    expect(await screen.findByText("Load your first bar")).toBeTruthy();
    for (const name of ["Make a routine", "Import from Hevy", "Exercises"])
      expect(screen.getByRole("button", { name })).toBeTruthy();
    // Mira and Jun are friends already.
    expect(
      screen.queryByRole("button", { name: "Invite a friend" }),
    ).toBeNull();
    // An empty week, month and collection lead nowhere yet.
    expect(screen.queryByText("This week")).toBeNull();
    for (const name of ["All workouts", "June", /^Achievements/])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("has every workout, in months and as a calendar, and finds old ones by name", async () => {
    for (let d = 1; d <= 60; d++)
      net.server.workouts.push(
        finished(d % 2 ? "Push" : "Pull", d, [
          [d % 2 ? BENCH : ROW, 100 - d, 5],
        ]),
      );
    await open("/history");
    expect(await screen.findByRole("header", { name: "June" })).toBeTruthy();
    // The lift that went up most, and the workout it's from.
    expect(
      await screen.findByRole("button", {
        name: new RegExp(
          `^${BENCH_NAME}, 99\\skg, 16\\skg up this month, Push, Tue 16`,
        ),
      }),
    ).toBeTruthy();
    expect(await screen.findByText("60 workouts")).toBeTruthy();

    const [calendar] = screen.getAllByRole("button", { name: "Show calendar" });
    if (calendar) await fireEvent.press(calendar);
    const day = { name: /^16, Push, New best$/ };
    await fireEvent.press(screen.getByRole("button", day));
    expect(screen.getByRole("button", { ...day, selected: true })).toBeTruthy();
    // That workout with its exercises, and no other.
    expect(
      await screen.findByRole("button", {
        name: new RegExp(`^${BENCH_NAME}, 99\\skg, Heaviest yet`),
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pull, Mon 15/ })).toBeNull();
    await fireEvent.press(screen.getByRole("button", day));
    expect(screen.getByRole("button", { name: /^Pull, Mon 15/ })).toBeTruthy();

    // Your own swipe turns the month, also right after it opens.
    const { width } = Dimensions.get("window");
    const scrollTo = (x: number) =>
      fireEvent.scroll(screen.getByTestId("month-pager"), {
        nativeEvent: { contentOffset: { x: x * width, y: 0 } },
      });
    await scrollTo(1);
    expect(screen.getByRole("header", { name: "May" })).toBeTruthy();
    await scrollTo(0);
    expect(screen.getByRole("header", { name: "June" })).toBeTruthy();

    const later = () =>
      screen.getByRole("button", { name: "Later month" }).props
        .accessibilityState?.disabled;
    expect(later()).toBe(true);
    await fireEvent.press(
      screen.getByRole("button", { name: "Earlier month" }),
    );
    expect(screen.getByRole("header", { name: "May" })).toBeTruthy();
    expect(later()).not.toBe(true);
    // The slide starts nearer the month you left, and doesn't go back to it.
    for (const x of [0.1, 0.6, 1]) {
      await scrollTo(x);
      expect(screen.getByRole("header", { name: "May" })).toBeTruthy();
    }

    await fireEvent.press(
      screen.getByRole("button", { name: "Show workouts" }),
    );
    await fireEvent.press(screen.getByRole("tab", { name: "Pull" }));
    expect(await screen.findByText("30 workouts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Push, / })).toBeNull();

    // Without that name there's no button to leave it, so it's all of them again.
    db().exec("UPDATE workouts SET title = 'Push' WHERE title = 'Pull'");
    await act(() => expoRouter.push("/"));
    await act(() => expoRouter.back());
    expect(await screen.findByText("60 workouts")).toBeTruthy();
  });

  it("says on the page that the workouts didn't load, and tries again from there", async () => {
    seedHistory();
    await open("/");
    await screen.findByRole("button", { name: /^Push, / });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec("ALTER TABLE workouts RENAME TO workouts_away");
    await act(() => expoRouter.push("/history"));
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("Couldn't load history")).toBeTruthy();
    db().exec("ALTER TABLE workouts_away RENAME TO workouts");
    await fireEvent.press(again);
    expect(await screen.findByText("4 workouts")).toBeTruthy();
  });

  it("says on the page that a workout didn't load, and tries again from there", async () => {
    const { push } = seedHistory();
    await open("/");
    await screen.findByRole("button", { name: /^Push, / });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
    // The preset's own mock keeps calls from earlier tests.
    announce.mockClear();
    db().exec("ALTER TABLE workouts RENAME TO workouts_away");
    await act(() => expoRouter.push(`/history/${push.id}`));
    expect(await screen.findByText("Couldn't load workout")).toBeTruthy();
    // Home, underneath, has alerts of its own.
    expect(alertSpy).not.toHaveBeenCalledWith(
      "Couldn't load workout",
      expect.anything(),
    );
    expect(announce.mock.calls).toEqual([["Couldn't load workout"]]);
    expect(warn).toHaveBeenCalledWith(
      "Couldn't load workout",
      expect.objectContaining({ message: expect.stringMatching(/workouts/) }),
    );

    // Still broken: it says so again.
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(announce).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Couldn't load workout")).toBeTruthy();

    db().exec("ALTER TABLE workouts_away RENAME TO workouts");
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Workout options" }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't load workout")).toBeNull();
    expect(alertSpy).not.toHaveBeenCalledWith(
      "Couldn't load workout",
      expect.anything(),
    );
  });

  it("says on Home that it didn't load, and tries again from there", async () => {
    await open("/no/such/screen");
    await screen.findByText("This link doesn't work");
    jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec("ALTER TABLE routine_folders RENAME TO routine_folders_away");
    await fireEvent.press(screen.getByRole("button", { name: "Go to Home" }));
    expect(await screen.findByText("Couldn't load home")).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
    db().exec("ALTER TABLE routine_folders_away RENAME TO routine_folders");
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Load your first bar")).toBeTruthy();
    expect(screen.queryByText("Couldn't load home")).toBeNull();
  });

  it("keeps the back arrow when the page after Finish doesn't load, also while it tries again", async () => {
    const { push } = seedHistory();
    await open("/");
    await screen.findByRole("button", { name: /^Push, / });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec("ALTER TABLE workouts RENAME TO workouts_away");
    await act(() => expoRouter.push(`/history/${push.id}?done=1`));
    expect(await screen.findByText("Couldn't load workout")).toBeTruthy();
    expect(topHeaderHidden()).toBe(false);

    db().exec("ALTER TABLE workouts_away RENAME TO workouts");
    let release = () => {};
    mockReadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByText("Couldn't load workout")).toBeNull();
    expect(topHeaderHidden()).toBe(false);
    mockReadGate = null;
    await act(async () => release());
    expect(await screen.findByRole("button", { name: "Done" })).toBeTruthy();
    expect(topHeaderHidden()).toBe(true);
  });

  it("says that old help didn't load, and tries again from there", async () => {
    seedHistory();
    await open("/");
    await screen.findByRole("button", { name: /^Push, / });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec("ALTER TABLE sets RENAME TO sets_away");
    await act(() => expoRouter.push(`/exercises/old-help?id=${BENCH}`));
    expect(await screen.findByText("Couldn't load your sets")).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalledWith(
      "Couldn't load your sets",
      expect.anything(),
    );
    db().exec("ALTER TABLE sets_away RENAME TO sets");
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(BENCH_NAME)).toBeTruthy();
    expect(screen.queryByText("Couldn't load your sets")).toBeNull();
  });

  it("offers a way back from an achievement that doesn't exist", async () => {
    const router = await open("/achievements/nope");
    expect(await screen.findByText("Nothing to show here")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "Back to achievements" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/achievements"));
  });

  it("keeps a workout on screen when a later read fails, and alerts", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);
    await screen.findByRole("button", { name: "Workout options" });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await act(() => expoRouter.push("/no/such/screen"));
    db().exec("ALTER TABLE workouts RENAME TO workouts_away");
    await act(() => expoRouter.back());
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Couldn't load workout",
        "Leave this screen and come back to try again.",
      ),
    );
    expect(
      screen.getByRole("button", { name: "Workout options" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("keeps the alert for a section that can't load", async () => {
    seedHistory();
    await open("/");
    await screen.findByRole("button", { name: /^Push, / });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec("ALTER TABLE sets RENAME TO sets_away");
    await act(() => expoRouter.push(`/exercises/${BENCH}`));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Couldn't load progress",
        "Leave this screen and come back to try again.",
      ),
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says nothing changed when a delete fails, and keeps the workout", async () => {
    const { push } = seedHistory();
    const router = await open(`/history/${push.id}`);
    await openMenu();
    await fireEvent.press(
      screen.getByRole("button", { name: "Delete workout" }),
    );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    db().exec(
      "CREATE TRIGGER full BEFORE DELETE ON workouts BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await answerSheet("Delete");
    await waitFor(() =>
      expect(alertSpy).toHaveBeenLastCalledWith(
        "Couldn't delete workout",
        "Nothing changed. Try again.",
      ),
    );
    expect(warn).toHaveBeenCalledWith(
      "Couldn't delete workout",
      expect.objectContaining({ message: expect.stringMatching(/disk full/) }),
    );
    expect(router.getPathname()).toBe(`/history/${push.id}`);
    expect(
      db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
    ).toBeTruthy();
  });

  it("takes a volume record from a later workout when an earlier one counts both sides", async () => {
    const { push } = seedHistory();
    const old = net.server.workouts.find((w) => w.title === "Old bench");
    if (!old) throw new Error("fixture");
    const router = await open(`/history/${push.id}`);
    await turnTo(BENCH_NAME);
    expect(
      await screen.findByText(/^Most in one set 500\skg, was 450\skg$/),
    ).toBeTruthy();

    // 90 × 5 × 2 is 900 kg, more than the later 500.
    await act(() => expoRouter.push(`/history/${old.id}`));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${old.id}`),
    );
    await turnTo(BENCH_NAME);
    await fireEvent(
      await screen.findByRole("button", {
        name: `${BENCH_NAME}, volume counts once`,
      }),
      "longPress",
    );
    await turnTo("the whole workout");
    expect(await screen.findByText(/^900\skg$/)).toBeTruthy();

    await act(() => expoRouter.back());
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    await waitFor(() =>
      expect(screen.queryByText(/^Most in one set/)).toBeNull(),
    );
    expect(screen.getByText(/^Heaviest yet, was 90\skg$/)).toBeTruthy();
  });

  it("counts both sides in a finished workout, and shows the new volume and records", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);
    const sides = () =>
      db()
        .prepare("SELECT sides FROM exercise_entries WHERE id = ?")
        .get(push.entries[0]?.id ?? "");

    // 100 × 5 + 30 × 10.
    expect(await screen.findByText(/^800\skg$/)).toBeTruthy();
    await turnTo(BENCH_NAME);
    await fireEvent.press(
      screen.getByRole("button", { name: `${BENCH_NAME}, volume counts once` }),
    );
    await fireEvent.press(
      await screen.findByRole("radio", {
        name: "Both sides, 100 × 5 × 2 is 1,000 kg",
      }),
    );
    await waitFor(() => expect(sides()).toEqual({ sides: 2 }));
    // The set itself still says what was lifted, and the record counts both sides.
    expect(screen.getByText("100 kg × 5")).toBeTruthy();
    expect(
      await screen.findByText(/^Most in one set 1,000\skg, was 450\skg$/),
    ).toBeTruthy();
    await turnTo("the whole workout");
    expect(await screen.findByText(/^1,300\skg$/)).toBeTruthy();
    await turnTo(BENCH_NAME);

    await fireEvent(
      screen.getByRole("button", {
        name: `${BENCH_NAME}, volume counts both sides`,
      }),
      "longPress",
    );
    await turnTo("the whole workout");
    expect(await screen.findByText(/^800\skg$/)).toBeTruthy();
    expect(sides()).toEqual({ sides: null });
  });

  it("edits a finished workout's title and notes, compares it with the last one of that title, and shows PRs and reactions", async () => {
    const { push, old } = seedHistory();
    old.title = "Push day";
    await open(`/history/${push.id}`);

    const title = await screen.findByLabelText("Workout title");
    // Pull came before it, but says nothing about a Push.
    expect(screen.queryByText(/last time$/)).toBeNull();
    await fireEvent.changeText(title, "Push day");
    await fireEvent(title, "blur");
    await waitFor(() =>
      expect(
        db().prepare("SELECT title FROM workouts WHERE id = ?").get(push.id),
      ).toEqual({ title: "Push day" }),
    );

    await fireEvent.press(screen.getByRole("button", { name: "Add a note" }));
    const notes = screen.getByLabelText("Workout notes");
    await fireEvent.changeText(notes, "  Felt strong  ");
    await fireEvent(notes, "blur");
    await waitFor(() =>
      expect(
        db().prepare("SELECT notes FROM workouts WHERE id = ?").get(push.id),
      ).toEqual({ notes: "Felt strong" }),
    );

    // The reaction to the whole workout sits under its numbers.
    expect(screen.getByLabelText("Mira reacted 💪")).toBeTruthy();
    expect(
      await screen.findByRole("button", {
        name: /^350\skg more than last time\. .*, 10 more reps, 1 more set$/,
      }),
    ).toBeTruthy();
    // Bench beat the old 90 kg session, so its line says so and its set holds the record.
    expect(
      screen.getByRole("button", {
        name: new RegExp(
          `^${BENCH_NAME}, 100\\skg, Heaviest yet, was 90\\skg$`,
        ),
      }),
    ).toBeTruthy();
    await turnTo(BENCH_NAME);
    expect(await screen.findByText("100 kg × 5")).toBeTruthy();
    expect(
      screen.getByLabelText("Mira reacted 👏, Jun reacted 🔥"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Set 1, new best")).toBeTruthy();
    expect(screen.getByText(/^Heaviest yet, was 90\skg$/)).toBeTruthy();
    expect(
      screen.getByText(/^Estimated max 116.5\skg, was 105\skg$/),
    ).toBeTruthy();
  });

  it("saves your own workout as a routine", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);
    // Renamed with the keyboard still up: the routine takes the new name, and the title saves.
    await fireEvent.changeText(
      await screen.findByLabelText("Workout title"),
      "Push A",
    );
    await openMenu();
    let release = () => {};
    mockReadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await fireEvent.press(
      screen.getByRole("button", { name: "Save as routine" }),
    );
    const options = () =>
      screen.getByRole("button", { name: "Workout options" }).props
        .accessibilityState?.disabled;
    // Or you could delete it while it saves.
    expect(options()).toBe(true);
    mockReadGate = null;
    await act(async () => release());
    await waitFor(() => expect(options()).toBe(false));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Saved as routine",
        expect.stringContaining(
          '"Push A" is in your routines with 2 exercises',
        ),
      ),
    );
    expect(
      db().prepare("SELECT name FROM routines WHERE owner_id = ?").all(USER_ID),
    ).toEqual([{ name: "Push A" }]);
    expect(
      db().prepare("SELECT title FROM workouts WHERE id = ?").get(push.id),
    ).toEqual({ title: "Push A" });
  });

  it("opens the menu under the header, or under its own button after Finish", async () => {
    const { push } = seedHistory();
    const measure = jest
      .spyOn(
        View.prototype as unknown as {
          measureInWindow: (done: (...box: number[]) => void) => void;
        },
        "measureInWindow",
      )
      .mockImplementation((done) => done(300, 200, 48, 48));
    const top = () =>
      StyleSheet.flatten(screen.getByTestId("popover").props.style).top;
    await open(`/history/${push.id}`);
    await openMenu();
    // It can't measure a button in the phone's own header.
    expect(measure).not.toHaveBeenCalled();
    // The header is 56 here.
    expect(top()).toBe(60);
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    // The browser can measure the page, which starts under the header.
    const { OS } = Platform;
    Platform.OS = "web";
    try {
      await openMenu();
      expect(top()).toBe(204);
      await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    } finally {
      Platform.OS = OS;
    }
    await act(() => expoRouter.push(`/history/${push.id}?done=1`));
    await screen.findByRole("button", { name: "Done" });
    await fireEvent.press(
      screen
        .getAllByRole("button", { name: "Workout options" })
        .at(-1) as never,
    );
    expect(top()).toBe(252);
  });

  it("has no routine to save from a workout without a logged set", async () => {
    const { push } = seedHistory();
    await open("/");
    await screen.findByRole("button", { name: /^Push, / });
    db()
      .prepare(
        "UPDATE sets SET completed_at = NULL WHERE entry_id IN (SELECT id FROM exercise_entries WHERE workout_id = ?)",
      )
      .run(push.id);
    await act(() => expoRouter.push(`/history/${push.id}`));
    await openMenu();
    expect(screen.getByRole("button", { name: "Delete workout" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Save as routine" }),
    ).toBeNull();
  });

  it("hides a workout from friends in its menu, marks it, and shares it again", async () => {
    const { push } = seedHistory();
    await open("/history");
    await fireEvent.press(
      await screen.findByRole("button", { name: /Push, / }),
    );
    await openMenu();
    expect(screen.queryByText("Only you can see this")).toBeNull();
    await fireEvent.press(screen.getByRole("tab", { name: "Only me" }));
    expect(await screen.findByText("Only you can see this")).toBeTruthy();
    const isPrivate = () =>
      db().prepare("SELECT private FROM workouts WHERE id = ?").get(push.id);
    expect(isPrivate()).toEqual({ private: 1 });

    // The menu stays open and shows it, and the list says it too.
    expect(
      screen.getByRole("tab", { name: "Only me", selected: true }),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("tab", { name: "Only me" })).toBeNull();
    await act(async () => expoRouter.back());
    expect(
      await screen.findByRole("button", {
        name: /Push, .*only you can see it$/,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Pull, .*only you can see it$/ }),
    ).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: /Push, / }));
    await fireEvent.press(
      await screen.findByRole("button", { name: "Share with friends" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Only you can see this")).toBeNull(),
    );
    expect(isPrivate()).toEqual({ private: 0 });
  });

  it("shows comments on your workout, deletes a friend's, and takes no new ones while it's private", async () => {
    // What the floating workout card covers, which the comment box takes care of while it shows.
    jest
      .spyOn(tabRoom, "useListEnd")
      .mockImplementation((padding) => ({ paddingBottom: padding + 300 }));
    const clearsCard = () =>
      screen.container.queryAll(
        (n) =>
          StyleSheet.flatten(n.props.contentContainerStyle)?.paddingBottom ===
          24 + 300,
      ).length > 0;
    const { push } = seedHistory();
    push.comments = [
      { ownerId: JUN, text: "Dinner is on you." },
      { ownerId: USER_ID, text: "Deal." },
    ].map((c, i) => ({ id: nextUuid(), createdAt: ago(90 - i), ...c }));
    await open("/history");
    await fireEvent.press(
      await screen.findByRole("button", {
        name: /Push, .*, 3 reactions, 2 comments/,
      }),
    );
    expect(
      await screen.findByRole("button", { name: "You, 1 h: Deal." }),
    ).toBeTruthy();

    expect(clearsCard()).toBe(false);

    // One you post scrolls into view.
    await fireEvent.changeText(
      screen.getByLabelText("Add a comment"),
      "Tomorrow?",
    );
    await fireEvent.press(screen.getByRole("button", { name: "Post comment" }));
    const mine = await screen.findByRole("button", {
      name: /^You, .*: Tomorrow\?$/,
    });
    const list = ScrollView.prototype as unknown as Record<string, jest.Mock>;
    const row = View.prototype as unknown as Record<string, jest.Mock>;
    list.getInnerViewRef?.mockReturnValue({});
    row.measureLayout?.mockImplementation((_list, done) =>
      (done as (x: number, y: number) => void)(0, 900),
    );
    await fireEvent(mine, "layout");
    expect(list.scrollTo).toHaveBeenLastCalledWith({ y: 884 });

    // It's your workout, so you can delete anyone's.
    const juns = "Jun, 1 h: Dinner is on you.";
    await fireEvent.press(screen.getByRole("button", { name: juns }));
    await fireEvent.press(
      screen.getByRole("button", { name: "Delete comment" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: juns })).toBeNull(),
    );

    await openMenu();
    await fireEvent.press(screen.getByRole("tab", { name: "Only me" }));
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(
      await screen.findByText("No new comments while it's private."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "You, 1 h: Deal." }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
    expect(clearsCard()).toBe(true);
  });

  it("deletes a workout after confirming and goes back", async () => {
    const { push } = seedHistory();
    const router = await open("/history");
    await fireEvent.press(
      await screen.findByRole("button", { name: /Push, / }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    await openMenu();
    await fireEvent.press(
      screen.getByRole("button", { name: "Delete workout" }),
    );
    expect(askedOnSheet()).toEqual({
      title: "Delete workout?",
      message: "This deletes its 2 sets for good and updates your PRs.",
    });
    await answerSheet("Delete");
    await waitFor(() => expect(router.getPathname()).toBe("/history"));
    expect(
      db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
    ).toBeUndefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Push, / })).toBeNull(),
    );
    expect(screen.getByText("3 workouts")).toBeTruthy();
  });

  it("shows the gone card after a delete that landed while another screen was open", async () => {
    const { push } = seedHistory();
    const router = await open(`/history/${push.id}`);
    await openMenu();
    await fireEvent.press(
      screen.getByRole("button", { name: "Delete workout" }),
    );
    // The user opens an exercise before the delete lands.
    const yes = within(screen.getByTestId("confirm-sheet")).getByRole(
      "button",
      { name: "Delete" },
    );
    await act(async () => {
      yes.props.onClick({ nativeEvent: {} });
      expoRouter.push(`/exercises/${BENCH}`);
    });
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/exercises/${BENCH}`),
    );
    await waitFor(() =>
      expect(
        db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
      ).toBeUndefined(),
    );
    expect(router.getPathname()).toBe(`/exercises/${BENCH}`);
    await act(async () => {
      expoRouter.back();
    });
    expect(await screen.findByText("This workout is gone")).toBeTruthy();
  });

  it("charts an exercise's progress with all-time bests and range tabs", async () => {
    seedHistory();
    await open(`/exercises/${BENCH}`);

    expect(await screen.findByText("Progress")).toBeTruthy();
    expect(screen.getByLabelText("Best estimated max: 116.5 kg")).toBeTruthy();
    expect(screen.getByLabelText("Best weight: 100 kg")).toBeTruthy();
    expect(screen.getByLabelText("Best set volume: 500 kg")).toBeTruthy();
    expect(screen.getByLabelText("Sessions: 2")).toBeTruthy();

    // Six months holds both bench sessions.
    expect(screen.getByRole("tab", { name: "6M" })).toBeTruthy();
    expect(
      screen.getByLabelText(
        "Estimated max chart, 2 sessions, from 105 kg to 116.5 kg",
      ),
    ).toBeTruthy();

    await fireEvent.press(screen.getByRole("tab", { name: "Weight" }));
    expect(
      await screen.findByLabelText(
        "Weight chart, 2 sessions, from 90 kg to 100 kg",
      ),
    ).toBeTruthy();

    await fireEvent.press(screen.getByRole("tab", { name: "All" }));
    expect(
      await screen.findByLabelText(/^Weight chart, 2 sessions/),
    ).toBeTruthy();
  });

  describe("you in 3D", () => {
    /** The one person on the stage, and the muscles lit up on them. */
    const watchStage = () => {
      const setScene = jest.spyOn(people, "setScene");
      return () => {
        const f = setScene.mock.lastCall?.[0].figures[0];
        return {
          move: f?.move,
          motion: f?.motion,
          bright: MUSCLES.filter((_, i) => (f?.heat?.[i] ?? 0) > 0.5),
        };
      };
    };
    const idOf = (name: string) => {
      const e = LIBRARY_EXERCISES.find((x) => x.name === name);
      if (!e) throw new Error(name);
      return e.id;
    };

    it("stands on a finished workout with the muscles it lists lit up", async () => {
      const you = watchStage();
      const { push } = seedHistory();
      await open(`/history/${push.id}`);
      const panel = await screen.findByTestId("worked-figure");
      expect(panel).toBeTruthy();
      const { bright, ...pose } = you();
      expect(pose).toEqual({ move: "idle", motion: "still" });
      expect(bright.length).toBeGreaterThan(0);
      // In words too, for who can't see the colour.
      expect(screen.getByText(/^Chest, /)).toBeTruthy();
      // On the exercise's page you do it.
      await turnTo(BENCH_NAME);
      await waitFor(() => expect(you().move).toBe("bench"));
    });

    it("shows how an exercise goes, or only its muscles when the name doesn't say", async () => {
      const you = watchStage();
      await open(`/exercises/${BENCH}`);
      const panel = await screen.findByTestId("exercise-figure");
      expect(within(panel).getByText("Chest")).toBeTruthy();
      expect(you()).toEqual({
        move: "bench",
        motion: "reps",
        bright: ["chest"],
      });
      await act(async () =>
        expoRouter.replace(`/exercises/${idOf("90/90 Hamstring")}`),
      );
      await waitFor(() =>
        expect(you()).toEqual({
          move: "idle",
          motion: "still",
          bright: ["hamstrings"],
        }),
      );
    });

    it("leaves the words when 3D doesn't work", async () => {
      jest.spyOn(console, "warn").mockImplementation(() => {});
      await act(async () => glFailed(new Error("no GL")));
      const { push } = seedHistory();
      await open(`/history/${push.id}`);
      expect(await screen.findByText(/Chest/)).toBeTruthy();
      expect(screen.queryByTestId("worked-figure")).toBeNull();
      await act(async () => expoRouter.push(`/exercises/${BENCH}`));
      expect(await screen.findByText("Secondary")).toBeTruthy();
      expect(screen.queryByTestId("exercise-figure")).toBeNull();
    });
  });

  /** One set per finished workout: how many days ago, seconds, and metres for a run. */
  function seedTimes(
    exercise: string,
    sets: [daysAgo: number, durationS: number, distanceM?: number][],
  ) {
    net.server.workouts.push(
      ...sets.map(([daysAgo, durationS, distanceM = null], i) => {
        const w = finished(`Timed ${i}`, daysAgo, [[exercise, 0, 0]]);
        const only = w.entries[0]?.sets[0];
        if (!only) throw new Error("fixture");
        Object.assign(only, {
          weightG: null,
          reps: null,
          durationS,
          distanceM,
        });
        return w;
      }),
    );
  }

  it("shows the all-time best time for a timed exercise, whatever the range", async () => {
    const plank = exerciseId("Plank");
    seedTimes(plank, [
      [1, 72],
      [400, 95],
    ]);
    await open(`/exercises/${plank}`);
    expect(await screen.findByLabelText("Best time: 1:35")).toBeTruthy();
    expect(screen.getByLabelText("Sessions: 2")).toBeTruthy();
    await fireEvent.press(screen.getByRole("tab", { name: "All" }));
    expect(
      await screen.findByLabelText(/^Time chart, 2 sessions/),
    ).toBeTruthy();
    // Under the chart, a day in another year says which.
    expect(screen.getByText(/^\d+ [A-Z][a-z]{2} \d{4}$/)).toBeTruthy();
    expect(screen.getByLabelText("Best time: 1:35")).toBeTruthy();
  });

  it("shows no best time for a run, even with no runs in the range", async () => {
    const run = LIBRARY_EXERCISES.find((e) => e.kind === "distanceDuration");
    if (!run) throw new Error("fixture");
    seedTimes(run.id, [[400, 1500, 5000]]);
    await open(`/exercises/${run.id}`);
    expect(await screen.findByLabelText("Sessions: 1")).toBeTruthy();
    expect(screen.queryByLabelText(/^Best time/)).toBeNull();
  });

  it("shows an empty progress card for an exercise you haven't logged", async () => {
    seedHistory();
    const unlogged = LIBRARY_EXERCISES.find(
      (e) => ![BENCH, ROW, SQUAT, CURL].includes(e.id),
    );
    if (!unlogged) throw new Error("fixture");
    await open(`/exercises/${unlogged.id}`);
    expect(await screen.findByText("No sessions yet")).toBeTruthy();
  });
});
