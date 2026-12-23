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
  type PullWorkout,
  type PushRequest,
  type PushResponse,
  type Uuid,
} from "@lite/core";
import {
  act,
  cleanup,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { AccessibilityInfo, Alert, AppState } from "react-native";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
const mockRestNotification = {
  show: jest.fn(),
  hide: jest.fn(),
};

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
  ImpactFeedbackStyle: {
    Light: "Light",
    Medium: "Medium",
    Heavy: "Heavy",
  },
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

jest.mock("expo", () => {
  const actual = jest.requireActual<typeof import("expo")>("expo");
  return {
    ...actual,
    requireOptionalNativeModule: jest.fn((moduleName: string) =>
      moduleName === "RestNotification"
        ? mockRestNotification
        : actual.requireOptionalNativeModule(moduleName),
    ),
  };
});

const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const SERVER_URL = "https://lite.example.test";
const MIRA: Uuid = "0193c8a1-0000-7000-8000-00000000f001";
const JUN: Uuid = "0193c8a1-0000-7000-8000-00000000f002";

/** What a pull brings once two friends are added: Mira mid leg day, Jun resting. */
function friendRows(): Pick<PullResponse, "owners" | "workouts"> {
  const squat = LIBRARY_EXERCISES.find((e) => e.name === "Barbell Squat");
  if (!squat) throw new Error("exercise library has no Barbell Squat");
  const ago = (min: number) =>
    new Date(Date.now() - min * 60_000).toISOString();
  const workout: PullWorkout = {
    id: "0193c8a1-0000-7000-8000-00000000f010",
    ownerId: MIRA,
    updatedAt: ago(1),
    title: "Leg day",
    notes: null,
    startedAt: ago(24),
    finishedAt: null,
    routineId: null,
    source: "app",
    entries: [
      {
        id: "0193c8a1-0000-7000-8000-00000000f011",
        exerciseId: squat.id,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [
          {
            id: "0193c8a1-0000-7000-8000-00000000f012",
            position: 0,
            type: "normal",
            weightG: 90_000,
            reps: 5,
            durationS: null,
            distanceM: null,
            rpe: null,
            completedAt: ago(1),
            prKinds: [],
          },
        ],
      },
    ],
  };
  return {
    owners: [
      {
        userId: MIRA,
        self: false,
        displayName: "Mira",
        friendsSince: ago(9_000),
      },
      {
        userId: JUN,
        self: false,
        displayName: "Jun",
        friendsSince: ago(9_000),
      },
    ],
    workouts: [workout],
  };
}

interface FakeSocketInstance extends LiveSocket {
  url: string;
  headers: Record<string, string>;
  closed: boolean;
}

function installFakeNetwork() {
  let rev = 0;
  let displayName = "alex";
  let friends: ReturnType<typeof friendRows> = { owners: [], workouts: [] };
  const sockets: FakeSocketInstance[] = [];
  const unhandledRequests: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;

  const jsonResponse = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });

  const fetchMock = jest.fn(
    async (input: string, init?: { method?: string; body?: string }) => {
      const url = new URL(input);
      if (url.origin !== SERVER_URL) {
        const message = `Unexpected fetch origin in render test: ${input}`;
        unhandledRequests.push(message);
        throw new Error(message);
      }
      if (url.pathname === "/v1/meta") {
        return jsonResponse(200, {
          version: "test",
          commit: "test",
          protocolVersion: PROTOCOL_VERSION,
          minProtocolVersion: PROTOCOL_VERSION,
        });
      }
      if (url.pathname === "/v1/register" && init?.method === "POST") {
        const body = JSON.parse(init.body ?? "{}") as { username?: string };
        displayName = body.username ?? "alex";
        return jsonResponse(201, {
          user: {
            id: USER_ID,
            username: displayName,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          deviceId: DEVICE_ID,
          token: "test-token",
        });
      }
      if (url.pathname === "/v1/sync/push" && init?.method === "POST") {
        const req = JSON.parse(init.body ?? "{}") as PushRequest;
        rev += 1;
        const res: PushResponse = {
          rev,
          results: req.ops.map((op) => ({ opId: op.opId, status: "applied" })),
        };
        return jsonResponse(200, res);
      }
      if (url.pathname === "/v1/sync/pull") {
        const res: PullResponse = {
          serverTime: new Date().toISOString(),
          owners: [
            {
              userId: USER_ID,
              self: true,
              displayName,
              friendsSince: null,
            },
            ...friends.owners,
          ],
          profile: null,
          workouts: friends.workouts,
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
        return jsonResponse(200, res);
      }
      const message = `Unhandled fetch in render test: ${init?.method ?? "GET"} ${input}`;
      unhandledRequests.push(message);
      throw new Error(message);
    },
  );

  class FakeWebSocket implements FakeSocketInstance {
    url: string;
    headers: Record<string, string>;
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason?: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;

    constructor(
      url: string,
      _protocols?: null,
      options?: { headers?: Record<string, string> },
    ) {
      this.url = url;
      this.headers = options?.headers ?? {};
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

  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  globalThis.WebSocket =
    FakeWebSocket as unknown as typeof globalThis.WebSocket;

  return {
    fetchMock,
    sockets,
    unhandledRequests,
    /** The server gains two friends and says so, as /v1/live does. */
    async addFriends() {
      friends = friendRows();
      const socket = sockets.filter((x) => !x.closed).at(-1);
      if (!socket) throw new Error("no open live socket");
      await act(async () => {
        socket.onmessage?.({
          data: JSON.stringify({ t: "changed", owner: MIRA }),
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

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const findButton = (name: string | RegExp) =>
  screen.findByRole("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
/** The running workout, on home and in the strip above the tabs. */
const WAY_BACK =
  /^Back to your workout\. Barbell Squat, 1\/1 sets, Resting \d+:\d\d$/;
const seconds = (label: unknown) => {
  const [, m, s] = /(\d+):(\d\d)$/.exec(String(label)) ?? [];
  if (!m || !s) throw new Error(`no time in ${String(label)}`);
  return Number(m) * 60 + Number(s);
};
const restLeft = () =>
  seconds(screen.getByLabelText(/^Resting /).props.accessibilityLabel);

describe("navigation render smoke test", () => {
  let consoleErrors: string[] = [];
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error> | null = null;
  let alertSpy: jest.SpiedFunction<typeof Alert.alert> | null = null;
  let network: ReturnType<typeof installFakeNetwork> | null = null;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockSecureStore.clear();
    mockKvStore.clear();
    mockRestNotification.show.mockClear();
    mockRestNotification.hide.mockClear();
    mockSqliteDb = new DatabaseSync(":memory:");
    network = installFakeNetwork();
    // The live socket only opens while the app is in front.
    appStateBefore = AppState.currentState;
    (AppState as { currentState: unknown }).currentState = "active";

    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});

    consoleErrors = [];
    consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        consoleErrors.push(format(...args));
      });
  });

  afterEach(async () => {
    let errors: string[] = [];
    let unhandledFetches: string[] = [];
    try {
      // Unmount while the in-memory SQLite DB and fake network are still live
      // so SyncLoop.stop() and unmount effects finish cleanly, then flush a
      // microtask turn for any in-flight async reads before closing the DB.
      await cleanup();
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      errors = [...consoleErrors];
      unhandledFetches = [...(network?.unhandledRequests ?? [])];
      consoleErrorSpy?.mockRestore();
      consoleErrorSpy = null;
      alertSpy = null;
      jest.restoreAllMocks();
      network?.restore();
      (AppState as { currentState: unknown }).currentState = appStateBefore;
      network = null;
      mockSqliteDb?.close();
      mockSqliteDb = null;
      // renderRouter enables fake timers internally; restore real timers per test.
      jest.useRealTimers();
    }
    if (errors.length > 0) {
      throw new Error(
        `Unexpected console.error during render test:\n${errors.join("\n")}`,
      );
    }
    if (unhandledFetches.length > 0) {
      throw new Error(
        `Unhandled fetch requests during render test:\n${unhandledFetches.join("\n")}`,
      );
    }
  });

  it("walks first launch -> onboarding -> home -> workout -> away and back -> friends -> friend workout without render or console errors", async () => {
    const router = await renderRouter("./src/app");
    // Pin the fake clock installed by renderRouter so relative labels stay deterministic.
    jest.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));

    // 1. First launch shows the onboarding splash.
    const getStarted = await findButton("Get started");
    expect(screen.getByRole("header", { name: "lite" })).toBeTruthy();
    await fireEvent.press(getStarted);

    // 2. Onboarding account creation form.
    expect(await screen.findByRole("header", { name: "Join" })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Server URL"), SERVER_URL);
    await fireEvent.changeText(
      screen.getByLabelText("Invite code"),
      "INVITE-1",
    );
    await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
    await fireEvent.changeText(
      screen.getByLabelText("Password"),
      "correct-horse-battery",
    );
    await fireEvent.press(button("Create account"));

    // 3. Profile questions finish onboarding and mount the Stack (path that crashed in #36).
    const name = await screen.findByLabelText("Name your friends see");
    expect(name.props.value).toBe("alex");
    expect(screen.getByRole("radio", { name: "kg" })).toBeChecked();
    await fireEvent.press(button("Done"));

    const startWorkout = await findButton("Start empty workout");
    expect(router.getPathname()).toBe("/");
    expect(tab("Friends")).toBeTruthy();
    expect(screen.getByLabelText(/^Weekly streak: /)).toBeTruthy();
    expect(screen.getByLabelText(/^Trained 0 days this week/)).toBeTruthy();

    // 4. Starting a workout renders the workout screen, with nothing on the bar yet.
    await fireEvent.press(startWorkout);
    const [addExercise] = await screen.findAllByRole("button", {
      name: "Add exercise",
    });
    // Under the bar there's no tab bar, just the way out.
    expect(screen.queryByRole("tab", { name: "Friends" })).toBeNull();
    expect(button("Leave the workout running")).toBeTruthy();

    // Exercise adding an exercise, loading the set, and logging it.
    await fireEvent.press(addExercise as ReturnType<typeof button>);
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell squat",
    );
    await fireEvent.press(
      await findButton("Barbell Squat, Quadriceps, Barbell"),
    );
    expect(await findButton("Barbell Squat")).toBeTruthy();
    await fireEvent.press(button("Workout options"));
    expect(await screen.findByLabelText("0 of 1 sets done")).toBeTruthy();
    expect(screen.getByLabelText("Workout title")).toBeTruthy();
    expect(button("Finish workout")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", {
        name: "Close",
        includeHiddenElements: true,
      }),
    );
    await fireEvent.press(button("0 kg"));
    for (const key of ["6", "0", "OK"]) await fireEvent.press(button(key));
    await fireEvent.press(button("One rep more"));
    await fireEvent.press(button("Set 1 done"));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(await findButton("Skip rest")).toBeTruthy();
    expect(mockRestNotification.show).toHaveBeenCalled();

    // 5. Leaving keeps the workout and its rest going, on home and on every other tab.
    mockRestNotification.hide.mockClear();
    const restBefore = restLeft();
    await fireEvent.press(button("Leave the workout running"));
    expect(router.getPathname()).toBe("/");
    expect(await findButton(WAY_BACK)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip rest" })).toBeNull();

    await fireEvent.press(tab("Routines"));
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(await screen.findByText("Empty rack")).toBeTruthy();
    expect(button(WAY_BACK)).toBeTruthy();

    await fireEvent.press(tab("Friends"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(await screen.findByText("Nobody here yet")).toBeTruthy();
    const strip = seconds(button(WAY_BACK).props.accessibilityLabel);
    await act(() => jest.advanceTimersByTimeAsync(10_000));
    expect(seconds(button(WAY_BACK).props.accessibilityLabel)).toBe(strip - 10);

    // One tap comes back to the same set with the same rest, 10 seconds on.
    await fireEvent.press(button(WAY_BACK));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await findButton("Skip rest")).toBeTruthy();
    expect(button("Barbell Squat")).toBeTruthy();
    expect(restLeft()).toBeLessThanOrEqual(restBefore - 10);
    expect(restLeft()).toBeGreaterThan(0);
    expect(mockRestNotification.hide).not.toHaveBeenCalled();
    expect(
      mockSqliteDb
        ?.prepare(
          "SELECT w.finished_at, s.weight_g, s.reps, s.completed_at IS NOT NULL AS done FROM workouts w JOIN sets s ON s.workout_id = w.id",
        )
        .all(),
    ).toEqual([{ finished_at: null, weight_g: 60_000, reps: 1, done: 1 }]);

    // 6. Friends shows the empty state, then the friends a pull brings.
    await fireEvent.press(button("Leave the workout running"));
    await fireEvent.press(tab("Friends"));
    expect(await screen.findByText("Nobody here yet")).toBeTruthy();
    expect(router.getPathname()).toBe("/friends");

    await network?.addFriends();
    const live = await findButton(/^Mira is training now, Leg day\./);
    expect(button("Mira's profile")).toBeTruthy();
    expect(button("Jun's profile")).toBeTruthy();

    // 7. The live friend's card opens the follow-along screen.
    await fireEvent.press(live);
    await waitFor(() => {
      expect(router.getPathname()).toMatch(/^\/friend-workout\//);
    });
    expect(await findButton("Copy Mira's workout and start it")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Mira" })).toBeTruthy();
    expect(screen.getByLabelText(/^Leg day: /)).toBeTruthy();
    expect(screen.getByLabelText("Set 1, 90 kg, 5 reps")).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("alert")).toEqual([]);
  });
});
