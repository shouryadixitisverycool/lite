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
  type PullReaction,
  type PullResponse,
  type PullWorkout,
  type PushRequest,
  type PushResponse,
  SqliteSyncStore,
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
  within,
} from "expo-router/testing-library";
import {
  AccessibilityInfo,
  Alert,
  Animated,
  AppState,
  Share,
  StyleSheet,
} from "react-native";
import { setSession } from "@/workout/session";
import { whenLabel } from "./logic";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
// When set, the friends screen's reads wait for it, so a test can look at the
// screen between a sync cycle and the re-read it triggers.
let mockOverviewGate: Promise<void> | null = null;

jest.mock("@lite/core", () => {
  const actual = jest.requireActual<typeof import("@lite/core")>("@lite/core");
  return {
    ...actual,
    readFriendsOverview: async (
      ...args: Parameters<typeof actual.readFriendsOverview>
    ) => {
      if (mockOverviewGate) await mockOverviewGate;
      return actual.readFriendsOverview(...args);
    },
  };
});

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
    /** How far the server's clock runs ahead of the device's. */
    clockOffsetMs: 0,
    /** When set, accept responses wait for it, so a test can tap twice mid-request. */
    holdAccept: null as Promise<void> | null,
    /** The same for unfriend responses. */
    holdDelete: null as Promise<void> | null,
    /** The same for pulls. */
    holdPull: null as Promise<void> | null,
    /** Pulls answer 503 while set, like a server having a bad minute. */
    failPulls: false,
    reactions: [] as PullReaction[],
    /** Who accepting INVITE_TOKEN makes you friends with. */
    inviter: { userId: SAM, displayName: "Sam" },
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
        if (server.holdPull) await server.holdPull;
        if (server.failPulls) return json(503, { error: "unavailable" });
        const friendIds = new Set(server.owners.map((o) => o.userId));
        const res: PullResponse = {
          serverTime: new Date(Date.now() + server.clockOffsetMs).toISOString(),
          owners: server.owners,
          profile: null,
          workouts: server.workouts.filter((w) => friendIds.has(w.ownerId)),
          customExercises: server.customExercises,
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          reactions: server.reactions,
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
      const accept = /^\/v1\/invites\/([^/]+)\/accept$/.exec(url.pathname);
      if (accept && method === "POST") {
        if (server.holdAccept) await server.holdAccept;
        if (decodeURIComponent(accept[1] ?? "") !== INVITE_TOKEN)
          return json(404, { error: "invite_not_found" });
        const { inviter } = server;
        if (!server.owners.some((o) => o.userId === inviter.userId))
          server.owners.push({
            ...inviter,
            self: false,
            friendsSince: new Date().toISOString(),
          });
        return json(200, { friend: inviter });
      }
      const unfriend = /^\/v1\/friends\/([^/]+)$/.exec(url.pathname);
      if (unfriend && method === "DELETE") {
        if (server.holdDelete) await server.holdDelete;
        if (!server.owners.some((o) => o.userId === unfriend[1]))
          return json(404, { error: "not_friends" });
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
    pulls: () => calls.filter((c) => c.endsWith(" /v1/sync/pull")).length,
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

/** The opacity of the closest ancestor of the set labelled `label` that sets one. */
function opacityAround(label: string): unknown {
  let node = screen.getByLabelText(label).parent;
  while (node) {
    const style = StyleSheet.flatten(node.props.style) as
      | { opacity?: unknown }
      | undefined;
    if (style && style.opacity !== undefined) return style.opacity;
    node = node.parent;
  }
  return undefined;
}

const MIRA_CARD = "Mira is training now, Legs. Barbell Squat, 2 sets done";
const JUN_CARD = /^Jun, last workout Push/;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) =>
  expect(screen.queryByRole("button", { name })).toBeNull();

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
    mockOverviewGate = null;
    // The running workout lives in a module, so it outlives a test.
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

  /** From the friends screen, opens a friend's profile. */
  async function openProfile(name: string) {
    await fireEvent.press(
      await screen.findByRole("button", { name: `${name}'s profile` }),
    );
    expect(
      await screen.findByRole("button", { name: "Remove friend" }),
    ).toBeTruthy();
  }

  /** From a friend's profile, asks to remove them and waits for the question. */
  async function askToRemove(name: string) {
    await fireEvent.press(
      await screen.findByRole("button", { name: "Remove friend" }),
    );
    expect(
      await screen.findByRole("header", { name: `Remove ${name}?` }),
    ).toBeTruthy();
  }

  /** Holds the "Remove" answer down, which is what it takes to confirm. */
  async function holdRemove() {
    await fireEvent(button("Remove"), "longPress");
  }

  /** Nothing went wrong and nothing is being asked. */
  function expectNoDialog() {
    expect(screen.queryByRole("alert")).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  }

  /** On the add-friend screen, switches to the invite you were sent. */
  async function haveInvite() {
    await fireEvent.press(
      await screen.findByRole("radio", { name: "Have an invite?" }),
    );
    return screen.findByLabelText("Invite link or code");
  }

  // renderRouter fakes timers from the current clock, and the first pull and
  // read finish inside its render, so the clock is set before it starts.
  async function open(url: string) {
    jest.useFakeTimers({ now: NOW });
    return renderRouter("./src/app", { initialUrl: url });
  }

  it("shows a live friend, a finished friend with a custom exercise, and toggles a PR reaction", async () => {
    // A PR on Jun's own exercise, so its name has to come from custom_exercises.
    const zercher = net.server.workouts[1]?.entries[1]?.sets[0];
    if (!zercher) throw new Error("fixture");
    zercher.prKinds = ["weight"];
    await open("/friends");

    // Live friend.
    expect(await screen.findByRole("button", { name: MIRA_CARD })).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
    expect(screen.getByText("80×5")).toBeTruthy();

    // Finished friend, with the days they trained this week.
    expect(button("Jun, last workout Push, Yesterday")).toBeTruthy();
    expect(
      within(button("Jun's profile")).getByLabelText(
        "Trained 1 of the last 7 days",
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("PR: Incline Dumbbell Press 65 kg × 5"),
    ).toBeTruthy();
    expect(screen.getByLabelText("PR: Zercher carry 40 kg × 1")).toBeTruthy();

    // The bell isn't inside the card's button. On iOS an accessible element
    // merges its children, so a nested bell would be unreachable by VoiceOver.
    expect(within(button(JUN_CARD)).queryAllByRole("button")).toHaveLength(0);

    // One tap rings: written to SQLite, queued for push, shown at once.
    const ring = "Ring the bell for Jun's Incline Dumbbell Press 65 kg × 5";
    const takeBack =
      "Take back your bell for Jun's Incline Dumbbell Press 65 kg × 5";
    expect(button(ring)).not.toBeSelected();
    await fireEvent.press(button(ring));
    expect(
      await screen.findByRole("button", { name: takeBack }),
    ).toBeSelected();
    expect(within(button(takeBack)).getByText("1")).toBeTruthy();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 0 });
    await waitFor(() => expect(net.pushedEntities).toContain("reaction"));

    // A second tap takes it back.
    await fireEvent.press(button(takeBack));
    expect(await screen.findByRole("button", { name: ring })).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 1 });
    expectNoDialog();
  });

  it("follows a live friend: new sets appear as they sync, then the workout finishes", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: MIRA_CARD }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    const count = await screen.findByText("2 sets");
    // Only the set count is a live region; elapsed time ticks every minute.
    expect(count.props.accessibilityLiveRegion).toBe("polite");
    expect(
      screen.getByText("20 min").props.accessibilityLiveRegion,
    ).toBeUndefined();
    expect(screen.getByRole("header", { name: "Mira" })).toBeTruthy();
    expect(screen.getByText("Barbell Squat")).toBeTruthy();
    expect(screen.getByLabelText("Set 1, 80 kg, 5 reps")).toBeTruthy();
    expect(screen.getByLabelText("Set 2, 80 kg, 5 reps")).toBeTruthy();

    // Mira logs a set. The server nudges over /v1/live and the app pulls.
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries[0]?.sets.push(
      set("0193c8a1-0000-7000-8000-0000000000f3", 2, 85, 3, 0, ["weight"]),
    );
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(
      await screen.findByLabelText("Set 3, 85 kg, 3 reps, PR, Weight"),
    ).toBeTruthy();
    expect(screen.getByText("3 sets")).toBeTruthy();

    // Mira finishes. The running time turns into the day and how long it took.
    live.finishedAt = ago(0);
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findByText(/^Today\s20 min$/)).toBeTruthy();
    expect(screen.queryByText("20 min")).toBeNull();
    expect(screen.getByLabelText(/^Legs: /)).toBeTruthy();
    expect(screen.getByText("3 sets")).toBeTruthy();
    expectNoDialog();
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
      expect(await screen.findByText("2 sets")).toBeTruthy();
      // Sets there on the first read never fade.
      expect(opacityAround("Set 1, 80 kg, 5 reps")).toBe(1);

      const live = net.server.workouts[0];
      if (!live) throw new Error("fixture");
      live.entries[0]?.sets.push(
        set("0193c8a1-0000-7000-8000-0000000000f3", 2, 85, 3, 0),
      );
      live.updatedAt = ago(0);
      const timing = jest.spyOn(Animated, "timing");
      await net.changed(MIRA);
      expect(await screen.findByLabelText("Set 3, 85 kg, 3 reps")).toBeTruthy();
      expect(opacityAround("Set 3, 85 kg, 3 reps")).toBe(start);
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
    const router = await open("/friends");
    expect(
      await screen.findByRole("button", { name: "Noa's profile" }),
    ).toBeTruthy();
    // There's no workout of theirs to open.
    noButton(/^Noa(,| is)/);
    await openProfile("Noa");
    expect(await screen.findByLabelText("workouts: 0")).toBeTruthy();
    await askToRemove("Noa");
    await holdRemove();
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await waitFor(() => noButton("Noa's profile"));
    expect(screen.queryAllByText("Noa")).toHaveLength(0);
    expect(button(MIRA_CARD)).toBeTruthy();
  });

  // Removes Noa from their profile while every pull fails, so the local
  // owners list keeps Noa.
  async function removeNoaWhilePullsFail() {
    const NOA: Uuid = "0193c8a1-0000-7000-8000-0000000000a4";
    const noa = {
      userId: NOA,
      self: false,
      displayName: "Noa",
      friendsSince: null,
    };
    net.server.owners.push(noa);
    const router = await open("/friends");
    await openProfile("Noa");
    await askToRemove("Noa");
    net.server.failPulls = true;
    await holdRemove();
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await waitFor(() => expect(button(MIRA_CARD)).toBeTruthy());
    await waitFor(() => expect(screen.queryAllByText("Noa")).toHaveLength(0));
    expect(screen.queryByRole("button", { name: "Noa's profile" })).toBeNull();
    return { router, noa };
  }

  it("keeps a removed friend hidden while pulls fail, and shows them once a later pull lists them again", async () => {
    const { noa } = await removeNoaWhilePullsFail();
    // Noa adds us back before any pull got through, so no read ever saw Noa
    // gone. The first pull that works lists Noa, and that's the truth.
    net.server.owners.push(noa);
    net.server.failPulls = false;
    await net.changed(noa.userId);
    expect(
      await screen.findByRole("button", { name: "Noa's profile" }),
    ).toBeTruthy();
  });

  it("keeps a removed friend hidden until the friends list has re-read after the sync", async () => {
    const NOA: Uuid = "0193c8a1-0000-7000-8000-0000000000a4";
    net.server.owners.push({
      userId: NOA,
      self: false,
      displayName: "Noa",
      friendsSince: null,
    });
    const router = await open("/friends");
    await openProfile("Noa");
    await askToRemove("Noa");
    // Hold every friends read from here: the pull that drops Noa succeeds and
    // ends the hide, but the screen still shows its earlier read, which lists Noa.
    let release = () => {};
    mockOverviewGate = new Promise((r) => {
      release = r;
    });
    const pullsBefore = net.pulls();
    await holdRemove();
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await act(async () => {});
    expect(button(MIRA_CARD)).toBeTruthy();
    expect(screen.queryAllByText("Noa")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Noa's profile" })).toBeNull();
    mockOverviewGate = null;
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByText("Noa")).toHaveLength(0));
  });

  it("shows a removed friend again as soon as you accept their invite", async () => {
    const { router, noa } = await removeNoaWhilePullsFail();
    net.server.inviter = { userId: noa.userId, displayName: "Noa" };
    await fireEvent.press(screen.getByRole("button", { name: "Add friend" }));
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
    await fireEvent.changeText(
      await haveInvite(),
      `${SERVER_URL}/i/${INVITE_TOKEN}`,
    );
    await fireEvent.press(button("Accept invite"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(
      await screen.findByRole("button", {
        name: "You and Noa are now friends",
      }),
    ).toBeTruthy();
    // Pulls still fail, and the stale local list has Noa: show them.
    expect(
      await screen.findByRole("button", { name: "Noa's profile" }),
    ).toBeTruthy();
  });

  it("hides a friend removed from their profile on the friends list, even when the pull fails", async () => {
    const router = await open("/friends");
    await openProfile("Jun");
    await askToRemove("Jun");
    net.server.failPulls = true;
    await holdRemove();
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(net.calls).toContain(`DELETE /v1/friends/${JUN}`);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: JUN_CARD })).toBeNull(),
    );
    expect(button(MIRA_CARD)).toBeTruthy();
  });

  it("treats a friend already removed elsewhere as removed, without an error", async () => {
    const router = await open("/friends");
    await openProfile("Jun");
    await askToRemove("Jun");
    // Jun unfriended us from their phone before we confirmed.
    net.server.owners = net.server.owners.filter((o) => o.userId !== JUN);
    await holdRemove();
    expect(net.calls).toContain(`DELETE /v1/friends/${JUN}`);
    // It went through: back on friends, with Jun gone.
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: JUN_CARD })).toBeNull(),
    );
    // No "Couldn't remove friend".
    expectNoDialog();
  });

  it("leaves the profile as soon as the unfriend succeeds, before the pull", async () => {
    const router = await open("/friends");
    await openProfile("Jun");
    await askToRemove("Jun");
    // Hold the pull that drops Jun: the screen must not wait for it, or it
    // would repaint as "no longer friends" first.
    let release = () => {};
    net.server.holdPull = new Promise((r) => {
      release = r;
    });
    await holdRemove();
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(screen.queryByText("You're no longer friends")).toBeNull();
    net.server.holdPull = null;
    await act(async () => release());
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: JUN_CARD })).toBeNull(),
    );
  });

  it("doesn't navigate when an unfriend finishes after you left the screen", async () => {
    let release = () => {};
    net.server.holdDelete = new Promise((r) => {
      release = r;
    });
    const router = await open("/friends");
    await openProfile("Jun");
    await askToRemove("Jun");
    await holdRemove();
    await act(async () => appRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    // The remove starts a pull right after its navigation decision, so wait
    // for that pull, then let everything after it settle.
    const pullsBefore = net.pulls();
    await act(async () => release());
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await act(async () => {});
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: JUN_CARD })).toBeNull(),
    );
    expect(router.getPathname()).toBe("/friends");
  });

  it("doesn't navigate when an invite accept finishes after you left", async () => {
    let release = () => {};
    net.server.holdAccept = new Promise((r) => {
      release = r;
    });
    const router = await open("/friends");
    await screen.findByRole("button", { name: MIRA_CARD });
    await act(async () =>
      appRouter.push(
        `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
      ),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    // "Not now" waits while the accept is in flight.
    expect(button("Not now")).toBeDisabled();
    await act(async () => appRouter.back());
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Mira is training now/ }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    // A successful accept starts a pull after its navigation decision, so
    // the pull means that decision has been made.
    const pullsBefore = net.pulls();
    await act(async () => release());
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await act(async () => {});
    expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`);
  });

  it("doesn't navigate when a pasted invite is accepted after you left the add-friend screen", async () => {
    let release = () => {};
    net.server.holdAccept = new Promise((r) => {
      release = r;
    });
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: "Add friend" }),
    );
    await fireEvent.changeText(
      await haveInvite(),
      `${SERVER_URL}/i/${INVITE_TOKEN}`,
    );
    await fireEvent.press(button("Accept invite"));
    await act(async () => appRouter.back());
    await fireEvent.press(
      await screen.findByRole("button", { name: MIRA_CARD }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    const pullsBefore = net.pulls();
    await act(async () => release());
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await act(async () => {});
    expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`);
  });

  it("says a workout went quiet without finishing, rather than looking finished", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    // No activity for over 3 hours and no finishedAt: no longer training now.
    live.startedAt = ago(4 * 60 + 20);
    live.updatedAt = ago(4 * 60);
    await open(`/friend-workout/${MIRA_WORKOUT}`);
    expect(await screen.findByText(/\sNot finished$/)).toBeTruthy();
    expect(screen.getByText("2 sets")).toBeTruthy();
    // The running time only shows while they train.
    expect(screen.queryByText("4 h 20 min")).toBeNull();
  });

  it("shows 'Just started' once on a live card in the first minute", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries = [];
    live.startedAt = ago(0);
    live.updatedAt = ago(0);
    await open("/friends");
    expect(
      await screen.findByRole("button", {
        name: "Mira is training now, Legs. Just started",
      }),
    ).toBeTruthy();
    expect(screen.getAllByText("Just started")).toHaveLength(1);
  });

  it("shows a live friend who hasn't logged a set yet", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries = [];
    await open(`/friend-workout/${MIRA_WORKOUT}`);
    expect(await screen.findByText("0 sets")).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
    // There's nothing to copy yet.
    noButton("Copy Mira's workout and start it");
    noButton("Save as routine");
  });

  it("opens a finished workout from the friends screen and reacts there", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: JUN_CARD }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${JUN_WORKOUT}`),
    );
    expect(await screen.findByLabelText("Push: 1,220 kg")).toBeTruthy();
    expect(screen.getByText("Zercher carry")).toBeTruthy();
    expect(
      screen.getByLabelText("Set 3, 65 kg, 5 reps, PR, Weight"),
    ).toBeTruthy();
    await fireEvent.press(
      button("Ring the bell for Incline Dumbbell Press 65 kg × 5"),
    );
    expect(
      await screen.findByRole("button", {
        name: "Take back your bell for Incline Dumbbell Press 65 kg × 5",
      }),
    ).toBeTruthy();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 0 });
  });

  it("removes a friend only after you hold the answer down", async () => {
    const router = await open("/friends");
    await openProfile("Jun");

    // Keeping them asks the server nothing.
    await askToRemove("Jun");
    await fireEvent.press(button("Keep"));
    noButton("Remove");

    // Neither does a tap on "Remove".
    await askToRemove("Jun");
    await fireEvent.press(button("Remove"));
    expect(screen.getByText("Hold")).toBeTruthy();
    expect(net.calls).not.toContain(`DELETE /v1/friends/${JUN}`);
    expect(router.getPathname()).toBe(`/friend/${JUN}`);

    await holdRemove();
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(
      net.calls.filter((c) => c === `DELETE /v1/friends/${JUN}`),
    ).toHaveLength(1);
    await waitFor(() => noButton(JUN_CARD));
    expect(button(MIRA_CARD)).toBeTruthy();
  });

  it("removes a friend with a plain press when a screen reader is on", async () => {
    jest
      .spyOn(AccessibilityInfo, "isScreenReaderEnabled")
      .mockResolvedValue(true);
    const router = await open("/friends");
    await openProfile("Jun");
    await askToRemove("Jun");
    await fireEvent.press(button("Remove"));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(net.calls).toContain(`DELETE /v1/friends/${JUN}`);
  });

  it.each([
    ["the arrow", 0],
    ["the button under the message", 1],
  ])(
    "shows a missing workout without crashing, and goes home with %s",
    async (_, index) => {
      const router = await open(
        "/friend-workout/0193c8a1-0000-7000-8000-0000000000ff",
      );
      expect(await screen.findByText("This workout is gone")).toBeTruthy();
      // Home sits under a screen opened from a link, so Back lands there.
      const back = screen.getAllByRole("button", { name: "Back" });
      expect(back).toHaveLength(2);
      await fireEvent.press(back[index] as never);
      await waitFor(() => expect(router.getPathname()).toBe("/"));
    },
  );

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
    // The tag shows the server and the end of the link. Sharing sends all of it.
    expect(await screen.findByLabelText("Invite link")).toHaveTextContent(
      `lite.example.test · ${INVITE_TOKEN.slice(-4)}`,
    );
    expect(screen.getByText("Expires in 7 days")).toBeTruthy();
    await fireEvent.press(button("Share link"));
    expect(shareSpy).toHaveBeenCalledWith({
      message: `Add me as a friend on lite: ${link}`,
      url: link,
    });

    // Server sign-up code.
    await fireEvent.press(
      screen.getByRole("radio", { name: "Invite someone new" }),
    );
    await fireEvent.press(button("Create sign-up code"));
    expect(await screen.findByText("LIFT-2026")).toBeTruthy();
    await fireEvent.press(button("Share code"));
    expect(shareSpy).toHaveBeenLastCalledWith({
      message: expect.stringContaining("LIFT-2026"),
    });

    // Accepting: garbage, then another server, then the real link.
    const input = await haveInvite();
    await fireEvent.changeText(input, "not an invite");
    await fireEvent.press(button("Accept invite"));
    expect(
      await screen.findByRole("alert", {
        name: "That doesn't look like a valid invite link or code.",
      }),
    ).toBeTruthy();
    await fireEvent.changeText(
      input,
      `https://other.example/i/${INVITE_TOKEN}`,
    );
    await fireEvent.press(button("Accept invite"));
    expect(
      await screen.findByRole("alert", {
        name: "This invite is for https://other.example, not your current server.",
      }),
    ).toBeTruthy();
    expect(net.calls.some((c) => c.includes("/accept"))).toBe(false);

    await fireEvent.changeText(input, link);
    await fireEvent.press(button("Accept invite"));
    // Accepting goes back to friends, and the pull after it lists Sam.
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(
      await screen.findByRole("button", {
        name: "You and Sam are now friends",
      }),
    ).toBeTruthy();
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);
    expect(
      await screen.findByRole("button", { name: "Sam's profile" }),
    ).toBeTruthy();
    expectNoDialog();
  });

  it("accepts an invite from a lite://invite deep link", async () => {
    const router = await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(
      await screen.findByRole("button", {
        name: "You and Sam are now friends",
      }),
    ).toBeTruthy();
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);
  });

  it("refuses a deep link for another server", async () => {
    await open(
      `/invite?server=${encodeURIComponent("https://other.example")}&token=${INVITE_TOKEN}`,
    );
    expect(
      await screen.findByRole("header", { name: "Another server" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("alert", {
        name: "This invite is for https://other.example, not your current server.",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
    expect(net.calls.some((c) => c.includes("/accept"))).toBe(false);
  });

  it("accepts once when Go is pressed again while the first accept is in flight", async () => {
    let release = () => {};
    net.server.holdAccept = new Promise((r) => {
      release = r;
    });
    await open("/add-friend");
    const input = await haveInvite();
    await fireEvent.changeText(input, `${SERVER_URL}/i/${INVITE_TOKEN}`);
    await fireEvent(input, "submitEditing");
    await fireEvent(input, "submitEditing");
    await act(async () => release());
    expect(
      await screen.findByRole("button", {
        name: "You and Sam are now friends",
      }),
    ).toBeTruthy();
    expect(net.calls.filter((c) => c.endsWith("/accept"))).toHaveLength(1);
  });

  it("labels a friend's last workout by the server's day, not the device's", async () => {
    // The server's clock runs an hour past the device's next local midnight.
    const d = new Date(NOW);
    const nextMidnight = new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate() + 1,
    ).getTime();
    net.server.clockOffsetMs = nextMidnight - NOW + 3_600_000;
    const started = Date.parse(ago(26 * 60));
    const byServer = whenLabel(started, NOW + net.server.clockOffsetMs);
    expect(byServer).not.toBe(whenLabel(started, NOW));
    await open("/friends");
    expect(
      await screen.findByRole("button", {
        name: `Jun, last workout Push, ${byServer}`,
      }),
    ).toBeTruthy();
  });

  it("goes back to the existing friends screen after a deep link opened over the add-friend sheet", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: "Add friend" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
    await act(async () =>
      appRouter.push(
        `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
      ),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(
      await screen.findByRole("button", {
        name: "You and Sam are now friends",
      }),
    ).toBeTruthy();
    // Home, then the one friends screen: the sheet and the invite are gone.
    // The stack sits inside expo-router's "__root" route.
    const stack = router.getRouterState()?.routes[0]?.state as
      | { routes: { name: string }[] }
      | undefined;
    expect(stack?.routes.map((r) => r.name)).toEqual(["index", "friends"]);
  });

  it("shows an empty state with a way to add a friend", async () => {
    net.server.owners = net.server.owners.filter((o) => o.self);
    const router = await open("/friends");
    expect(await screen.findByText("Nobody here yet")).toBeTruthy();
    const ctas = screen.getAllByRole("button", { name: "Add friend" });
    await fireEvent.press(ctas[ctas.length - 1] as never);
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
  });

  describe("Hevy-style friends features", () => {
    let seq = 0x900;
    const nextUuid = () =>
      `0193c8a1-0000-7000-8000-${(seq++).toString(16).padStart(12, "0")}`;

    /** A finished workout `daysAgo` days back, one entry per [exercise, kg, reps]. */
    function finished(
      ownerId: Uuid,
      title: string,
      daysAgo: number,
      lifts: [Uuid, number, number][],
      extra: Partial<PullWorkout> = {},
    ): PullWorkout {
      const start = daysAgo * 24 * 60 + 60;
      return {
        id: nextUuid(),
        ownerId,
        updatedAt: ago(start - 50),
        title,
        notes: null,
        startedAt: ago(start),
        finishedAt: ago(start - 50),
        routineId: null,
        source: "app",
        entries: lifts.map(([exercise, kg, reps], i) =>
          entry(nextUuid(), exercise, i, [
            set(nextUuid(), 0, kg, reps, start - 10 - i),
          ]),
        ),
        ...extra,
      };
    }

    it("shows the live title and PRs, and lists finished workouts under Workouts", async () => {
      const live = net.server.workouts[0];
      const liveSet = live?.entries[0]?.sets[1];
      if (!live || !liveSet) throw new Error("fixture");
      liveSet.prKinds = ["weight"];
      net.server.workouts.push(
        finished(JUN, "Pull", 4, [[exerciseId("Barbell Squat"), 50, 6]]),
      );

      await open("/friends");
      // The live row names the workout and offers a one-tap reaction on its PR.
      expect(
        await screen.findByRole("button", { name: MIRA_CARD }),
      ).toBeTruthy();
      await fireEvent.press(
        button("Ring the bell for Mira's Barbell Squat 80 kg × 5"),
      );
      expect(
        await screen.findByRole("button", {
          name: "Take back your bell for Mira's Barbell Squat 80 kg × 5",
        }),
      ).toBeTruthy();
      expect(reactionRow(liveSet.id)).toEqual({ removed: 0 });

      // The other tab lists finished workouts, newest first.
      await fireEvent.press(screen.getByRole("radio", { name: "Workouts" }));
      expect(
        await screen.findByRole("button", { name: /^Jun, Push, Yesterday/ }),
      ).toBeTruthy();
      expect(
        screen
          .getAllByRole("button", { name: /^(Jun|Mira), / })
          .map((row) => row.props.accessibilityLabel),
      ).toEqual([
        "Jun, Push, Yesterday, 4 sets, 1,220 kg, 1 PR",
        "Jun, Pull, 4 days ago, 1 set, 300 kg",
      ]);
      noButton("Jun's profile");
    });

    it("tells you at home who rang the bell for your PRs", async () => {
      const mine = finished(USER_ID, "Upper", 2, [
        [exerciseId("Incline Dumbbell Press"), 50, 6],
      ]);
      const mySet = mine.entries[0]?.sets[0];
      if (!mySet) throw new Error("fixture");
      mySet.prKinds = ["weight"];
      net.server.workouts.push(mine);
      net.server.reactions = [MIRA, JUN].map((ownerId, i) => ({
        id: nextUuid(),
        ownerId,
        targetOwnerId: USER_ID,
        updatedAt: ago(30 - i),
        workoutId: mine.id,
        setId: mySet.id,
        removed: false,
      }));
      await open("/");
      await fireEvent.press(
        await screen.findByRole("button", {
          name: "Your bell was rung for 1 PR",
        }),
      );
      // Both bells on your set make one row.
      expect(
        await screen.findByRole("button", {
          name: "Jun and Mira rang the bell for your Incline Dumbbell Press, 50 kg, 6 reps",
        }),
      ).toBeTruthy();
      expect(
        screen.getAllByRole("button", { name: /rang the bell for your/ }),
      ).toHaveLength(1);
    });

    it("shows notes, supersets, RPE and totals on a friend's workout", async () => {
      const jun = net.server.workouts[1];
      if (!jun) throw new Error("fixture");
      jun.notes = "Felt strong today";
      const [press, zercher] = jun.entries;
      if (!press || !zercher) throw new Error("fixture");
      press.notes = "Slow negatives";
      press.supersetGroup = 1;
      zercher.supersetGroup = 1;
      const firstSet = press.sets[0];
      if (firstSet) firstSet.rpe = 8.5;

      await open(`/friend-workout/${JUN_WORKOUT}`);
      expect(await screen.findByText("Felt strong today")).toBeTruthy();
      expect(screen.getByText("Slow negatives")).toBeTruthy();
      // The brace runs down the side of the exercises it joins.
      const joined = screen.getByLabelText("Superset").parent;
      if (!joined) throw new Error("The brace has nothing beside it");
      const superset = within(joined);
      expect(superset.getByText("Incline Dumbbell Press")).toBeTruthy();
      expect(superset.getByText("Zercher carry")).toBeTruthy();
      expect(
        screen.getByLabelText("Set 1, 60 kg, 8 reps, RPE 8.5"),
      ).toBeTruthy();
      expect(screen.getByLabelText("Push: 1,220 kg")).toBeTruthy();
      expect(screen.getByText("4 sets")).toBeTruthy();
      expect(screen.getByText("Chest")).toBeTruthy();
      // Removing a friend lives on their profile now.
      expect(
        screen.queryByRole("button", { name: "Remove friend" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "See Jun's profile" }),
      ).toBeTruthy();
    });

    it("copies a friend's workout into a new active workout and opens it", async () => {
      const router = await open(`/friend-workout/${JUN_WORKOUT}`);
      await fireEvent.press(
        await screen.findByRole("button", {
          name: "Copy Jun's workout and start it",
        }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      const active = mockSqliteDb
        ?.prepare(
          "SELECT id, title FROM workouts WHERE owner_id = ? AND finished_at IS NULL",
        )
        .all(USER_ID) as { id: string; title: string }[];
      expect(active).toHaveLength(1);
      expect(active[0]?.title).toBe("Push");
      // The copy's sets start planned, so the workout screen shows them to log.
      await fireEvent.press(
        await screen.findByRole("button", { name: "Workout options" }),
      );
      expect(await screen.findByLabelText("0 of 4 sets done")).toBeTruthy();
      // Jun's custom exercise is cloned into yours, so the copy survives an unfriend.
      const custom = mockSqliteDb
        ?.prepare("SELECT name FROM custom_exercises WHERE owner_id = ?")
        .all(USER_ID) as { name: string }[];
      expect(custom.map((c) => c.name)).toEqual(["Zercher carry"]);
      await waitFor(() => expect(net.pushedEntities).toContain("workout"));
      expect(net.pushedEntities).toContain("customExercise");
      expectNoDialog();
    });

    it("explains instead of copying when you're already in a workout", async () => {
      const router = await open(`/friend-workout/${JUN_WORKOUT}`);
      const copy = await screen.findByRole("button", {
        name: "Copy Jun's workout and start it",
      });
      await fireEvent.press(copy);
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      await act(async () => appRouter.push(`/friend-workout/${JUN_WORKOUT}`));
      await fireEvent.press(
        await screen.findByRole("button", {
          name: "Copy Jun's workout and start it",
        }),
      );
      expect(
        await screen.findByRole("header", {
          name: "You're already in a workout",
        }),
      ).toBeTruthy();
      const count = mockSqliteDb
        ?.prepare(
          "SELECT COUNT(*) AS n FROM workouts WHERE owner_id = ? AND finished_at IS NULL",
        )
        .get(USER_ID) as { n: number };
      expect(count.n).toBe(1);
      // "Go to workout" takes you to the one you're in.
      await fireEvent.press(button("Go to workout"));
      await waitFor(() => expect(router.getPathname()).toBe("/"));
    });

    it("saves a friend's workout as a routine and says what it added", async () => {
      await open(`/friend-workout/${JUN_WORKOUT}`);
      await fireEvent.press(
        await screen.findByRole("button", { name: "Save as routine" }),
      );
      const said = await screen.findByRole("alert", {
        name: 'Saved as routine. "Push" is in your routines with 2 exercises and 4 sets.\n\n1 custom exercise was added to your exercises.',
      });
      const routines = mockSqliteDb
        ?.prepare("SELECT name FROM routines WHERE owner_id = ?")
        .all(USER_ID) as { name: string }[];
      expect(routines.map((r) => r.name)).toEqual(["Push"]);
      await waitFor(() => expect(net.pushedEntities).toContain("routine"));
      await fireEvent.press(said);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("opens a friend's profile with streak, calendar, best lifts and paged history", async () => {
      const bench = exerciseId("Barbell Bench Press - Medium Grip");
      // 25 more workouts every other day, so history needs a second page.
      for (let i = 0; i < 25; i++)
        net.server.workouts.push(
          finished(JUN, `Session ${i + 1}`, 2 + i * 2, [[bench, 60 + i, 5]]),
        );
      const router = await open("/friends");
      await fireEvent.press(
        await screen.findByRole("button", { name: "Jun's profile" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe(`/friend/${JUN}`));
      expect(
        await screen.findByLabelText(
          /^Current streak: \d+ weeks?\. Longest: \d+ weeks?$/,
        ),
      ).toBeTruthy();
      expect(
        screen.getByLabelText(/^Trained on \d+ days of the last 90$/),
      ).toBeTruthy();
      expect(screen.getByLabelText("workouts: 26")).toBeTruthy();
      // Their best lifts.
      expect(
        screen.getByLabelText(
          /^Barbell Bench Press - Medium Grip, 84 kg × 5, e1RM 98 kg$/,
        ),
      ).toBeTruthy();
      // The newest page of 20, then the rest on request.
      expect(
        screen.getByRole("button", { name: /^Push, Yesterday/ }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Session 25,/ })).toBeNull();
      await fireEvent.press(
        screen.getByRole("button", { name: "Show older workouts" }),
      );
      expect(
        await screen.findByRole("button", { name: /^Session 25,/ }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Show older workouts" }),
      ).toBeNull();
      // Any workout opens its detail.
      await fireEvent.press(
        screen.getByRole("button", { name: /^Session 25,/ }),
      );
      await waitFor(() =>
        expect(router.getPathname()).toMatch(/^\/friend-workout\//),
      );
    });

    it("compares you and a friend, and the range changes what counts", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(
        finished(USER_ID, "Upper", 3, [[bench, 55, 5]]),
        // Older than 30 days, so only longer ranges include it.
        finished(USER_ID, "Upper", 60, [[bench, 70, 5]]),
      );
      const router = await open(`/friend/${JUN}`);
      await fireEvent.press(
        await screen.findByRole("button", { name: "Compare with Jun" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe(`/compare/${JUN}`));
      expect(
        await screen.findByLabelText("Workouts: you 1, Jun 1"),
      ).toBeTruthy();
      // The exercise you both do, and the muscles you each trained.
      expect(screen.getByText("Incline Dumbbell Press")).toBeTruthy();
      expect(
        screen.getByLabelText(/^Chest: you \d+%, Jun \d+% of sets$/),
      ).toBeTruthy();
      // Best set is by estimated max: Jun's 60 kg × 8 beats their 65 kg × 5,
      // and your 55 kg × 5, in the last 30 days.
      expect(
        screen.getByLabelText("Jun: best 60 kg × 8, e1RM 76 kg, 3 sets, ahead"),
      ).toBeTruthy();

      await fireEvent.press(screen.getByRole("radio", { name: "All time" }));
      expect(
        await screen.findByLabelText("Workouts: you 2, Jun 1"),
      ).toBeTruthy();
      // Your older 70 kg set now counts and leads.
      expect(
        screen.getByLabelText(
          /^You: best 70 kg × 5, e1RM [\d.]+ kg, 2 sets, ahead$/,
        ),
      ).toBeTruthy();
    });

    it("ranks the group by activity and by an exercise you pick", async () => {
      const squat = exerciseId("Barbell Squat");
      net.server.workouts.push(
        finished(USER_ID, "Legs", 2, [[squat, 100, 5]]),
        finished(USER_ID, "Legs", 5, [[squat, 90, 5]]),
      );
      const router = await open("/friends");
      await fireEvent.press(
        await screen.findByRole("button", { name: /^Leaderboards\./ }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/leaderboards"));
      // Two workouts beat Jun's one; Mira's live workout isn't finished.
      expect(
        await screen.findByLabelText(/^Rank 1, You, 2 workouts,/),
      ).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 2, Jun, 1 workout,/)).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 3, Mira, 0 workouts,/)).toBeTruthy();

      await fireEvent.press(screen.getByRole("radio", { name: "Exercise" }));
      await fireEvent.press(
        await screen.findByRole("button", { name: /^Exercise: / }),
      );
      await fireEvent.changeText(
        screen.getByLabelText("Search exercises"),
        "Barbell Squat",
      );
      await act(() => jest.advanceTimersByTimeAsync(50));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Barbell Squat" }),
      );
      // Your 100 kg beats nobody else's squat: Jun has none, and Mira's
      // live sets don't count until she finishes.
      expect(
        await screen.findByLabelText(
          /^Rank 1, You, 100 kg × 5, e1RM [\d.]+ kg, 2 sets$/,
        ),
      ).toBeTruthy();
      expect(screen.queryByLabelText(/^Rank 2,/)).toBeNull();
    });

    it("opens the live workout from a friend's profile", async () => {
      const router = await open(`/friend/${MIRA}`);
      await fireEvent.press(
        await screen.findByRole("button", {
          name: "Training now. Barbell Squat, 2 sets done",
        }),
      );
      await waitFor(() =>
        expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
      );
    });

    it("uses server time for the profile calendar when server clock crosses into a new month", async () => {
      // Device clock is Mon Jun 15; server clock is 21 days ahead (Mon Jul 6).
      net.server.clockOffsetMs = 21 * 24 * 60 * 60 * 1000;
      // Jun trained on server's "today" (Jul 6), which is in the future on the device clock.
      net.server.workouts.push({
        id: nextUuid(),
        ownerId: JUN,
        updatedAt: "2026-07-06T10:00:00.000Z",
        title: "Server today",
        notes: null,
        startedAt: "2026-07-06T09:00:00.000Z",
        finishedAt: "2026-07-06T10:00:00.000Z",
        routineId: null,
        source: "app",
        entries: [
          entry(nextUuid(), exerciseId("Barbell Squat"), 0, [
            set(nextUuid(), 0, 80, 5, 0),
          ]),
        ],
      });
      await open(`/friend/${JUN}`);
      expect(
        await screen.findByLabelText("Trained on 2 days of the last 90"),
      ).toBeTruthy();
      // "Jul" month header only renders when calendarWeeks uses serverNowMs, not device nowMs.
      expect(screen.getByText("Jul")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: /^Server today, Today/ }),
      ).toBeTruthy();
    });

    it("hides a just-removed friend across leaderboard subtitle, leaderboards, profile and compare before pull lands", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(finished(USER_ID, "Upper", 3, [[bench, 50, 5]]));
      const router = await open(`/friend/${JUN}`);
      await askToRemove("Jun");
      // Removing succeeds on the server, then pulls fail so Jun stays in local owners.
      net.server.failPulls = true;
      await holdRemove();
      await waitFor(() => expect(router.getPathname()).toBe("/friends"));

      // Leaderboards subtitle on Friends drops Jun from the denominator (You + Mira = 2).
      expect(
        await screen.findByRole("button", {
          name: "Leaderboards. You're 1st of 2",
        }),
      ).toBeTruthy();

      // Leaderboards screen hides Jun and recomputes ranks cleanly.
      await fireEvent.press(
        screen.getByRole("button", {
          name: "Leaderboards. You're 1st of 2",
        }),
      );
      expect(
        await screen.findByLabelText(/^Rank 1, You, 1 workout,/),
      ).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 2, Mira, 0 workouts,/)).toBeTruthy();
      expect(screen.queryByLabelText(/Jun/)).toBeNull();

      // Navigating directly to Jun's compare, profile or workout treats them as no longer friends.
      await act(async () => appRouter.push(`/compare/${JUN}`));
      expect(await screen.findByText("You're no longer friends")).toBeTruthy();
      await act(async () => appRouter.push(`/friend/${JUN}`));
      expect(await screen.findByText("You're no longer friends")).toBeTruthy();
      // Compare is still mounted underneath, hidden, and says it too.
      expect(
        screen.getAllByText("You're no longer friends", {
          includeHiddenElements: true,
        }),
      ).toHaveLength(2);
      await act(async () => appRouter.push(`/friend-workout/${JUN_WORKOUT}`));
      expect(await screen.findByText("This workout is gone")).toBeTruthy();
    });

    it("compares zeros when neither lifter trained in the selected range", async () => {
      // Remove Jun's recent workout so neither lifter has a workout in the last 30 days.
      net.server.workouts = net.server.workouts.filter(
        (w) => w.id !== JUN_WORKOUT,
      );
      await open(`/compare/${JUN}`);
      expect(
        await screen.findByRole("button", { name: "Workouts: you 0, Jun 0" }),
      ).toBeTruthy();
      expect(button("Lifted: you 0 kg, Jun 0 kg")).toBeTruthy();
      expect(screen.queryByLabelText(/: best /)).toBeNull();
    });

    it("discards a stale loadMore page when a sync changes the first-page boundary mid-flight", async () => {
      const bench = exerciseId("Barbell Bench Press - Medium Grip");
      for (let i = 0; i < 25; i++)
        net.server.workouts.push(
          finished(JUN, `Session ${i + 1}`, 2 + i * 2, [[bench, 60 + i, 5]]),
        );
      await open(`/friend/${JUN}`);
      expect(
        await screen.findByRole("button", { name: "Show older workouts" }),
      ).toBeTruthy();

      // Hold the resolved loadMore promise outside SqliteSyncStore's queue so
      // a sync cycle can update page 1's cursor while loadMore is still pending.
      let releaseOlder = () => {};
      const olderGate = new Promise<void>((r) => {
        releaseOlder = r;
      });
      const origRead = SqliteSyncStore.prototype.read;
      let intercepted = false;
      const readSpy = jest
        .spyOn(SqliteSyncStore.prototype, "read")
        .mockImplementation(function (
          this: SqliteSyncStore,
          fn: Parameters<SqliteSyncStore["read"]>[0],
        ) {
          const promise = origRead.call(this, fn);
          if (!intercepted) {
            intercepted = true;
            return promise.then(async (res) => {
              await olderGate;
              return res;
            });
          }
          return promise;
        });

      try {
        await fireEvent.press(
          screen.getByRole("button", { name: "Show older workouts" }),
        );
        expect(intercepted).toBe(true);

        // While loadMore is in flight, Jun finishes a brand-new workout, shifting page 1's cursor.
        net.server.workouts.push(
          finished(JUN, "Brand New", 0, [[bench, 95, 5]]),
        );
        await net.changed(JUN);
        expect(
          await screen.findByRole("button", { name: /^Brand New,/ }),
        ).toBeTruthy();

        // Let the stale loadMore finish: it must be discarded rather than appending duplicates.
        await act(async () => {
          releaseOlder();
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(
          screen.queryByRole("button", { name: /^Session 25,/ }),
        ).toBeNull();
        expect(
          screen.getByRole("button", { name: "Show older workouts" }),
        ).toBeTruthy();
      } finally {
        readSpy.mockRestore();
        releaseOlder();
      }
    });
  });
});
