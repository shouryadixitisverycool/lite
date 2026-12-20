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
  type LiveSocket,
  PROTOCOL_VERSION,
  type PullResponse,
  type PushRequest,
  type PushResponse,
  type Uuid,
} from "@lite/core";
import {
  cleanup,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { AccessibilityInfo, Alert } from "react-native";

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

interface FakeSocketInstance extends LiveSocket {
  url: string;
  headers: Record<string, string>;
  closed: boolean;
}

function installFakeNetwork() {
  let rev = 0;
  let displayName = "alex";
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
          ],
          profile: null,
          workouts: [],
          customExercises: [],
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          reactions: [],
          deleted: [],
          cursor: String(rev),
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
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
    },
  };
}

/** Walks the splash and account forms to home. */
async function onboard() {
  // 1. First launch shows the onboarding splash.
  const getStarted = await screen.findByRole("button", {
    name: "Get started",
  });
  expect(screen.getByText("Log every set.")).toBeTruthy();
  await fireEvent.press(getStarted);

  // 2. Onboarding account creation form.
  expect(await screen.findByText("Create your account")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Server URL"), SERVER_URL);
  await fireEvent.changeText(screen.getByLabelText("Invite code"), "INVITE-1");
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
  await fireEvent.changeText(
    screen.getByLabelText("Password"),
    "correct-horse-battery",
  );
  await fireEvent.press(screen.getByRole("button", { name: "Create account" }));

  // 3. Profile questions finish onboarding and mount the Stack (path that crashed in #36).
  expect(await screen.findByText("About you")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
}

describe("navigation render smoke test", () => {
  let consoleErrors: string[] = [];
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error> | null = null;
  let alertSpy: jest.SpiedFunction<typeof Alert.alert> | null = null;
  let network: ReturnType<typeof installFakeNetwork> | null = null;

  beforeEach(() => {
    mockSecureStore.clear();
    mockKvStore.clear();
    mockRestNotification.show.mockClear();
    mockRestNotification.hide.mockClear();
    mockSqliteDb = new DatabaseSync(":memory:");
    network = installFakeNetwork();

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

  it("walks first launch -> onboarding -> home -> workout -> friends -> friend workout without render or console errors", async () => {
    const router = await renderRouter("./src/app");
    // Pin the fake clock installed by renderRouter so relative labels stay deterministic.
    jest.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));

    await onboard();
    const startWorkout = await screen.findByRole("button", {
      name: "Start workout",
    });
    expect(router.getPathname()).toBe("/");
    expect(screen.getByText("Friends")).toBeTruthy();
    // First run: today outlined on an empty week, one line and an invite instead of the chart and Recent.
    expect(screen.getByText("Monday 15 June")).toBeTruthy();
    expect(screen.getByLabelText("Monday, rest")).toBeTruthy();
    expect(screen.getByText("Your workouts show up here")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Invite a friend" }),
    ).toBeTruthy();
    expect(screen.queryByText("Workouts per week")).toBeNull();

    // 4. Starting a workout renders the workout screen with its Friends button.
    await fireEvent.press(startWorkout);
    expect(await screen.findByText("0 min, 0 of 0 sets")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Finish" })).toBeTruthy();

    // Exercise adding an exercise, opening the stepper editor, and logging a set.
    await fireEvent.press(screen.getByRole("button", { name: "Add exercise" }));
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell squat",
    );
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "Barbell Squat, Quadriceps, Barbell",
      }),
    );
    expect(await screen.findByText("0 min, 0 of 1 sets")).toBeTruthy();
    expect(screen.getByText("Barbell Squat")).toBeTruthy();
    // Type 60 kg on the pad and pick 8 on the rep strip before logging set 1.
    await fireEvent.press(screen.getByRole("button", { name: "Weight – kg" }));
    await fireEvent.press(screen.getByRole("button", { name: "6" }));
    await fireEvent.press(screen.getByRole("button", { name: "0" }));
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    expect(
      await screen.findByRole("button", { name: "Weight 60 kg" }),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "– reps" }));
    await fireEvent.press(screen.getByRole("button", { name: "8 reps" }));
    expect(
      await screen.findByRole("button", { name: "Set 1, 60 × 8" }),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    expect(await screen.findByText("0 min, 1 of 1 sets")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
    expect(mockRestNotification.show).toHaveBeenCalled();

    // +15 changes only this rest (FEEDBACK-1): the next set rests the usual 1:30 again.
    expect(screen.getByText("1:30")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "15 seconds more" }),
    );
    expect(screen.getByText("1:45")).toBeTruthy();
    // Add set from set 1 in the deck: the new set hints set 1's numbers and the deck moves to it (gap 6).
    await fireEvent.press(
      screen.getByRole("button", { name: "Set 1, 60 × 8" }),
    );
    expect(await screen.findByLabelText("Set 1 of 1")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
    expect(await screen.findByLabelText("Set 2 of 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set 2, 60 × 8" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Weight 60 kg" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "8 reps" })).toBeTruthy();
    await fireEvent.press(
      await screen.findByRole("checkbox", { name: "Set 2 done" }),
    );
    expect(await screen.findByText("0 min, 2 of 2 sets")).toBeTruthy();
    expect(screen.getByText("1:30")).toBeTruthy();
    // The deck moved on twice; the rest notification must still be up.
    const lastCall = (f: jest.Mock) =>
      Math.max(0, ...f.mock.invocationCallOrder);
    expect(lastCall(mockRestNotification.show)).toBeGreaterThan(
      lastCall(mockRestNotification.hide),
    );
    expect(
      mockSqliteDb?.prepare("SELECT rest_seconds FROM exercise_entries").all(),
    ).toEqual([{ rest_seconds: null }]);
    expect(
      mockSqliteDb
        ?.prepare("SELECT weight_g, reps FROM sets ORDER BY position")
        .all(),
    ).toEqual([
      { weight_g: 60_000, reps: 8 },
      { weight_g: 60_000, reps: 8 },
    ]);

    const friendsLink = screen.getByRole("button", { name: "Friends" });

    // 5. Opening Friends navigates to /friends and renders both empty and populated states.
    await fireEvent.press(friendsLink);
    await waitFor(() => {
      expect(screen.getByText("No friends yet")).toBeTruthy();
    });
    expect(router.getPathname()).toBe("/friends");

    await fireEvent.press(
      screen.getByRole("button", { name: "Seed fake friends (dev)" }),
    );
    expect(await screen.findByText("Training now")).toBeTruthy();
    expect(screen.getAllByText("Mira").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Jun").length).toBeGreaterThan(0);

    // 6. The live friend's Follow along opens the follow-along screen.
    await fireEvent.press(
      screen.getByRole("button", { name: /^Follow along with Mira/ }),
    );
    await waitFor(() => {
      expect(router.getPathname()).toMatch(/^\/friend-workout\//);
    });
    expect(await screen.findByText("Remove friend")).toBeTruthy();
    expect(screen.getAllByText("80 kg × 5")).toHaveLength(2);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("finishes through the sheet, shows the summary, and lists the workout in history", async () => {
    const router = await renderRouter("./src/app");
    jest.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    await onboard();

    await fireEvent.press(
      await screen.findByRole("button", { name: "Start workout" }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Add exercise" }),
    );
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell squat",
    );
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "Barbell Squat, Quadriceps, Barbell",
      }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Weight – kg" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "6" }));
    await fireEvent.press(screen.getByRole("button", { name: "0" }));
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    await fireEvent.press(
      await screen.findByRole("button", { name: "– reps" }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "8 reps" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    await fireEvent.press(screen.getByRole("button", { name: "Add set" }));
    expect(await screen.findByLabelText("Set 2 of 2")).toBeTruthy();

    // Finish asks first and counts the planned set it will drop.
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    expect(await screen.findByText("Finish Workout?")).toBeTruthy();
    expect(
      screen.getByText("1 planned set wasn't done and will be dropped."),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep going" }));
    expect(screen.queryByText("Finish Workout?")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Finish" }));
    await fireEvent.press(
      within(await screen.findByTestId("finish-sheet")).getByRole("button", {
        name: "Finish",
      }),
    );

    // The summary: the dial, totals and the one logged set.
    await waitFor(() => {
      expect(router.getPathname()).toMatch(/^\/summary\//);
    });
    expect(
      await screen.findByText("Your friends see this workout."),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(/^0 minutes, \d+:\d\d to \d+:\d\d$/),
    ).toBeTruthy();
    expect(screen.getByText("480")).toBeTruthy();
    expect(screen.getByLabelText("8 reps")).toBeTruthy();
    expect(
      mockSqliteDb?.prepare("SELECT COUNT(*) AS n FROM sets").get(),
    ).toEqual({ n: 1 });

    // Done goes home: the week strip, the bars and Recent show the workout.
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText("1 workout, 1 set")).toBeTruthy();
    expect(screen.getByLabelText("Monday, 1 set")).toBeTruthy();
    expect(screen.getByLabelText("This week, 1 workout")).toBeTruthy();
    expect(screen.getByText("Recent")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /^Workout, Mon 15, 1 set, 0 min, 480 kg$/,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Your workouts show up here")).toBeNull();

    // History lists the workout and opens its summary.
    await fireEvent.press(screen.getByRole("button", { name: "All workouts" }));
    expect(await screen.findByText("This week")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", {
        name: /^Workout, Mon 15, 1 set, 0 min, 480 kg$/,
      }),
    );
    await waitFor(() => {
      expect(router.getPathname()).toMatch(/^\/summary\//);
    });
    expect(await screen.findByText("Barbell Squat")).toBeTruthy();
    expect(screen.queryByText("Your friends see this workout.")).toBeNull();
  });
});
