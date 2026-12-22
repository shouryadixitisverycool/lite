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
import { router as appRouter } from "expo-router";
import {
  act,
  cleanup,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { AccessibilityInfo } from "react-native";
import { alertStore } from "@/ui/alert";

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
const MIRA: Uuid = "0193c8a1-0000-7000-8000-0000000000a1";
const MIRA_WORKOUT: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const SERVER_URL = "https://lite.example.test";

const minutesAgo = (n: number) =>
  new Date(Date.now() - n * 60_000).toISOString();

/** A friend's workout, open since 20 minutes ago. */
function miraTraining(): PullWorkout {
  const exerciseId = LIBRARY_EXERCISES.find(
    (e) => e.name === "Barbell Squat",
  )?.id;
  if (!exerciseId) throw new Error("no Barbell Squat in the library");
  return {
    id: MIRA_WORKOUT,
    ownerId: MIRA,
    updatedAt: minutesAgo(2),
    title: "Leg day",
    notes: null,
    startedAt: minutesAgo(20),
    finishedAt: null,
    routineId: null,
    source: "app",
    entries: [
      {
        id: "0193c8a1-0000-7000-8000-0000000000e1",
        exerciseId,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [
          {
            id: "0193c8a1-0000-7000-8000-0000000000f1",
            position: 0,
            type: "normal",
            weightG: 90_000,
            reps: 5,
            durationS: null,
            distanceM: null,
            rpe: null,
            completedAt: minutesAgo(5),
            prKinds: [],
          },
        ],
      },
    ],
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
            {
              userId: MIRA,
              self: false,
              displayName: "Mira",
              friendsSince: null,
            },
          ],
          profile: null,
          workouts: [miraTraining()],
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
      if (url.pathname === "/v1/devices")
        return jsonResponse(200, { devices: [] });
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

describe("navigation render smoke test", () => {
  let consoleErrors: string[] = [];
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error> | null = null;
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
    alertStore.reset();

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

    // 1. First launch shows the splash.
    await fireEvent.press(
      await screen.findByRole("button", { name: "Get started" }),
    );

    // 2. The account form.
    await fireEvent.changeText(
      await screen.findByLabelText("Server URL"),
      SERVER_URL,
    );
    await fireEvent.changeText(
      screen.getByLabelText("Invite code"),
      "INVITE-1",
    );
    await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
    await fireEvent.changeText(
      screen.getByLabelText("Password"),
      "correct-horse-battery",
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Create account" }),
    );

    // 3. Profile questions end onboarding and mount the navigator (the path that crashed in #36).
    await fireEvent.press(await screen.findByRole("button", { name: "Done" }));
    const start = await screen.findByRole("button", {
      name: "Start an empty workout",
    });
    expect(router.getPathname()).toBe("/");

    // 4. A workout: add an exercise, log a set, rest.
    await fireEvent.press(start);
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
      await screen.findByRole("button", { name: "Log set 1" }),
    );
    expect(await screen.findByLabelText(/^Rest, .*Tap to skip$/)).toBeTruthy();
    await waitFor(() => expect(mockRestNotification.show).toHaveBeenCalled());

    // 5. Friends, with one training now. The rest comes along.
    await act(async () => appRouter.push("/friends"));
    await screen.findByRole("button", { name: "Leaderboards" });
    // Presses land once the camera has flown out from the set.
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    await fireEvent.press(
      await screen.findByRole("button", { name: "Follow Mira live" }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    expect(await screen.findByText("Leg day")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Back to your workout, rest / }),
    ).toBeTruthy();
    expect(alertStore.current()).toBeNull();
  });
});
