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
  type PullCustomExercise,
  type PullOwner,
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
import {
  AccessibilityInfo,
  Alert,
  type AlertButton,
  Animated,
  AppState,
  Share,
  StyleSheet,
} from "react-native";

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
const MIRA: Uuid = "0193c8a1-0000-7000-8000-0000000000a1";
const JUN: Uuid = "0193c8a1-0000-7000-8000-0000000000a2";
const SAM: Uuid = "0193c8a1-0000-7000-8000-0000000000a3";
const MIRA_WORKOUT: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const JUN_WORKOUT: Uuid = "0193c8a1-0000-7000-8000-0000000000b2";
const JUN_PR_SET: Uuid = "0193c8a1-0000-7000-8000-0000000000c3";
const ZERCHER: Uuid = "0193c8a1-0000-7000-8000-0000000000d1";
const INVITE_TOKEN = "k3Jd9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-";

// Any of the 897 seeded exercises resolves by name, not just a hardcoded few.
const exerciseId = (name: string) => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise ${name}`);
  return e.id;
};

const set = (
  id: string,
  position: number,
  kg: number,
  reps: number,
  doneMinAgo: number,
  prKinds: string[] = [],
) => ({
  id,
  position,
  type: "normal",
  weightG: kg * 1000,
  reps,
  durationS: null,
  distanceM: null,
  rpe: null,
  completedAt: ago(doneMinAgo),
  prKinds,
});

const entry = (
  id: string,
  exercise: Uuid,
  position: number,
  sets: PullWorkout["entries"][number]["sets"],
) => ({
  id,
  exerciseId: exercise,
  position,
  supersetGroup: null,
  restSeconds: null,
  notes: null,
  sets,
});

function initialServer() {
  const owners: PullOwner[] = [
    { userId: USER_ID, self: true, displayName: "alex", friendsSince: null },
    { userId: MIRA, self: false, displayName: "Mira", friendsSince: null },
    { userId: JUN, self: false, displayName: "Jun", friendsSince: null },
  ];
  const miraLive: PullWorkout = {
    id: MIRA_WORKOUT,
    ownerId: MIRA,
    updatedAt: ago(2),
    title: "Legs",
    notes: null,
    startedAt: ago(20),
    finishedAt: null,
    routineId: null,
    source: "app",
    entries: [
      entry(
        "0193c8a1-0000-7000-8000-0000000000e1",
        exerciseId("Barbell Squat"),
        0,
        [
          set("0193c8a1-0000-7000-8000-0000000000f1", 0, 80, 5, 12),
          set("0193c8a1-0000-7000-8000-0000000000f2", 1, 80, 5, 8),
        ],
      ),
    ],
  };
  const junDone: PullWorkout = {
    id: JUN_WORKOUT,
    ownerId: JUN,
    updatedAt: ago(25 * 60),
    title: "Push",
    notes: null,
    startedAt: ago(26 * 60),
    finishedAt: ago(25 * 60),
    routineId: null,
    source: "app",
    entries: [
      entry(
        "0193c8a1-0000-7000-8000-0000000000e2",
        exerciseId("Incline Dumbbell Press"),
        0,
        [
          set("0193c8a1-0000-7000-8000-0000000000c1", 0, 60, 8, 1540),
          set("0193c8a1-0000-7000-8000-0000000000c2", 1, 62.5, 6, 1535),
          set(JUN_PR_SET, 2, 65, 5, 1530, ["weight"]),
        ],
      ),
      entry("0193c8a1-0000-7000-8000-0000000000e3", ZERCHER, 1, [
        set("0193c8a1-0000-7000-8000-0000000000c4", 0, 40, 1, 1520),
      ]),
    ],
  };
  const zercher: PullCustomExercise = {
    id: ZERCHER,
    ownerId: JUN,
    updatedAt: ago(30 * 60),
    name: "Zercher carry",
    kind: "weightReps",
    equipment: "barbell",
    primaryMuscles: [],
    secondaryMuscles: [],
    archived: false,
  };
  return {
    owners,
    workouts: [miraLive, junDone],
    customExercises: [zercher],
    invitePreviewStatus: 200,
  };
}

interface FakeSocket extends LiveSocket {
  closed: boolean;
}

// One class for the whole file: app-store.tsx reads globalThis.WebSocket once,
// when the first test imports it.
const sockets: FakeSocket[] = [];
class FakeWebSocket implements FakeSocket {
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() {
    sockets.push(this);
    // Opens like a reachable server, so the connect timeout doesn't close it.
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
  const server = initialServer();
  sockets.length = 0;
  const unhandled: string[] = [];
  const calls: string[] = [];
  const pushedEntities: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const json = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });

  const fetchMock = jest.fn(
    async (input: string, init?: { method?: string; body?: string }) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (url.origin !== SERVER_URL) {
        unhandled.push(input);
        throw new Error(`Unexpected origin ${input}`);
      }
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
        for (const op of req.ops) pushedEntities.push(op.entity);
        const res: PushResponse = {
          rev,
          results: req.ops.map((op) => ({ opId: op.opId, status: "applied" })),
        };
        return json(200, res);
      }
      if (url.pathname === "/v1/sync/pull") {
        const friendIds = new Set(server.owners.map((o) => o.userId));
        const res: PullResponse = {
          serverTime: new Date().toISOString(),
          owners: server.owners,
          profile: null,
          workouts: server.workouts.filter((w) => friendIds.has(w.ownerId)),
          customExercises: server.customExercises,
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
      if (url.pathname === "/v1/invites" && method === "POST")
        return json(201, {
          token: INVITE_TOKEN,
          url: `${SERVER_URL}/i/${INVITE_TOKEN}`,
          expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
        });
      if (url.pathname === "/v1/server-invites" && method === "POST")
        return json(201, {
          code: "LIFT-2026",
          expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
        });
      const preview = /^\/v1\/invites\/([^/]+)$/.exec(url.pathname);
      if (preview && method === "GET") {
        if (decodeURIComponent(preview[1] ?? "") !== INVITE_TOKEN)
          return json(404, { error: "invite_not_found" });
        if (server.invitePreviewStatus !== 200)
          return json(server.invitePreviewStatus, { error: "invite_expired" });
        return json(200, { inviter: { userId: SAM, displayName: "Sam" } });
      }
      const accept = /^\/v1\/invites\/([^/]+)\/accept$/.exec(url.pathname);
      if (accept && method === "POST") {
        if (decodeURIComponent(accept[1] ?? "") !== INVITE_TOKEN)
          return json(404, { error: "invite_not_found" });
        server.owners.push({
          userId: SAM,
          self: false,
          displayName: "Sam",
          friendsSince: new Date().toISOString(),
        });
        return json(200, { friend: { userId: SAM, displayName: "Sam" } });
      }
      const unfriend = /^\/v1\/friends\/([^/]+)$/.exec(url.pathname);
      if (unfriend && method === "DELETE") {
        server.owners = server.owners.filter((o) => o.userId !== unfriend[1]);
        return json(204, null);
      }
      unhandled.push(`${method} ${input}`);
      throw new Error(`Unhandled fetch ${method} ${input}`);
    },
  );

  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  globalThis.WebSocket =
    FakeWebSocket as unknown as typeof globalThis.WebSocket;

  return {
    server,
    calls,
    pushedEntities,
    unhandled,
    /** The server tells the app a friend changed something, as /v1/live does. */
    async changed(owner: Uuid) {
      const socket = sockets.filter((s) => !s.closed).at(-1);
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

/** The opacity of the closest ancestor of `text` that sets one. */
function opacityAround(text: string): unknown {
  let node = screen.getByText(text).parent;
  while (node) {
    const style = StyleSheet.flatten(node.props.style) as
      | { opacity?: unknown }
      | undefined;
    if (style && style.opacity !== undefined) return style.opacity;
    node = node.parent;
  }
  return undefined;
}

const reactionRow = (setId: Uuid) =>
  mockSqliteDb
    ?.prepare("SELECT removed FROM reactions WHERE set_id = ? AND owner_id = ?")
    .get(setId, USER_ID) as { removed: number } | undefined;

describe("friends and live follow-along", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let shareSpy: jest.SpiedFunction<typeof Share.share>;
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
    // The preset's AppState mock has no state, which the app reads as
    // background and keeps /v1/live closed.
    appStateBefore = AppState.currentState;
    (AppState as { currentState: unknown }).currentState = "active";
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    shareSpy = jest
      .spyOn(Share, "share")
      .mockResolvedValue({ action: "sharedAction", activityType: undefined });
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

  // renderRouter fakes timers from the current clock, and the first pull and
  // read finish inside its render, so the clock is set before it starts.
  async function open(url: string) {
    jest.useFakeTimers({ now: NOW });
    return renderRouter("./src/app", { initialUrl: url });
  }

  it("shows a live friend, a finished friend with a custom exercise, and toggles a PR reaction", async () => {
    await open("/friends");

    // Live friend.
    expect(await screen.findByText("Barbell Squat, 2 sets done")).toBeTruthy();
    expect(screen.getByText("Training now")).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
    expect(screen.getByText("Follow along ›")).toBeTruthy();

    // Finished friend, with the custom exercise name from custom_exercises.
    expect(screen.getByText("3 sets Incline Dumbbell Press")).toBeTruthy();
    expect(screen.getByText("1 set Zercher carry")).toBeTruthy();
    expect(screen.getByText("Incline Dumbbell Press 65 kg × 5")).toBeTruthy();
    expect(screen.getByText("This week")).toBeTruthy();

    // One tap reacts: written to SQLite, queued for push, shown at once.
    await fireEvent.press(
      screen.getByRole("button", {
        name: "React to Jun's Incline Dumbbell Press 65 kg × 5 PR",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: "Remove your reaction to Jun's Incline Dumbbell Press 65 kg × 5 PR",
      }),
    ).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 0 });
    await waitFor(() => expect(net.pushedEntities).toContain("reaction"));

    // A second tap takes it back.
    await fireEvent.press(
      screen.getByRole("button", {
        name: "Remove your reaction to Jun's Incline Dumbbell Press 65 kg × 5 PR",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: "React to Jun's Incline Dumbbell Press 65 kg × 5 PR",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 1 });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("follows a live friend: new sets appear as they sync, then the workout finishes", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "Mira is training now. Barbell Squat, 2 sets done",
      }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    expect(await screen.findByText("20 min · 2 sets")).toBeTruthy();
    expect(screen.getByText("Training now")).toBeTruthy();
    expect(screen.getByText("Barbell Squat")).toBeTruthy();
    expect(screen.getAllByText("80 kg × 5")).toHaveLength(2);

    // Mira logs a set. The server nudges over /v1/live and the app pulls.
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries[0]?.sets.push(
      set("0193c8a1-0000-7000-8000-0000000000f3", 2, 85, 3, 0, ["weight"]),
    );
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findByText("85 kg × 3")).toBeTruthy();
    expect(screen.getByText("Weight PR")).toBeTruthy();
    expect(screen.getByText(/· 3 sets$/)).toBeTruthy();

    // Mira finishes. The banner turns into the finished summary.
    live.finishedAt = ago(0);
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findByText("Legs")).toBeTruthy();
    expect(screen.queryByText("Training now")).toBeNull();
    expect(screen.getByText(/20 min · 3 sets$/)).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it.each([
    [false, 0],
    [true, 1],
  ])(
    "with reduce motion %s, a set arriving mid-watch starts at opacity %d",
    async (reduce, start) => {
      jest
        .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
        .mockResolvedValue(reduce);
      await open(`/friend-workout/${MIRA_WORKOUT}`);
      expect(await screen.findByText("20 min · 2 sets")).toBeTruthy();
      // Sets there on the first read never fade.
      expect(opacityAround("Barbell Squat")).toBeUndefined();

      const live = net.server.workouts[0];
      if (!live) throw new Error("fixture");
      live.entries[0]?.sets.push(
        set("0193c8a1-0000-7000-8000-0000000000f3", 2, 85, 3, 0),
      );
      live.updatedAt = ago(0);
      const timing = jest.spyOn(Animated, "timing");
      await net.changed(MIRA);
      expect(await screen.findByText("85 kg × 3")).toBeTruthy();
      expect(opacityAround("85 kg × 3")).toBe(start);
      // The preset mocks the native driver, so the value never moves in
      // tests. Check that the fade started instead.
      const fades = timing.mock.calls.filter(
        ([, config]) => config.toValue === 1 && config.duration === 250,
      );
      expect(fades).toHaveLength(reduce ? 0 : 1);
    },
  );

  it("removes a friend who hasn't logged a workout yet", async () => {
    const NOA: Uuid = "0193c8a1-0000-7000-8000-0000000000a4";
    net.server.owners.push({
      userId: NOA,
      self: false,
      displayName: "Noa",
      friendsSince: null,
    });
    await open("/friends");
    expect(await screen.findByText("No workouts yet")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Remove Noa" }));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, , buttons] = alertSpy.mock.calls[0] ?? [];
    expect(title).toBe("Remove Noa?");
    const remove = (buttons as AlertButton[]).find(
      (b) => b.style === "destructive",
    );
    await act(async () => remove?.onPress?.());
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await waitFor(() =>
      expect(screen.queryByText("No workouts yet")).toBeNull(),
    );
    expect(screen.queryAllByText("Noa")).toHaveLength(0);
    expect(screen.getByText("Barbell Squat, 2 sets done")).toBeTruthy();
  });

  it("shows a live friend who hasn't logged a set yet", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries = [];
    await open(`/friend-workout/${MIRA_WORKOUT}`);
    expect(
      await screen.findByText(
        "Just started. Sets will appear here as they log them.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Training now")).toBeTruthy();
  });

  it("opens a finished workout from the friends screen and reacts there", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Jun, last workout/ }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${JUN_WORKOUT}`),
    );
    expect(await screen.findByText("Push")).toBeTruthy();
    expect(screen.getByText("Zercher carry")).toBeTruthy();
    expect(screen.getByText("Weight PR")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", {
        name: "React to Incline Dumbbell Press 65 kg × 5 PR",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: "Remove your reaction to Incline Dumbbell Press 65 kg × 5 PR",
      }),
    ).toBeTruthy();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 0 });
  });

  it("removes a friend after confirming", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Jun, last workout/ }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Remove friend" }),
    );
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, , buttons] = alertSpy.mock.calls[0] ?? [];
    expect(title).toBe("Remove Jun?");
    const remove = (buttons as AlertButton[]).find(
      (b) => b.style === "destructive",
    );
    await act(async () => remove?.onPress?.());

    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(net.calls).toContain(`DELETE /v1/friends/${JUN}`);
    await waitFor(() =>
      expect(screen.queryByText("3 sets Incline Dumbbell Press")).toBeNull(),
    );
    expect(screen.getByText("Barbell Squat, 2 sets done")).toBeTruthy();
  });

  it("shows a missing workout without crashing", async () => {
    const router = await open(
      "/friend-workout/0193c8a1-0000-7000-8000-0000000000ff",
    );
    expect(
      await screen.findByText("This workout is no longer available."),
    ).toBeTruthy();
    // Home sits under a screen opened from a link, so Back lands there.
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("adds a friend: creates invites to share and accepts a pasted link", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: "Add friend" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));

    // Friend invite link, shared through the system sheet.
    await fireEvent.press(
      await screen.findByRole("button", { name: "Create invite link" }),
    );
    const link = `${SERVER_URL}/i/${INVITE_TOKEN}`;
    expect(await screen.findByText(link)).toBeTruthy();
    expect(screen.getByText("Expires in 7 days")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Share link" }));
    expect(shareSpy).toHaveBeenCalledWith({
      message: `Add me as a friend on lite: ${link}`,
      url: link,
    });

    // Server sign-up code.
    await fireEvent.press(
      screen.getByRole("button", { name: "Create sign-up code" }),
    );
    expect(await screen.findByText("LIFT-2026")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Share code" }));
    expect(shareSpy).toHaveBeenLastCalledWith({
      message: expect.stringContaining("LIFT-2026"),
    });

    // Accepting: garbage, then another server, then the real link.
    const input = screen.getByLabelText("Invite link or code");
    const acceptButton = () =>
      screen.getByRole("button", { name: "Accept invite" });
    await fireEvent.changeText(input, "not an invite");
    await fireEvent.press(acceptButton());
    expect(
      await screen.findByText(
        "That doesn't look like a valid invite link or code.",
      ),
    ).toBeTruthy();
    await fireEvent.changeText(
      input,
      `https://other.example/i/${INVITE_TOKEN}`,
    );
    await fireEvent.press(acceptButton());
    expect(
      await screen.findByText(
        "This invite is for https://other.example, not your current server.",
      ),
    ).toBeTruthy();
    expect(net.calls.some((c) => c.includes("/accept"))).toBe(false);

    await fireEvent.changeText(input, link);
    await fireEvent.press(acceptButton());
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);

    // Done goes back, and the pull after accepting lists Sam.
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect((await screen.findAllByText("Sam")).length).toBeGreaterThan(0);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("accepts an invite from a lite://invite deep link", async () => {
    const router = await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    expect(
      await screen.findByText("Sam invited you to be friends"),
    ).toBeTruthy();
    expect(net.calls).toContain(`GET /v1/invites/${INVITE_TOKEN}`);
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);
  });

  it("still lets you accept when the inviter lookup fails", async () => {
    net.server.invitePreviewStatus = 410;
    const router = await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    await waitFor(() =>
      expect(net.calls).toContain(`GET /v1/invites/${INVITE_TOKEN}`),
    );
    expect(screen.getByText("Accept friend invite?")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "Accept invite" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("refuses a deep link for another server", async () => {
    await open(
      `/invite?server=${encodeURIComponent("https://other.example")}&token=${INVITE_TOKEN}`,
    );
    expect(await screen.findByText("Invite for another server")).toBeTruthy();
    expect(
      screen.getByText(
        "This invite is for https://other.example, not your current server.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
    expect(net.calls.some((c) => c.includes("/accept"))).toBe(false);
  });

  it("shows an empty state with a way to add a friend", async () => {
    net.server.owners = net.server.owners.filter((o) => o.self);
    const router = await open("/friends");
    expect(await screen.findByText("No friends yet")).toBeTruthy();
    const ctas = screen.getAllByRole("button", { name: "Add friend" });
    await fireEvent.press(ctas[ctas.length - 1] as never);
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
  });
});
