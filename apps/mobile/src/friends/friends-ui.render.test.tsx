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
  Clipboard,
  Dimensions,
  Keyboard,
  ScrollView,
  Share,
  StyleSheet,
  View,
} from "react-native";
import { createGestureController } from "react-native-gesture-handler/jest-utils";
import { PushNative } from "@/push/native";
import { people } from "@/stage/engine";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import { forgetStills } from "@/stage/stills";
import { LIVE_GRACE_MS } from "@/sync/live-data";
import { dragSheet, sheetDrags } from "@/ui/bottom-sheet.testing";
import { answerSheet, askedOnSheet } from "@/ui/confirm-sheet.testing";
import { Haptic } from "@/ui/haptic";
import { glyphs, type IconName } from "@/ui/icon-glyphs";
import { PALETTES } from "@/ui/palettes";
import { whenLabel } from "./logic";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
// When set, the friends screen's reads wait for it, so a test can look at the
// screen between a sync cycle and the re-read it triggers.
let mockOverviewGate: Promise<void> | null = null;
// The same for both leaderboards.
let mockBoardGate: Promise<void> | null = null;
// The same for both recaps.
let mockRecapGate: Promise<void> | null = null;
// Holds the last saved setting the store reads as it opens, so a test can leave before that.
let mockZenGate: Promise<void> | null = null;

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
    readGroupActivityLeaderboard: async (
      ...args: Parameters<typeof actual.readGroupActivityLeaderboard>
    ) => {
      if (mockBoardGate) await mockBoardGate;
      return actual.readGroupActivityLeaderboard(...args);
    },
    readGroupExerciseLeaderboard: async (
      ...args: Parameters<typeof actual.readGroupExerciseLeaderboard>
    ) => {
      if (mockBoardGate) await mockBoardGate;
      return actual.readGroupExerciseLeaderboard(...args);
    },
    readRecap: async (...args: Parameters<typeof actual.readRecap>) => {
      if (mockRecapGate) await mockRecapGate;
      return actual.readRecap(...args);
    },
    readGroupRecap: async (
      ...args: Parameters<typeof actual.readGroupRecap>
    ) => {
      if (mockRecapGate) await mockRecapGate;
      return actual.readGroupRecap(...args);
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
    getItem: jest.fn(async (key: string) => {
      if (key === "zen" && mockZenGate) await mockZenGate;
      return mockKvStore.get(key) ?? null;
    }),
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

const FRIEND_CODE = "7KQ2M-XW9PD-0F3RT-HB8NC";
const PLAIN_CODE = "4TZ8V-2JH6N-QW5YK-9C1GR";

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
    private: false,
    reactions: [],
    comments: [],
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
    private: false,
    reactions: [],
    comments: [],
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
    /** How far the server's clock runs ahead of the device's. */
    clockOffsetMs: 0,
    /** Authors who aren't your friends. */
    people: [] as PullResponse["people"],
    /** When set, accept responses wait for it, so a test can tap twice mid-request. */
    holdAccept: null as Promise<void> | null,
    /** The same for unfriend responses. */
    holdDelete: null as Promise<void> | null,
    /** The same for pulls. */
    holdPull: null as Promise<void> | null,
    /** Pulls answer 503 while set, like a server having a bad minute. */
    failPulls: false,
    /** The same for pushes. */
    failPushes: false,
    /** Comments on these are refused, as on a workout that went private. */
    closedWorkouts: new Set<Uuid>(),
    deleted: [] as PullResponse["deleted"],
    /** Like servers up to 0.5.3: a sign-up invite always adds a friend. */
    alwaysAddsFriend: false,
    /** The same as holdAccept, for sign-up invites. */
    holdServerInvite: null as Promise<void> | null,
    /** The addFriend each sign-up invite asked for. */
    serverInvites: [] as unknown[],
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
// False while the phone has no connection: sockets close instead of opening.
let reachable = true;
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
      if (this.closed) return;
      if (!reachable) return this.close(1006);
      this.onopen?.();
      this.onmessage?.({
        data: JSON.stringify({ t: "hello", v: PROTOCOL_VERSION }),
      });
    });
  }
  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.({ code, reason });
  }
}

/** Pulls send a workout with every reaction on it, so a pushed one has to stick. */
function storeReaction(
  workouts: PullWorkout[],
  op: Extract<PushRequest["ops"][number], { entity: "reaction" }>,
) {
  const { workoutId, setId, removed } = op.fields;
  const target = workouts.find(
    (w) => w.id === workoutId || w.reactions.some((r) => r.id === op.id),
  );
  if (!target) return;
  const old = target.reactions.find((r) => r.id === op.id);
  target.reactions = target.reactions.filter((r) => r !== old);
  if (removed) return;
  target.reactions.push({
    id: op.id,
    ownerId: USER_ID,
    setId: setId ?? old?.setId ?? null,
    updatedAt: new Date().toISOString(),
    emoji: op.fields.emoji ?? old?.emoji ?? "👏",
  });
}

/** The same for comments. False when the server refuses it. */
function storeComment(
  server: ReturnType<typeof initialServer>,
  op: PushRequest["ops"][number],
): boolean {
  if (op.entity !== "comment") return true;
  if (op.kind === "delete") {
    for (const w of server.workouts)
      w.comments = w.comments.filter((c) => c.id !== op.id);
    return true;
  }
  const { workoutId, text } = op.fields;
  const target = server.workouts.find((w) => w.id === workoutId);
  if (!target || server.closedWorkouts.has(target.id)) return false;
  target.comments.push({
    id: op.id,
    ownerId: USER_ID,
    text: text ?? "",
    createdAt: new Date().toISOString(),
  });
  return true;
}

function installFakeServer() {
  let rev = 0;
  const server = initialServer();
  sockets.length = 0;
  reachable = true;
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
      // The posters' 3D weights. They draw without them.
      if (url.protocol === "file:") throw new Error("No files in tests");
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
        if (server.failPushes) return json(503, { error: "unavailable" });
        const req = JSON.parse(init?.body ?? "{}") as PushRequest;
        rev += 1;
        const refused = new Set<Uuid>();
        for (const op of req.ops) {
          pushedEntities.push(op.entity);
          if (op.entity === "reaction") storeReaction(server.workouts, op);
          if (!storeComment(server, op)) refused.add(op.opId);
        }
        const res: PushResponse = {
          rev,
          results: req.ops.map((op) =>
            refused.has(op.opId)
              ? {
                  opId: op.opId,
                  status: "rejected",
                  code: "forbidden",
                  message: "no",
                  current: null,
                }
              : { opId: op.opId, status: "applied" },
          ),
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
          people: server.people,
          deleted: server.deleted,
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
      if (url.pathname === "/v1/server-invites" && method === "POST") {
        const { addFriend } = JSON.parse(init?.body ?? "{}");
        server.serverInvites.push(addFriend);
        if (server.holdServerInvite) await server.holdServerInvite;
        const code = addFriend ? FRIEND_CODE : PLAIN_CODE;
        return json(201, {
          code,
          url: `${SERVER_URL}/join/${code}`,
          expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
          ...(!server.alwaysAddsFriend && { addFriend }),
        });
      }
      const preview = /^\/v1\/invites\/([^/]+)$/.exec(url.pathname);
      if (preview && method === "GET") {
        if (decodeURIComponent(preview[1] ?? "") !== INVITE_TOKEN)
          return json(404, { error: "invite_not_found" });
        if (server.invitePreviewStatus !== 200)
          return json(server.invitePreviewStatus, { error: "invite_expired" });
        return json(200, { inviter: server.inviter });
      }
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
    /** The phone loses its connection, and later gets it back. */
    async disconnect() {
      reachable = false;
      server.failPulls = true;
      await act(async () => {
        for (const s of sockets) s.close(1006);
      });
    },
    async reconnect() {
      reachable = true;
      server.failPulls = false;
      // The longest wait between tries.
      await act(() => jest.advanceTimersByTimeAsync(60_000));
    },
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
    },
  };
}

/** The opacity of the closest ancestor of the last `text` that sets one. */
function opacityAround(text: string): unknown {
  let node = screen.getAllByText(text).at(-1)?.parent ?? null;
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
    ?.prepare(
      "SELECT emoji, removed FROM reactions WHERE set_id = ? AND owner_id = ?",
    )
    .get(setId, USER_ID) as { emoji: string; removed: number } | undefined;

const workoutReactionRow = (workoutId: Uuid) =>
  mockSqliteDb
    ?.prepare(
      "SELECT emoji, removed FROM reactions WHERE workout_id = ? AND set_id IS NULL AND owner_id = ?",
    )
    .get(workoutId, USER_ID) as { emoji: string; removed: number } | undefined;

/** Opens the six emoji with the button called `chip` and taps one. */
async function pickEmoji(chip: string, choice: string) {
  await fireEvent.press(await screen.findByRole("button", { name: chip }));
  await fireEvent.press(await screen.findByRole("button", { name: choice }));
}

describe("friends and live follow-along", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let shareSpy: jest.SpiedFunction<typeof Share.share>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockOverviewGate = null;
    mockBoardGate = null;
    mockRecapGate = null;
    mockZenGate = null;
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
      forgetGlFailure();
      forgetStills();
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

  /** Opens the sheet with everyone's week, and says who's in it. */
  async function everyone() {
    await fireEvent.press(
      await screen.findByRole("button", { name: "Everyone" }),
    );
    return screen
      .getAllByRole("button", { name: / trained \d of the last 7 days$/ })
      .map((b) => String(b.props.accessibilityLabel).split(" trained ")[0]);
  }
  const closeSheet = () =>
    fireEvent.press(screen.getByRole("button", { name: "Close" }));

  /** From the friends screen, opens a friend's profile. */
  async function openProfile(name: string) {
    await everyone();
    await fireEvent.press(
      screen.getByRole("button", { name: new RegExp(`^${name} trained `) }),
    );
    expect(
      await screen.findByRole("button", { name: `More for ${name}` }),
    ).toBeTruthy();
  }

  /** On a profile, opens the ••• sheet and taps Remove friend, which then asks to confirm. */
  async function pressRemoveFriend() {
    await fireEvent.press(
      await screen.findByRole("button", { name: /^More for / }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Remove friend" }),
    );
  }

  // renderRouter fakes timers from the current clock, and the first pull and
  // read finish inside its render, so the clock is set before it starts.
  async function open(url: string) {
    jest.useFakeTimers({ now: NOW });
    return renderRouter("./src/app", { initialUrl: url });
  }

  const LIVE = "Mira is training now, Legs, Barbell Squat, 2 sets done";
  const REACT = "React 🔥 to Jun's Push";

  it("shows a live friend and a friend's workout, and reacts with a tap", async () => {
    const router = await open("/friends");

    // Live friend.
    expect(
      await screen.findByRole("button", { name: new RegExp(`^${LIVE}`) }),
    ).toBeTruthy();
    expect(screen.getByText("Now, 20 min")).toBeTruthy();
    expect(screen.getByText("Barbell Squat, 2 sets done")).toBeTruthy();

    // The best set is the one with the record.
    const poster = screen.getByRole("button", { name: /^Jun, Push, / });
    expect(poster.props.accessibilityLabel).toBe(
      "Jun, Push, Yesterday, Incline Dumbbell Press, 65 kg × 5, 1 PR, 2,400 kg, 4 sets, 1 h",
    );
    expect(screen.getByText("Push, yesterday")).toBeTruthy();
    expect(
      screen.getByText("Incline Dumbbell Press, 5 reps", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    // On iOS an accessible element merges its children, so neither button is inside the other.
    expect(within(poster).queryAllByRole("button")).toHaveLength(0);
    // A screen reader goes by this order.
    expect(
      within(screen.getByTestId("poster"))
        .getAllByRole("button")
        .map((b) => b.props.accessibilityLabel),
    ).toEqual([poster.props.accessibilityLabel, REACT]);

    // A tap is written to SQLite, queued for push and shown at once. Another takes it back.
    await fireEvent.press(screen.getByRole("button", { name: REACT }));
    const back = await screen.findByRole("button", {
      name: "Take back your 🔥 to Jun's Push",
    });
    expect(workoutReactionRow(JUN_WORKOUT)).toEqual({
      emoji: "🔥",
      removed: 0,
    });
    await waitFor(() => expect(net.pushedEntities).toContain("reaction"));
    await fireEvent.press(back);
    expect(await screen.findByRole("button", { name: REACT })).toBeTruthy();
    expect(workoutReactionRow(JUN_WORKOUT)?.removed).not.toBe(0);

    // The name opens the workout.
    await fireEvent.press(poster);
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${JUN_WORKOUT}`),
    );
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("opens the six emoji when you hold a poster, and a tap beside them closes them", async () => {
    await open("/friends");
    const hold = async (name: string) =>
      fireEvent(await screen.findByRole("button", { name }), "longPress", {
        nativeEvent: { locationY: 120 },
      });
    const poster = () => within(screen.getByTestId("poster"));
    await hold(REACT);
    expect(
      poster().getAllByRole("button", { name: /^React with / }),
    ).toHaveLength(6);
    // The poster grows for more names than it has room for.
    await fireEvent(screen.getByTestId("choose"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 500 } },
    });
    expect(screen.getByTestId("poster")).toHaveStyle({ minHeight: 516 });
    expect(screen.getByTestId("choose")).toHaveStyle({ top: 8 });
    await fireEvent.press(screen.getByRole("button", { name: REACT }));
    expect(poster().queryByRole("button", { name: /^React with / })).toBeNull();
    expect(workoutReactionRow(JUN_WORKOUT)).toBeUndefined();

    await hold(REACT);
    await fireEvent.press(
      poster().getByRole("button", { name: "React with 💪" }),
    );
    const mine = "Take back your 💪 to Jun's Push";
    expect(await screen.findByRole("button", { name: mine })).toBeTruthy();
    expect(poster().queryByRole("button", { name: /^React with / })).toBeNull();

    // A screen reader has them as actions instead.
    await fireEvent(
      screen.getByRole("button", { name: mine }),
      "accessibilityAction",
      { nativeEvent: { actionName: "👏" } },
    );
    expect(
      await screen.findByRole("button", {
        name: "Take back your 👏 to Jun's Push",
      }),
    ).toBeTruthy();
  });

  it("puts the words under the figures with large text", async () => {
    const before = Dimensions.get("window");
    Dimensions.set({ window: { ...before, fontScale: 1.5 } });
    try {
      await open("/friends");
      const poster = await screen.findByTestId("poster");
      const caption = screen.getByText("Incline Dumbbell Press, 5 reps", {
        includeHiddenElements: true,
      });
      const { minHeight } = StyleSheet.flatten(poster.props.style);
      await fireEvent(caption, "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 50 } },
      });
      expect(poster).toHaveStyle({ minHeight: Number(minHeight) + 64 });
      expect(screen.getByTestId("live-stage")).toHaveStyle({ height: 260 });
    } finally {
      await act(async () => Dimensions.set({ window: before }));
    }
  });

  it("keeps the emoji in their buttons, and big lines together, at 2x text", async () => {
    const before = Dimensions.get("window");
    Dimensions.set({ window: { ...before, fontScale: 2 } });
    const line = (text: ReturnType<typeof screen.getByText>) => {
      expect(text.props.allowFontScaling).toBe(false);
      return Number(StyleSheet.flatten(text.props.style).lineHeight);
    };
    try {
      await open("/friends");
      const emoji = await screen.findByRole("button", {
        name: /^React with 💪 to Mira/,
      });
      expect(line(within(emoji).getByText("💪"))).toBeLessThan(48);
      for (const w of net.server.workouts) w.private = true;
      await net.changed(MIRA);
      expect(line(await screen.findByText("Quiet two weeks"))).toBeLessThan(90);
    } finally {
      await act(async () => Dimensions.set({ window: before }));
    }
  });

  it("keeps a private workout off the page, finished or not", async () => {
    for (const w of net.server.workouts) w.private = true;
    await open("/friends");
    expect(await screen.findByText("Quiet two weeks")).toBeTruthy();
    expect(screen.queryByTestId("poster")).toBeNull();
    expect(screen.queryByText(/^Now, /)).toBeNull();
    expect(screen.queryByText(/Push|Legs/)).toBeNull();
  });

  it("shows one person training at a time, and goes to the next with a tick", async () => {
    const jun = net.server.workouts.find((w) => w.id === JUN_WORKOUT);
    const squat = net.server.workouts[0]?.entries[0];
    if (!jun || !squat) throw new Error("fixture");
    jun.startedAt = ago(5);
    jun.updatedAt = ago(1);
    jun.finishedAt = null;
    await open("/friends");
    const shown = () =>
      screen
        .getAllByRole("button", { name: / is training now/ })
        .map((b) => String(b.props.accessibilityLabel).split(" ")[0]);
    await screen.findByRole("button", { name: / is training now/ });
    const [first] = shown();
    expect(shown()).toHaveLength(1);
    const other = first === "Mira" ? "Jun" : "Mira";
    await fireEvent.press(
      screen.getByRole("button", { name: `Show ${other}, 2 of 2` }),
    );
    expect(shown()).toEqual([other]);
    // With nothing finished there are no posters, and nothing says it's quiet.
    expect(screen.queryByText("Quiet two weeks")).toBeNull();
  });

  it("keeps whoever you're looking at when a friend above them starts", async () => {
    const mira = net.server.workouts.find((w) => w.id === MIRA_WORKOUT);
    const jun = net.server.workouts.find((w) => w.id === JUN_WORKOUT);
    if (!mira || !jun) throw new Error("fixture");
    const training = () =>
      screen.findByRole("button", { name: / is training now/ });
    const live = { startedAt: ago(5), updatedAt: ago(1), finishedAt: null };
    Object.assign(mira, { finishedAt: ago(2), updatedAt: ago(2) });
    Object.assign(jun, live);
    await open("/friends");
    expect(await training()).toHaveAccessibleName(/^Jun/);
    // Mira comes before Jun in the list.
    Object.assign(mira, { ...live, updatedAt: ago(0) });
    await net.changed(MIRA);
    expect(
      await screen.findByRole("button", { name: "Show Mira, 1 of 2" }),
    ).toBeTruthy();
    expect(await training()).toHaveAccessibleName(/^Jun/);

    // Once Jun is done it's Mira's turn, and so are the emoji.
    Object.assign(jun, { finishedAt: ago(0), updatedAt: ago(0) });
    await net.changed(JUN);
    expect(await training()).toHaveAccessibleName(/^Mira/);
    await fireEvent.press(
      screen.getByRole("button", { name: "React with 💪 to Mira's workout" }),
    );
    await waitFor(() =>
      expect(workoutReactionRow(MIRA_WORKOUT)?.emoji).toBe("💪"),
    );
    expect(workoutReactionRow(JUN_WORKOUT)).toBeUndefined();
  });

  it("follows a live friend: new sets appear as they sync, then the workout finishes", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: new RegExp(`^${LIVE}`) }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    expect(await screen.findByText("2 sets")).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
    // Only the set count is a live region; elapsed time ticks every minute.
    expect(screen.getByText("2 sets").props.accessibilityLiveRegion).toBe(
      "polite",
    );
    expect(
      screen.getByText("20 min").props.accessibilityLiveRegion,
    ).toBeUndefined();
    expect(screen.getByLabelText("Legs, training now")).toBeTruthy();
    // Once beside Mira's figure and once in the list, where both sets are.
    expect(screen.getAllByText("Barbell Squat")).toHaveLength(2);
    expect(screen.getAllByText("80 kg × 5")).toHaveLength(3);

    // Mira logs a set. The server nudges over /v1/live and the app pulls.
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries[0]?.sets.push(
      set("0193c8a1-0000-7000-8000-0000000000f3", 2, 85, 3, 0, ["weight"]),
    );
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findAllByText("85 kg × 3")).toHaveLength(2);
    expect(screen.getByLabelText(/^Set \d+, new best$/)).toBeTruthy();
    expect(screen.getByText("3 sets")).toBeTruthy();

    // Mira finishes. The banner turns into the finished summary.
    live.finishedAt = ago(0);
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findByText("Legs")).toBeTruthy();
    expect(screen.queryByLabelText("Legs, training now")).toBeNull();
    expect(screen.getByText(/20 min, 3 sets$/)).toBeTruthy();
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
      expect(await screen.findByText("2 sets")).toBeTruthy();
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
      expect(await screen.findAllByText("85 kg × 3")).toHaveLength(2);
      expect(opacityAround("85 kg × 3")).toBe(start);
      // The preset mocks the native driver, so the value never moves in
      // tests. Check that the fade started instead.
      const fades = timing.mock.calls.filter(
        ([, config]) => config.toValue === 1 && config.duration === 120,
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
    await openProfile("Noa");
    expect(await screen.findByText("No finished workouts yet.")).toBeTruthy();
    await pressRemoveFriend();
    expect(askedOnSheet()?.title).toBe("Remove Noa?");
    await answerSheet("Remove");
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await act(async () => {});
    expect(await everyone()).toEqual(["Mira", "Jun"]);
    expect(screen.getByText(/Barbell Squat, 2 sets done$/)).toBeTruthy();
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
    await pressRemoveFriend();
    net.server.failPulls = true;
    await answerSheet("Remove");
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(await everyone()).toEqual(["Mira", "Jun"]);
    await closeSheet();
    return { router, noa };
  }

  it("keeps a removed friend hidden while pulls fail, and shows them once a later pull lists them again", async () => {
    const { noa } = await removeNoaWhilePullsFail();
    // Noa adds us back before any pull got through, so no read ever saw Noa
    // gone. The first pull that works lists Noa, and that's the truth.
    net.server.owners.push(noa);
    net.server.failPulls = false;
    await net.changed(noa.userId);
    await act(async () => {});
    expect(await everyone()).toContain("Noa");
  });

  it("doesn't sync when the app closed while its store was opening", async () => {
    let release = () => {};
    mockZenGate = new Promise((r) => {
      release = r;
    });
    await open("/friends");
    await cleanup();
    expect(sockets).toHaveLength(0);
    release();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(sockets.filter((s) => !s.closed)).toHaveLength(0);
  });

  it("syncs once for an accepted invite", async () => {
    await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    const accept = await screen.findByRole("button", { name: "Accept invite" });
    await act(() => jest.advanceTimersByTimeAsync(5_000));
    const before = net.pulls();
    await fireEvent.press(accept);
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(before));
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(net.pulls()).toBe(before + 1);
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
    await pressRemoveFriend();
    // Hold every friends read from here: the pull that drops Noa succeeds and
    // ends the hide, but the screen still shows its earlier read, which lists Noa.
    let release = () => {};
    mockOverviewGate = new Promise((r) => {
      release = r;
    });
    const pullsBefore = net.pulls();
    await answerSheet("Remove");
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await act(async () => {});
    expect(await everyone()).toEqual(["Mira", "Jun"]);
    mockOverviewGate = null;
    await act(async () => release());
    expect(screen.queryByRole("button", { name: /^Noa trained/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Jun trained/ })).toBeTruthy();
  });

  it("shows a removed friend again as soon as you accept their invite", async () => {
    const { router, noa } = await removeNoaWhilePullsFail();
    net.server.inviter = { userId: noa.userId, displayName: "Noa" };
    await fireEvent.press(screen.getByRole("button", { name: "Add friend" }));
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
    const input = await screen.findByLabelText("Invite link or code");
    await fireEvent.changeText(input, `${SERVER_URL}/i/${INVITE_TOKEN}`);
    await fireEvent.press(
      screen.getByRole("button", { name: "Accept invite" }),
    );
    expect(await screen.findByText("You and Noa are now friends")).toBeTruthy();
    // Pulls still fail, and the stale local list has Noa: show them.
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await act(async () => {});
    expect(await everyone()).toContain("Noa");
  });

  it("treats a friend already removed elsewhere as removed, without an error", async () => {
    const router = await open("/friends");
    await openProfile("Jun");
    await pressRemoveFriend();
    // Jun unfriended us from their phone before we confirmed.
    net.server.owners = net.server.owners.filter((o) => o.userId !== JUN);
    await answerSheet("Remove");
    expect(net.calls).toContain(`DELETE /v1/friends/${JUN}`);
    // It went through: back on friends, with Jun gone.
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await waitFor(() => expect(screen.queryByTestId("poster")).toBeNull());
    // No "Couldn't remove friend".
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("leaves the profile as soon as the unfriend succeeds, before the pull", async () => {
    const router = await open("/friends");
    await openProfile("Jun");
    await pressRemoveFriend();
    // Hold the pull that drops Jun: the screen must not wait for it, or it
    // would repaint as "no longer friends" first.
    let release = () => {};
    net.server.holdPull = new Promise((r) => {
      release = r;
    });
    await answerSheet("Remove");
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(screen.queryByText("You're no longer friends")).toBeNull();
    net.server.holdPull = null;
    await act(async () => release());
    await waitFor(() => expect(screen.queryByTestId("poster")).toBeNull());
  });

  it("doesn't navigate when an unfriend finishes after you left the screen", async () => {
    let release = () => {};
    net.server.holdDelete = new Promise((r) => {
      release = r;
    });
    const router = await open("/friends");
    await openProfile("Jun");
    await pressRemoveFriend();
    await answerSheet("Remove");
    await act(async () => appRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    // The remove starts a pull right after its navigation decision, so wait
    // for that pull, then let everything after it settle.
    const pullsBefore = net.pulls();
    await act(async () => release());
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await act(async () => {});
    await waitFor(() => expect(screen.queryByTestId("poster")).toBeNull());
    expect(router.getPathname()).toBe("/friends");
  });

  it("doesn't navigate when an invite accept finishes after you left", async () => {
    let release = () => {};
    net.server.holdAccept = new Promise((r) => {
      release = r;
    });
    const router = await open("/friends");
    await screen.findByText(/Barbell Squat, 2 sets done$/);
    await act(async () =>
      appRouter.push(
        `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
      ),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    // "Not now" waits while the accept is in flight.
    expect(
      screen.getByRole("button", { name: "Not now" }).props.accessibilityState,
    ).toMatchObject({ disabled: true });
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

  it("says a workout went quiet without finishing, rather than looking finished", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    // No activity for over 3 hours and no finishedAt: no longer training now.
    live.startedAt = ago(4 * 60 + 20);
    live.updatedAt = ago(4 * 60);
    await open(`/friend-workout/${MIRA_WORKOUT}`);
    expect(await screen.findByText(/Not finished, 2 sets$/)).toBeTruthy();
    expect(screen.queryByText("Training now")).toBeNull();
  });

  it("shows 'Just started' once on a live card in the first minute", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries = [];
    live.startedAt = ago(0);
    live.updatedAt = ago(0);
    await open("/friends");
    expect(await screen.findByText("Training now")).toBeTruthy();
    expect(screen.getAllByText(/Just started/)).toHaveLength(1);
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
    expect(screen.getByLabelText("Legs, training now")).toBeTruthy();
  });

  describe("without a connection", () => {
    /** The dots and the rings, which have to agree. */
    const dots = () =>
      screen.container.queryAll((n) => {
        const style = StyleSheet.flatten(n.props.style) ?? {};
        return (
          style.backgroundColor === PALETTES.lite.light.accent &&
          style.width === 10 &&
          style.height === 10
        );
      }).length;
    let setScene: jest.SpiedFunction<typeof people.setScene>;
    beforeEach(() => {
      setScene = jest.spyOn(people, "setScene");
    });
    const rings = () =>
      setScene.mock.calls.at(-1)?.[0].figures.filter((f) => f.ring).length;
    const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

    it("stops saying a friend is training once the connection has been gone a while", async () => {
      await open("/friends");
      expect(await screen.findByText(/^Now, /)).toBeTruthy();
      expect(dots()).toBe(1);
      expect(rings()).toBe(1);

      await net.disconnect();
      await wait(LIVE_GRACE_MS - 1_000);
      expect(screen.getByText(/^Now, /)).toBeTruthy();
      expect(dots()).toBe(1);

      await wait(1_000);
      expect(screen.getByText("Last seen training")).toBeTruthy();
      expect(screen.queryByText(/^Now, /)).toBeNull();
      expect(dots()).toBe(0);
      expect(rings()).toBe(0);
      // No running clock, and nothing says "now" out loud either.
      expect(screen.queryByLabelText(/training now/)).toBeNull();
      expect(
        screen.getByRole("button", {
          name: /^Mira, last seen training, Legs, Barbell Squat, 2 sets done/,
        }),
      ).toBeTruthy();

      await net.reconnect();
      expect(await screen.findByText(/^Now, /)).toBeTruthy();
      expect(dots()).toBe(1);
      expect(rings()).toBe(1);
    });

    it("doesn't change anything during a short reconnect", async () => {
      await open("/friends");
      expect(await screen.findByText(/^Now, /)).toBeTruthy();
      const seen: number[] = [];
      await net.disconnect();
      seen.push(dots());
      for (let s = 0; s < 5; s++) {
        await wait(1_000);
        seen.push(dots());
      }
      await net.reconnect();
      seen.push(dots());
      await wait(LIVE_GRACE_MS * 2);
      seen.push(dots());
      expect(new Set(seen)).toEqual(new Set([1]));
      expect(screen.getByText(/^Now, /)).toBeTruthy();
    });

    it("doesn't bring the dot back for someone who finished meanwhile", async () => {
      await open("/friends");
      expect(await screen.findByText("Now, 20 min")).toBeTruthy();
      await net.disconnect();
      await wait(LIVE_GRACE_MS);
      const live = net.server.workouts[0];
      if (!live) throw new Error("fixture");
      live.finishedAt = ago(0);
      live.updatedAt = ago(0);
      // Holds the re-read, so the old rows are still up after the sync.
      let release = () => {};
      mockOverviewGate = new Promise((r) => {
        release = r;
      });
      await net.reconnect();
      expect(screen.getByText("Last seen training")).toBeTruthy();
      expect(dots()).toBe(0);
      await act(async () => release());
      mockOverviewGate = null;
      await waitFor(() =>
        expect(screen.queryByText("Last seen training")).toBeNull(),
      );
      expect(screen.queryByText("Now, 20 min")).toBeNull();
    });

    it("drops the dot on a friend's page and in their workout too", async () => {
      await open(`/friend/${MIRA}`);
      expect(await screen.findByText("Training now")).toBeTruthy();
      expect(rings()).toBe(1);
      await net.disconnect();
      await wait(LIVE_GRACE_MS);
      expect(screen.getByText("Last seen training")).toBeTruthy();
      expect(dots()).toBe(0);
      expect(rings()).toBe(0);

      await fireEvent.press(
        screen.getByRole("button", { name: /^Last seen training, Legs/ }),
      );
      expect(await screen.findByText("Latest set")).toBeTruthy();
      expect(screen.queryByLabelText("Legs, training now")).toBeNull();
      expect(screen.getByLabelText("Legs")).toBeTruthy();
      expect(screen.getByText("Last seen training")).toBeTruthy();
      expect(dots()).toBe(0);
      expect(rings()).toBe(0);
    });
  });

  it("opens a finished workout from the friends screen and reacts there", async () => {
    const router = await open("/friends");
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Jun, Push, / }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${JUN_WORKOUT}`),
    );
    expect(await screen.findByText("Push")).toBeTruthy();
    expect(screen.getByText("Zercher carry")).toBeTruthy();
    expect(screen.queryByText("Latest set")).toBeNull();
    expect(screen.queryByTestId("friend-panel")).toBeNull();
    expect(screen.getByLabelText(/^Set \d+, new best$/)).toBeTruthy();
    const pr = "Incline Dumbbell Press 65 kg × 5 PR";
    await pickEmoji(`React to ${pr}`, "React with 👏");
    expect(
      await screen.findByRole("button", {
        name: `Change your reaction to ${pr}`,
      }),
    ).toBeTruthy();
    expect(reactionRow(JUN_PR_SET)).toEqual({ emoji: "👏", removed: 0 });
    // Sets without a record or a reaction don't offer one.
    expect(
      screen.getAllByRole("button", { name: /reaction to|^React to / }),
    ).toHaveLength(2);
  });

  it("puts 24 between a workout's summary and its exercises", async () => {
    await open(`/friend-workout/${JUN_WORKOUT}`);
    expect(await screen.findByText("Push")).toBeTruthy();
    const [page] = screen.container.queryAll(
      (n) => StyleSheet.flatten(n.props.contentContainerStyle)?.gap === 24,
    );
    if (!page) throw new Error("nothing is 24 apart");
    expect(within(page).getByText("Push")).toBeTruthy();
    expect(within(page).getByText("Zercher carry")).toBeTruthy();
  });

  it("marks a new best and its reaction on a set, and puts no check on any", async () => {
    await open(`/friend-workout/${JUN_WORKOUT}`);
    expect(await screen.findByText("65 kg × 5")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("60 kg × 8")).toBeTruthy();
    // The icon font's glyphs are hidden from screen readers.
    const hidden = { includeHiddenElements: true };
    const glyph = (name: IconName) => String.fromCharCode(glyphs[name]);
    expect(
      within(screen.getByLabelText(/^Set \d+, new best$/)).getByText(
        glyph("arrow_upward"),
        hidden,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "React to Incline Dumbbell Press 65 kg × 5 PR",
      }),
    ).toBeTruthy();
    expect(screen.queryAllByText(glyph("check"), hidden)).toHaveLength(0);
  });

  it("reacts to a whole workout beside people who aren't your friends", async () => {
    const jun = net.server.workouts[1];
    const plainSet = jun?.entries[0]?.sets[0];
    if (!jun || !plainSet) throw new Error("fixture");
    const DEE = "0193c8a1-0000-7000-8000-0000000000d9";
    net.server.people = [{ userId: DEE, displayName: "Dee" }];
    jun.reactions = [
      { ownerId: MIRA, setId: null, emoji: "🔥" },
      { ownerId: DEE, setId: null, emoji: "🔥" },
      { ownerId: DEE, setId: plainSet.id, emoji: "🤯" },
    ].map((r, i) => ({
      id: `0193c8a1-0000-7000-8000-0000000000a${i}`,
      updatedAt: ago(60 - i),
      ...r,
    }));
    await open(`/friend-workout/${JUN_WORKOUT}`);

    const theirs = "Mira and Dee reacted 🔥";
    expect(await screen.findByRole("button", { name: theirs })).toBeTruthy();
    // Someone already reacted to this set, so it offers one without a record.
    expect(
      screen.getByRole("button", {
        name: "React to Incline Dumbbell Press 60 kg × 8",
      }),
    ).toBeTruthy();

    // Dee is a name in the list, with nothing to open.
    await fireEvent.press(screen.getByRole("button", { name: theirs }));
    expect(await screen.findByText("🔥 Mira, Dee")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dee" })).toBeNull();
    await fireEvent.press(
      screen.getByRole("button", { name: "React with 🔥" }),
    );
    const ours = "Mira, Dee and You reacted 🔥";
    expect(await screen.findByRole("button", { name: ours })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "React to this workout" }),
    ).toBeNull();
    const saved = () =>
      mockSqliteDb
        ?.prepare(
          "SELECT set_id, emoji, removed FROM reactions WHERE workout_id = ? AND owner_id = ?",
        )
        .get(JUN_WORKOUT, USER_ID);
    expect(saved()).toEqual({ set_id: null, emoji: "🔥", removed: 0 });

    await pickEmoji(ours, "Take back 🔥");
    expect(
      await screen.findByRole("button", { name: "React to this workout" }),
    ).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  const typeComment = async (text: string) =>
    fireEvent.changeText(await screen.findByLabelText("Add a comment"), text);
  const postButton = () => screen.getByRole("button", { name: "Post comment" });
  /** Every row measures at `y` in the list from here on. */
  const placeAt = (y: number) => {
    const list = ScrollView.prototype as unknown as {
      getInnerViewRef: jest.Mock;
      scrollTo: jest.Mock;
    };
    const row = View.prototype as unknown as { measureLayout: jest.Mock };
    list.getInnerViewRef.mockReturnValue({});
    list.scrollTo.mockClear();
    row.measureLayout.mockImplementation((_list, done) =>
      (done as (x: number, y: number) => void)(0, y),
    );
    return list;
  };

  it("comments on a friend's workout offline, sends it later and deletes it", async () => {
    const jun = net.server.workouts[1];
    if (!jun) throw new Error("fixture");
    jun.comments = [
      {
        id: "0193c8a1-0000-7000-8000-0000000000a9",
        ownerId: MIRA,
        text: "65 for five?",
        createdAt: ago(120),
      },
    ];
    await open(`/friend-workout/${JUN_WORKOUT}`);
    const theirs = "Mira, 2 h: 65 for five?";
    // Someone else's on a friend's workout can only be copied.
    await fireEvent.press(await screen.findByRole("button", { name: theirs }));
    expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete comment" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));

    // Blank or too long can't be sent. An emoji counts as one character.
    await typeComment("  ");
    expect(postButton()).toBeDisabled();
    await typeComment("💪".repeat(501));
    expect(screen.getByText("501 of 500")).toBeTruthy();
    expect(postButton()).toBeDisabled();
    await typeComment("💪".repeat(500));
    expect(postButton()).toBeEnabled();

    net.server.failPushes = true;
    await typeComment(" Leg day tomorrow then. ");
    await fireEvent.press(postButton());
    const sending = await screen.findByRole("button", {
      name: "You, Sending: Leg day tomorrow then.",
    });
    // It scrolls to your new comment once, and to nobody else's.
    const { scrollTo } = placeAt(900);
    await fireEvent(screen.getByRole("button", { name: theirs }), "layout");
    expect(scrollTo).not.toHaveBeenCalled();
    await fireEvent(sending, "layout");
    await fireEvent(sending, "layout");
    expect(scrollTo.mock.calls).toEqual([[{ y: 884 }]]);
    expect(screen.getByLabelText("Add a comment").props.value).toBe("");

    net.server.failPushes = false;
    await act(() => jest.advanceTimersByTimeAsync(60_000));
    await net.changed(JUN);
    const posted = await screen.findByRole("button", {
      name: /^You, (now|\d min): Leg day tomorrow then\.$/,
    });
    expect(jun.comments).toHaveLength(2);

    await fireEvent.press(posted);
    await fireEvent.press(
      screen.getByRole("button", { name: "Delete comment" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^You, / })).toBeNull(),
    );
    await act(() => jest.advanceTimersByTimeAsync(5_000));
    expect(jun.comments).toHaveLength(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("gives back a comment that wasn't posted, also after leaving and reopening the app", async () => {
    await open(`/friend-workout/${JUN_WORKOUT}`);
    const text = "Leg day tomorrow then.";
    await typeComment(text);
    // Jun hides the workout before the comment gets there.
    net.server.closedWorkouts.add(JUN_WORKOUT);
    net.server.workouts = net.server.workouts.filter(
      (w) => w.id !== JUN_WORKOUT,
    );
    net.server.deleted = [{ entity: "workout", id: JUN_WORKOUT, ownerId: JUN }];
    await fireEvent.press(postButton());
    await net.changed(JUN);
    expect(
      await screen.findByText("This workout is no longer available"),
    ).toBeTruthy();
    expect(screen.getByText("Not posted")).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();

    // It's on the friends screen too, since the workout can't be opened any more.
    await cleanup();
    await open("/friends");
    expect(await screen.findByText(text)).toBeTruthy();
    const copy = jest.spyOn(Clipboard, "setString");
    await fireEvent.press(screen.getByRole("button", { name: "Copy text" }));
    expect(copy).toHaveBeenCalledWith(text);
    await fireEvent.press(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(text)).toBeNull();
    await waitFor(() =>
      expect(mockKvStore.has("unposted-comments")).toBe(false),
    );
  });

  describe("a page whose first read fails", () => {
    const fail = () =>
      mockSqliteDb?.exec("ALTER TABLE workouts RENAME TO workouts_away");
    const recover = () =>
      mockSqliteDb?.exec("ALTER TABLE workouts_away RENAME TO workouts");

    it.each([
      ["/friends", "Couldn't load friends"],
      [`/friend/${JUN}`, "Couldn't load profile"],
      [`/compare/${JUN}`, "Couldn't compare"],
      [`/friend-workout/${JUN_WORKOUT}`, "Couldn't load workout"],
      ["/leaderboards", "Couldn't load leaderboard"],
      ["/achievements", "Couldn't load achievements"],
      ["/achievements/workouts", "Couldn't load achievements"],
      ["/recap", "Couldn't load your recap"],
      ["/recap/group", "Couldn't load this month"],
    ] as const)("%s says so and tries again", async (url, title) => {
      await open("/");
      await screen.findByRole("button", { name: "Choose a workout" });
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      fail();
      await act(async () => appRouter.push(url));
      expect(await screen.findByText(title)).toBeTruthy();
      expect(warn).toHaveBeenCalledWith(title, expect.anything());
      // Home, underneath, has alerts of its own.
      expect(alertSpy).not.toHaveBeenCalledWith(title, expect.anything());
      recover();
      await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByText(title)).toBeNull());
      await act(async () => {});
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(alertSpy).not.toHaveBeenCalledWith(title, expect.anything());
    });

    it("isn't there while the read is slow, and stays put while later ones fail", async () => {
      let reject = (_: Error) => {};
      mockBoardGate = new Promise<void>((_, r) => {
        reject = r;
      });
      jest.spyOn(console, "warn").mockImplementation(() => {});
      const announce = jest.spyOn(
        AccessibilityInfo,
        "announceForAccessibility",
      );
      // The preset's own mock keeps calls from earlier tests.
      announce.mockClear();
      await open("/leaderboards");
      await screen.findByRole("tab", { name: "7 days" });
      expect(screen.queryByText("Couldn't load leaderboard")).toBeNull();
      await act(async () => reject(new Error("disk")));
      expect(await screen.findByText("Couldn't load leaderboard")).toBeTruthy();
      // A sync reads again on its own, and that fails too.
      await net.changed(MIRA);
      expect(screen.getByText("Couldn't load leaderboard")).toBeTruthy();
      expect(announce).toHaveBeenCalledTimes(1);
      expect(alertSpy).not.toHaveBeenCalled();
      mockBoardGate = null;
      await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
    });

    it("keeps a friend's workout on screen when a later read fails", async () => {
      await open(`/friend-workout/${JUN_WORKOUT}`);
      await screen.findByRole("button", { name: "Save as routine" });
      jest.spyOn(console, "warn").mockImplementation(() => {});
      await act(async () => appRouter.push("/no/such/screen"));
      fail();
      await act(async () => appRouter.back());
      await waitFor(() =>
        expect(alertSpy).toHaveBeenCalledWith(
          "Couldn't load workout",
          "Leave this screen and come back to try again.",
        ),
      );
      expect(
        screen.getByRole("button", { name: "Save as routine" }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });
  });

  it("shows a missing workout without crashing", async () => {
    const router = await open(
      "/friend-workout/0193c8a1-0000-7000-8000-0000000000ff",
    );
    expect(
      await screen.findByText("This workout is no longer available"),
    ).toBeTruthy();
    // Home sits under a screen opened from a link, so Back lands there.
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("waits for a workout an alert opened before it synced", async () => {
    const late = net.server.workouts.find((w) => w.ownerId === JUN);
    if (!late) throw new Error("no workout to withhold");
    const all = net.server.workouts;
    net.server.workouts = all.filter((w) => w !== late);
    net.server.failPulls = true;
    await open(`/friend-workout/${late.id}`);
    expect(await screen.findByText("Loading workout…")).toBeTruthy();
    net.server.workouts = all;
    net.server.failPulls = false;
    await net.changed(JUN);
    await waitFor(() =>
      expect(screen.queryByText("Loading workout…")).toBeNull(),
    );
    expect(
      screen.queryByText("This workout is no longer available"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save as routine" }),
    ).toBeTruthy();
  });

  describe("inviting someone new without adding a friend", () => {
    const openNew = async () => {
      await open("/add-friend");
      await fireEvent.press(
        await screen.findByRole("tab", { name: "New to lite" }),
      );
    };
    const flip = () =>
      fireEvent.press(screen.getByRole("switch", { name: "Add as friend" }));
    const create = () =>
      fireEvent.press(
        screen.getByRole("button", { name: "Create sign-up invite" }),
      );
    const share = () =>
      fireEvent.press(screen.getByRole("button", { name: "Share invite" }));
    const isOn = () =>
      screen.getByRole("switch", { name: "Add as friend" }).props
        .accessibilityState.checked;

    it("is on at first, and says so when it's off", async () => {
      await openNew();
      expect(isOn()).toBe(true);
      expect(screen.getByText(/and you'll be friends\./)).toBeTruthy();
      await flip();
      expect(isOn()).toBe(false);
      expect(screen.getByText(/and you won't be friends\./)).toBeTruthy();
      await create();
      expect(await screen.findByText(PLAIN_CODE)).toBeTruthy();
      expect(net.server.serverInvites).toEqual([false]);
      await share();
      expect(shareSpy).toHaveBeenLastCalledWith({
        message: `Join me on lite: ${SERVER_URL}/join/${PLAIN_CODE}`,
      });
    });

    it("keeps each code with the choice it was made with", async () => {
      await openNew();
      await create();
      expect(await screen.findByText(FRIEND_CODE)).toBeTruthy();

      await flip();
      expect(screen.queryByText(FRIEND_CODE)).toBeNull();
      expect(screen.getByText(/you won't be friends/)).toBeTruthy();
      await create();
      expect(await screen.findByText(PLAIN_CODE)).toBeTruthy();

      await flip();
      expect(screen.queryByText(PLAIN_CODE)).toBeNull();
      expect(screen.getByText(FRIEND_CODE)).toBeTruthy();
      expect(screen.getByText(/you'll be friends/)).toBeTruthy();
      await share();
      expect(shareSpy).toHaveBeenLastCalledWith({
        message: `Join me on lite and we'll be friends: ${SERVER_URL}/join/${FRIEND_CODE}`,
      });
      expect(net.server.serverInvites).toEqual([true, false]);
    });

    it("puts a code that arrives after you flipped on its own side", async () => {
      let release = () => {};
      net.server.holdServerInvite = new Promise((r) => {
        release = r;
      });
      await openNew();
      await create();
      await flip();
      await act(async () => release());
      expect(screen.queryByText(FRIEND_CODE)).toBeNull();
      expect(
        screen.getByRole("button", { name: "Create sign-up invite" }),
      ).toBeTruthy();
      await flip();
      expect(await screen.findByText(FRIEND_CODE)).toBeTruthy();
    });

    it("shows no code when the server is too old to skip the friend", async () => {
      net.server.alwaysAddsFriend = true;
      await openNew();
      await flip();
      await create();
      expect(
        await screen.findByText(/This server always adds a friend\./),
      ).toBeTruthy();
      expect(screen.queryByLabelText(/^Sign-up code /)).toBeNull();
      expect(screen.queryByRole("button", { name: "Share invite" })).toBeNull();
      // Trying again would use up another of the week's invites.
      expect(
        screen.queryByRole("button", { name: "Create sign-up invite" }),
      ).toBeNull();
      expect(screen.queryByText(/you won't be friends/)).toBeNull();

      await flip();
      expect(screen.queryByText(/always adds a friend/)).toBeNull();
      expect(screen.getByText(/you'll be friends/)).toBeTruthy();
      await create();
      expect(await screen.findByText(FRIEND_CODE)).toBeTruthy();
    });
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

    // Server sign-up code. Making one keeps the link.
    await fireEvent.press(screen.getByRole("tab", { name: "New to lite" }));
    expect(screen.queryByText(link)).toBeNull();
    await fireEvent.press(
      screen.getByRole("button", { name: "Create sign-up invite" }),
    );
    expect(await screen.findByText("7KQ2M-XW9PD-0F3RT-HB8NC")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Share invite" }));
    expect(shareSpy).toHaveBeenLastCalledWith({
      message: `Join me on lite and we'll be friends: ${SERVER_URL}/join/7KQ2M-XW9PD-0F3RT-HB8NC`,
    });
    await fireEvent.press(screen.getByRole("tab", { name: "Already on lite" }));
    expect(screen.getByText(link)).toBeTruthy();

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

    expect(net.calls.some((c) => c.startsWith("GET /v1/invites/"))).toBe(false);

    // A whole link names who it's from before you accept. A half-typed code asks nothing.
    await fireEvent.changeText(input, INVITE_TOKEN.slice(0, 42));
    await fireEvent.changeText(input, link);
    expect(await screen.findByText("Sam wants to be friends")).toBeTruthy();
    expect(net.calls.filter((c) => c.startsWith("GET /v1/invites/"))).toEqual([
      `GET /v1/invites/${INVITE_TOKEN}`,
    ]);
    await fireEvent.press(acceptButton());
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
    expect(screen.queryByText("Sam wants to be friends")).toBeNull();
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);

    // Done goes back, and the pull after accepting lists Sam.
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await act(async () => {});
    expect(await everyone()).toContain("Sam");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("makes Accept invite the accent button only once something is typed", async () => {
    await open("/add-friend");
    const colors = PALETTES.lite.light;
    const button = () => screen.getByRole("button", { name: "Accept invite" });
    const look = () => StyleSheet.flatten(button().props.style);
    const label = () =>
      StyleSheet.flatten(screen.getByText("Accept invite").props.style);
    const input = await screen.findByLabelText("Invite link or code");

    // Muted text at full strength, so it can be read. A screen reader hears it's disabled.
    for (const nothing of ["", "  "]) {
      await fireEvent.changeText(input, nothing);
      expect(look().backgroundColor).toBeUndefined();
      expect(look().opacity).toBe(1);
      expect(label().color).toBe(colors.muted);
      expect(button().props.accessibilityState).toMatchObject({
        disabled: true,
      });
    }

    await fireEvent.changeText(input, "k");
    expect(look().backgroundColor).toBe(colors.accent);
    expect(label().color).toBe(colors.onAccent);
    expect(button().props.accessibilityState).toMatchObject({
      disabled: false,
    });
  });

  it("accepts an invite from a lite://invite deep link", async () => {
    const router = await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    expect(await screen.findByText("Sam wants to be friends")).toBeTruthy();
    expect(net.calls).toContain(`GET /v1/invites/${INVITE_TOKEN}`);
    await fireEvent(screen.getByTestId("invite-stage"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 230 } },
    });
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
    expect(screen.getByTestId("invite-stage")).toHaveStyle({ height: 230 });
    expect(router.getPathname()).toBe("/invite");
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    // Said once: Friends doesn't repeat it.
    await fireEvent.press(
      screen.getByRole("button", { name: "Go to friends" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    await act(async () => {});
    expect(await everyone()).toContain("Sam");
    expect(screen.queryByText("You and Sam are now friends")).toBeNull();
  });

  it("goes to Friends without 3D, and names the new friend there by their current display name", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await act(async () => glFailed(new Error("no GL")));
    const router = await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();

    const sam = net.server.owners.find((o) => o.userId === SAM);
    if (!sam) throw new Error("Sam isn't on the fake server");
    sam.displayName = "Samira";
    await net.changed(SAM);
    expect(
      await screen.findByText("You and Samira are now friends"),
    ).toBeTruthy();
  });

  it("goes to Friends when 3D fails before the answer comes", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    let release = () => {};
    net.server.holdAccept = new Promise((r) => {
      release = r;
    });
    const router = await open(
      `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Accept invite" }),
    );
    await act(async () => glFailed(new Error("no GL")));
    await act(async () => release());
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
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
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: "Go to friends" }),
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

  it("gives the Add friend sheet no padding of the frame's, so the two of you stand across all of it", async () => {
    await open("/add-friend");
    const sheet = await screen.findByTestId("add-friend-sheet");
    expect(StyleSheet.flatten(sheet.props.style)).toMatchObject({
      paddingHorizontal: 0,
      paddingTop: 0,
      paddingBottom: 0,
    });
  });

  it("closes the Add friend sheet on a drag down, unless an invite is typed in", async () => {
    await open("/add-friend");
    const input = await screen.findByLabelText("Invite link or code");
    await fireEvent.changeText(input, "https://");
    expect(sheetDrags()).toBe(false);
    await dragSheet(200);
    expect(screen.getByTestId("add-friend-sheet")).toBeTruthy();
    await fireEvent.changeText(input, "");
    expect(sheetDrags()).toBe(true);
    await dragSheet(200);
    await waitFor(() =>
      expect(screen.queryByTestId("add-friend-sheet")).toBeNull(),
    );
  });

  it.each([
    ["Already on lite", "Create invite link", "Invite link"],
    ["New to lite", "Create sign-up invite", /^Sign-up code /],
  ])(
    "keeps the Add friend sheet on a drag down once you've made an invite for someone %s",
    async (who, create, made) => {
      await open("/add-friend");
      await fireEvent.press(await screen.findByRole("tab", { name: who }));
      expect(sheetDrags()).toBe(true);
      await fireEvent.press(screen.getByRole("button", { name: create }));
      expect(await screen.findByLabelText(made)).toBeTruthy();
      expect(sheetDrags()).toBe(false);
      await dragSheet(200);
      expect(screen.getByLabelText(made)).toBeTruthy();
      // Tapping outside still closes it.
      await fireEvent.press(screen.getByTestId("add-friend-sheet-scrim"));
      await waitFor(() =>
        expect(screen.queryByTestId("add-friend-sheet")).toBeNull(),
      );
    },
  );

  it("keeps the Add friend sheet on a drag down while a code is made, and behind the other choice", async () => {
    let release = () => {};
    net.server.holdServerInvite = new Promise((r) => {
      release = r;
    });
    await open("/add-friend");
    const pick = async (name: string) =>
      fireEvent.press(await screen.findByRole("tab", { name }));
    await pick("New to lite");
    await fireEvent.press(
      screen.getByRole("button", { name: "Create sign-up invite" }),
    );
    expect(screen.queryByLabelText(/^Sign-up code /)).toBeNull();
    expect(sheetDrags()).toBe(false);
    await act(async () => release());
    expect(await screen.findByLabelText(/^Sign-up code /)).toBeTruthy();
    await pick("Already on lite");
    expect(sheetDrags()).toBe(false);
    await dragSheet(200);
    expect(screen.getByTestId("add-friend-sheet")).toBeTruthy();
  });

  it("drops the old error when the same invite works the second time", async () => {
    const error =
      "Couldn't reach the server. Check your connection and try again.";
    net.server.holdAccept = Promise.reject(new Error("offline"));
    net.server.holdAccept.catch(() => {});
    await open("/add-friend");
    const input = await screen.findByLabelText("Invite link or code");
    await fireEvent.changeText(input, `${SERVER_URL}/i/${INVITE_TOKEN}`);
    await fireEvent.press(
      screen.getByRole("button", { name: "Accept invite" }),
    );
    expect(await screen.findByText(error)).toBeTruthy();
    net.server.holdAccept = null;
    await fireEvent.press(
      screen.getByRole("button", { name: "Accept invite" }),
    );
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
    expect(screen.queryByText(error)).toBeNull();
  });

  it("accepts once when Go is pressed again while the first accept is in flight", async () => {
    let release = () => {};
    net.server.holdAccept = new Promise((r) => {
      release = r;
    });
    await open("/add-friend");
    const input = await screen.findByLabelText("Invite link or code");
    await fireEvent.changeText(input, `${SERVER_URL}/i/${INVITE_TOKEN}`);
    await fireEvent(input, "submitEditing");
    await fireEvent(input, "submitEditing");
    await act(async () => release());
    expect(await screen.findByText("You and Sam are now friends")).toBeTruthy();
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
        name: new RegExp(`^Jun, Push, ${byServer}, `),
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
    await fireEvent.press(
      await screen.findByRole("button", { name: "Go to friends" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/friends"));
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
    expect(await screen.findByText("Train with a friend")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Everyone" })).toBeNull();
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
        private: false,
        reactions: [],
        comments: [],
        entries: lifts.map(([exercise, kg, reps], i) =>
          entry(nextUuid(), exercise, i, [
            set(nextUuid(), 0, kg, reps, start - 10 - i),
          ]),
        ),
        ...extra,
      };
    }

    it("says when the latest live set is a record, and reacts to the live workout", async () => {
      const live = net.server.workouts[0];
      const liveSet = live?.entries[0]?.sets[1];
      if (!live || !liveSet) throw new Error("fixture");
      liveSet.prKinds = ["weight"];

      await open("/friends");
      expect(
        await screen.findByRole("button", {
          name: new RegExp(`^${LIVE}, .*New best$`),
        }),
      ).toBeTruthy();
      // The emoji under whoever trains are there already.
      await fireEvent.press(
        screen.getByRole("button", { name: "React with 🤯 to Mira's workout" }),
      );
      expect(
        await screen.findByRole("button", {
          name: "Take back 🤯 to Mira's workout",
        }),
      ).toBeTruthy();
      expect(workoutReactionRow(MIRA_WORKOUT)).toEqual({
        emoji: "🤯",
        removed: 0,
      });
    });

    it("waits for a new friend when an alert opens them before they've synced", async () => {
      const at = net.server.owners.findIndex((o) => o.userId === JUN);
      const [jun] = net.server.owners.splice(at, 1);
      await open("/");
      await screen.findByRole("button", { name: "Notifications" });
      if (jun) net.server.owners.push(jun);
      await act(async () => appRouter.push(`/friend/${JUN}`));
      expect(screen.queryByText("You're no longer friends")).toBeNull();
      expect(await screen.findByLabelText(/^Trained on /)).toBeTruthy();
    });

    describe("notifications", () => {
      const bell = (name: string) => screen.findByRole("button", { name });
      const titles = () =>
        screen.queryAllByRole("header", { name: /^(New|Earlier)$/ });
      const clear = (row: ReturnType<typeof screen.getByRole>) =>
        fireEvent(row, "accessibilityAction", {
          nativeEvent: { actionName: "clear" },
        });
      const marks = () =>
        net.pushedEntities.filter((e) => e === "inboxMark").length;

      /** Your workout from two days ago, on the server. */
      function mine(title = "Upper") {
        const w = finished(USER_ID, title, 2, [
          [exerciseId("Incline Dumbbell Press"), 50, 6],
        ]);
        net.server.workouts.push(w);
        return w;
      }
      const comment = (ownerId: Uuid, text: string, min: number) => ({
        id: nextUuid(),
        ownerId,
        text,
        createdAt: ago(min),
      });

      it("counts what's new on the bell, and lists it until you've seen it", async () => {
        const w = mine();
        const router = await open("/");
        // What the first sync brings isn't new.
        await bell("Notifications");
        jest.setSystemTime(NOW + 10 * 60_000);
        // Dee isn't your friend.
        const DEE = "0193c8a1-0000-7000-8000-0000000000d9";
        net.server.people = [{ userId: DEE, displayName: "Dee" }];
        w.reactions = [
          {
            id: nextUuid(),
            ownerId: MIRA,
            updatedAt: ago(-6),
            setId: null,
            emoji: "💪",
          },
        ];
        w.comments = [comment(JUN, "Dinner is on you.", -7)];
        const other = mine("Lower");
        other.comments = [comment(DEE, "Nice.", -8)];
        await net.changed(USER_ID);

        await fireEvent.press(await bell("Notifications, 2 new"));
        await waitFor(() =>
          expect(router.getPathname()).toBe("/notifications"),
        );
        expect(
          await screen.findByRole("button", {
            name: "New. Dee commented. Nice. 2 min",
          }),
        ).toBeTruthy();
        const upper =
          "Jun and Mira reacted and commented 💪. Dinner is on you. 3 min";
        expect(
          screen.getByRole("button", { name: `New. ${upper}` }),
        ).toBeTruthy();
        // They're read now, on your other phones too, and stay under New.
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(marks()).toBeGreaterThan(0);
        expect(
          screen.getByRole("button", { name: `New. ${upper}` }),
        ).toBeTruthy();

        await act(async () => appRouter.back());
        await fireEvent.press(await bell("Notifications"));
        await fireEvent.press(
          await screen.findByRole("button", { name: upper }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe(`/history/${w.id}`),
        );
      });

      // Android stops letters at a maximum and lets their line grow on.
      it("keeps the number on the bell small at 2x text", async () => {
        const before = Dimensions.get("window");
        const w = mine();
        await open("/");
        await bell("Notifications");
        jest.setSystemTime(NOW + 10 * 60_000);
        w.comments = [comment(JUN, "Nice.", -9)];
        await net.changed(USER_ID);
        await bell("Notifications, 1 new");
        await act(() =>
          Dimensions.set({ window: { ...before, fontScale: 2 } }),
        );
        const badge = screen.getByTestId("bell-count");
        const { height, bottom } = StyleSheet.flatten(badge.props.style);
        expect(height).toBeCloseTo(18 * 1.15);
        // The bell's top is 12 down its 48 button, so most of it stays clear.
        expect(48 - bottom).toBeLessThan(24);
        const number = within(badge).getByText("1").props;
        expect(number.allowFontScaling).toBe(false);
        expect(StyleSheet.flatten(number.style).lineHeight).toBeLessThan(
          height,
        );
        await act(() => Dimensions.set({ window: before }));
      });

      it("clears one, and brings it back with Undo until something saves it", async () => {
        mine().comments = [comment(JUN, "First", 30)];
        mine("Lower").comments = [comment(JUN, "Second", 20)];
        const router = await open("/notifications");
        const row = (text: string) =>
          screen.queryByRole("button", {
            name: new RegExp(`^Jun commented\\. ${text}\\.`),
          });
        await waitFor(() => expect(row("First")).toBeTruthy());

        await clear(row("First") as never);
        expect(row("First")).toBeNull();
        await fireEvent.press(screen.getByRole("button", { name: "Undo" }));
        expect(row("First")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(marks()).toBe(0);

        // Clearing the next saves the one before, and leaving saves the last.
        await clear(row("First") as never);
        await clear(row("Second") as never);
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(marks()).toBe(1);
        await act(async () => appRouter.replace("/"));
        await waitFor(() => expect(router.getPathname()).toBe("/"));
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(marks()).toBe(2);
        await act(async () => appRouter.push("/notifications"));
        await screen.findByRole("button", { name: /^Jun hit a PR/ });
        await act(() => jest.advanceTimersByTimeAsync(100));
        expect(row("First")).toBeNull();
        expect(row("Second")).toBeNull();
      });

      it("clears one you swipe far enough", async () => {
        const w = mine();
        w.comments = [comment(JUN, "Nice.", 30)];
        const router = await open("/notifications");
        const name = "Jun commented. Nice. 30 min";
        await screen.findByRole("button", { name });
        const drag = async (
          translationX: number,
          velocityX = 0,
          waitMs = 500,
        ) => {
          await act(async () => {
            const finger = createGestureController(`clear-cheer:${w.id}`);
            finger.begin();
            finger.activate({ translationX: 0 });
            finger.update({ translationX, velocityX });
            finger.end({ translationX, velocityX });
          });
          await act(() => jest.advanceTimersByTimeAsync(waitMs));
        };
        // A mouse that lets go also clicks. That isn't a tap on the row.
        await drag(-60, 0, 0);
        await fireEvent.press(screen.getByRole("button", { name }));
        await act(() => jest.advanceTimersByTimeAsync(500));
        expect(router.getPathname()).toBe("/notifications");
        expect(screen.getByRole("button", { name })).toBeTruthy();
        // Far, but on its way back.
        await drag(-140, 900);
        expect(screen.getByRole("button", { name })).toBeTruthy();
        await drag(-140);
        expect(screen.queryByRole("button", { name })).toBeNull();
        await fireEvent.press(screen.getByRole("button", { name: "Undo" }));

        // You leave while the row is still on its way out.
        await drag(140, 0, 20);
        await act(async () => appRouter.replace("/"));
        await act(() => jest.advanceTimersByTimeAsync(2_000));
        expect(marks()).toBe(1);
      });

      it("saves the last clear when you leave the app, and reads nothing for you there", async () => {
        const w = mine();
        w.comments = [comment(JUN, "First", 30)];
        const clearListed = jest.spyOn(PushNative, "clearListed");
        const setListVisible = jest.spyOn(PushNative, "setListVisible");
        const listen = jest.spyOn(AppState, "addEventListener");
        const appState = (state: "active" | "background") =>
          act(async () => {
            (AppState as { currentState: unknown }).currentState = state;
            for (const [event, heard] of listen.mock.calls)
              if (event === "change") heard(state);
          });
        await open("/notifications");
        const row = await screen.findByRole("button", {
          name: /^Jun commented/,
        });
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(setListVisible).toHaveBeenLastCalledWith(true);
        expect(clearListed).toHaveBeenCalled();
        await clear(row);
        expect(marks()).toBe(0);

        // A sync that ends just as you leave brings something nobody looked at.
        (AppState as { currentState: unknown }).currentState = "background";
        clearListed.mockClear();
        jest.setSystemTime(NOW + 10 * 60_000);
        mine("Lower").comments = [comment(JUN, "Second", -9)];
        await net.changed(USER_ID);
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(clearListed).not.toHaveBeenCalled();
        expect(marks()).toBe(0);

        await appState("background");
        expect(setListVisible).toHaveBeenLastCalledWith(false);
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        await appState("active");
        await act(() => jest.advanceTimersByTimeAsync(1_500));
        expect(marks()).toBe(2);
        expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

        // The list can't show what it can't sync, so alerts come again.
        net.server.failPulls = true;
        await net.changed(USER_ID);
        expect(setListVisible).toHaveBeenLastCalledWith(false);
        // Also when it was failing before you opened the list.
        await act(async () => appRouter.replace("/"));
        setListVisible.mockClear();
        await act(async () => appRouter.push("/notifications"));
        expect(setListVisible).toHaveBeenCalled();
        expect(setListVisible).not.toHaveBeenCalledWith(true);
      });

      it("keeps what lands on a row while it slides out", async () => {
        const w = mine();
        w.comments = [comment(JUN, "First", 30)];
        await open("/notifications");
        await screen.findByRole("button", { name: /^Jun commented/ });
        jest.setSystemTime(NOW + 10 * 60_000);
        w.comments.push(comment(MIRA, "Second", -9));
        await act(async () => {
          const finger = createGestureController(`clear-cheer:${w.id}`);
          finger.begin();
          finger.activate({ translationX: 0 });
          finger.end({ translationX: 200, velocityX: 0 });
        });
        await net.changed(USER_ID);
        await act(() => jest.advanceTimersByTimeAsync(2_000));
        expect(
          await screen.findByRole("button", {
            name: "New. Mira commented. Second. 1 min",
          }),
        ).toBeTruthy();
      });

      it("opens an answer and an accepted invite", async () => {
        const jun = net.server.workouts.find((w) => w.id === JUN_WORKOUT);
        jun?.comments.push(
          { ...comment(MIRA, "x", 50), ownerId: USER_ID, text: "How?" },
          comment(JUN, "Slowly.", 40),
        );
        const mira = net.server.owners.find((o) => o.userId === MIRA);
        Object.assign(mira ?? {}, { invited: true, friendsSince: ago(60) });
        const router = await open("/notifications");
        await fireEvent.press(
          await screen.findByRole("button", {
            name: "Jun answered on Push. Slowly. 40 min",
          }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe(`/friend-workout/${JUN_WORKOUT}`),
        );
        await act(async () => appRouter.back());
        await fireEvent.press(
          await screen.findByRole("button", {
            name: "Mira accepted your invite. 1 h",
          }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe(`/friend/${MIRA}`),
        );
      });

      it("has only what's new when a cleared workout gets something", async () => {
        const w = mine();
        w.comments = [comment(JUN, "First", 30)];
        await open("/notifications");
        await clear(
          await screen.findByRole("button", { name: /^Jun commented/ }),
        );
        jest.setSystemTime(NOW + 10 * 60_000);
        w.comments.push(comment(MIRA, "Second", -9));
        await net.changed(USER_ID);
        expect(
          await screen.findByRole("button", {
            name: "New. Mira commented. Second. 1 min",
          }),
        ).toBeTruthy();
      });

      it("leaves out the kinds you don't want, also after a restart", async () => {
        mine().comments = [comment(JUN, "Nice.", 30)];
        const pr = /^Jun hit a PR\. /;
        await open("/notifications");
        expect(await screen.findByRole("button", { name: pr })).toBeTruthy();
        await fireEvent.press(
          screen.getByRole("button", { name: "Choose your notifications" }),
        );
        await fireEvent(
          await screen.findByRole("switch", {
            name: "Friends' PRs in the list",
          }),
          "valueChange",
          false,
        );
        await waitFor(() =>
          expect(screen.queryByRole("button", { name: pr })).toBeNull(),
        );
        await act(() => jest.advanceTimersByTimeAsync(100));
        await cleanup();
        await open("/notifications");
        expect(
          await screen.findByRole("button", { name: /^Jun commented\. / }),
        ).toBeTruthy();
        expect(screen.queryByRole("button", { name: pr })).toBeNull();
      });

      it("says it's quiet when nothing happened", async () => {
        net.server.workouts = [];
        await open("/notifications");
        expect(await screen.findByText("Quiet so far")).toBeTruthy();
        expect(titles()).toHaveLength(0);
      });
    });

    it("shows times in a friend's best times", async () => {
      const plank = exerciseId("Plank");
      const hold = (workout: PullWorkout, durationS: number) => {
        const only = workout.entries[0]?.sets[0];
        if (!only) throw new Error("fixture");
        Object.assign(only, { weightG: null, reps: null, durationS });
        return only;
      };
      const junShort = finished(JUN, "Core", 3, [[plank, 0, 0]]);
      hold(junShort, 60);
      const junLong = finished(JUN, "Core", 5, [[plank, 0, 0]]);
      hold(junLong, 130);
      net.server.workouts.push(junShort, junLong);

      await open("/friends");
      await openProfile("Jun");
      expect(await screen.findByText("Best times")).toBeTruthy();
      expect(screen.getByLabelText("Plank, 2:10")).toBeTruthy();
      expect(screen.queryByLabelText("Plank, 1:00")).toBeNull();
      expect(screen.getByText("Best lifts")).toBeTruthy();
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
      expect(screen.getByText("Superset")).toBeTruthy();
      // One card holds the label and both exercises, with a line only under it.
      const linesOver = (text: string) => {
        const lines: unknown[] = [];
        for (let at = screen.getByText(text).parent; at; at = at.parent) {
          const style = StyleSheet.flatten(at.props.style) ?? {};
          expect(style.borderLeftWidth).toBeUndefined();
          if (style.borderBottomWidth) lines.push(at);
        }
        return lines;
      };
      const card = linesOver("Superset");
      expect(card).toHaveLength(1);
      const inCard = within(card[0] as Parameters<typeof within>[0]);
      expect(inCard.getByText("2 exercises, back to back")).toBeTruthy();
      expect(inCard.getByText("Slow negatives")).toBeTruthy();
      expect(inCard.getByText("Zercher carry")).toBeTruthy();
      linesOver("Felt strong today");
      expect(linesOver("Slow negatives")).toHaveLength(1);
      expect(linesOver("Zercher carry")).toHaveLength(1);
      expect(screen.getByText("RPE 8.5")).toBeTruthy();
      expect(screen.getByLabelText("Volume: 2,400 kg")).toBeTruthy();
      expect(screen.getByLabelText("Sets: 4")).toBeTruthy();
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
      await waitFor(() => expect(router.getPathname()).toBe("/workout"));
      const active = mockSqliteDb
        ?.prepare(
          "SELECT id, title FROM workouts WHERE owner_id = ? AND finished_at IS NULL",
        )
        .all(USER_ID) as { id: string; title: string }[];
      expect(active).toHaveLength(1);
      expect(active[0]?.title).toBe("Push");
      // The copy's sets start planned, so the workout screen shows them to log.
      expect(await screen.findByLabelText(/ 0 of 4 sets done/)).toBeTruthy();
      // Jun's custom exercise is cloned into yours, so the copy survives an unfriend.
      const custom = mockSqliteDb
        ?.prepare("SELECT name FROM custom_exercises WHERE owner_id = ?")
        .all(USER_ID) as { name: string }[];
      expect(custom.map((c) => c.name)).toEqual(["Zercher carry"]);
      await waitFor(() => expect(net.pushedEntities).toContain("workout"));
      expect(net.pushedEntities).toContain("customExercise");
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it("explains instead of copying when you're already in a workout", async () => {
      const router = await open(`/friend-workout/${JUN_WORKOUT}`);
      const copy = await screen.findByRole("button", {
        name: "Copy Jun's workout and start it",
      });
      await fireEvent.press(copy);
      await waitFor(() => expect(router.getPathname()).toBe("/workout"));
      await act(async () => appRouter.push(`/friend-workout/${JUN_WORKOUT}`));
      await fireEvent.press(
        await screen.findByRole("button", {
          name: "Copy Jun's workout and start it",
        }),
      );
      await waitFor(() =>
        expect(askedOnSheet()).toEqual({
          title: "Go to your current workout?",
          message: "Finish or discard it before copying this one.",
        }),
      );
      const count = mockSqliteDb
        ?.prepare(
          "SELECT COUNT(*) AS n FROM workouts WHERE owner_id = ? AND finished_at IS NULL",
        )
        .get(USER_ID) as { n: number };
      expect(count.n).toBe(1);
      // "Go to workout" takes you to the one you're in.
      await answerSheet("Go to workout");
      await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    });

    it("shows no raw error when a copy fails for an unknown reason", async () => {
      await open(`/friend-workout/${JUN_WORKOUT}`);
      const copy = await screen.findByRole("button", {
        name: "Copy Jun's workout and start it",
      });
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      mockSqliteDb?.exec(
        "CREATE TRIGGER full BEFORE INSERT ON workouts BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      await fireEvent.press(copy);
      await waitFor(() =>
        expect(alertSpy.mock.calls).toEqual([
          ["Couldn't copy workout", undefined],
        ]),
      );
      expect(warn).toHaveBeenCalledWith(
        "Couldn't copy workout",
        expect.objectContaining({
          message: expect.stringContaining("disk full"),
        }),
      );
    });

    it("saves a friend's workout as a routine and says what it added", async () => {
      await open(`/friend-workout/${JUN_WORKOUT}`);
      await fireEvent.press(
        await screen.findByRole("button", { name: "Save as routine" }),
      );
      await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
      const [title, message] = alertSpy.mock.calls[0] ?? [];
      expect(title).toBe("Saved as routine");
      expect(message).toBe(
        '"Push" is in your routines with 2 exercises and 4 sets.\n\n1 custom exercise was added to your exercises.',
      );
      const routines = mockSqliteDb
        ?.prepare("SELECT name FROM routines WHERE owner_id = ?")
        .all(USER_ID) as { name: string }[];
      expect(routines.map((r) => r.name)).toEqual(["Push"]);
      await waitFor(() => expect(net.pushedEntities).toContain("routine"));
    });

    describe("in 3D", () => {
      it("opens the workout of someone training, with their latest set", async () => {
        const router = await open("/friends");
        expect(await screen.findByTestId("live-stage")).toBeTruthy();
        await fireEvent.press(
          await screen.findByRole("button", { name: new RegExp(`^${LIVE}`) }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
        );
        expect(await screen.findByText("Latest set")).toBeTruthy();
        expect(
          screen.getByRole("adjustable", {
            name: /^Mira\. Lit up: .*Quadriceps/,
          }),
        ).toBeTruthy();
      });

      it("shows a friend who starts while a page too short to scroll is open, and stops once scrolled away", async () => {
        const setScene = jest.spyOn(people, "setScene");
        const on = () => setScene.mock.lastCall?.[0].figures.map((f) => f.id);
        const [live] = net.server.workouts.splice(0, 1);
        if (!live) throw new Error("fixture");
        await open("/friends");
        expect(await screen.findByTestId("poster")).toBeTruthy();
        expect(screen.queryByTestId("live-stage")).toBeNull();

        net.server.workouts.unshift({ ...live, updatedAt: ago(0) });
        await net.changed(MIRA);
        const live3d = await screen.findByTestId("live");
        await waitFor(() => expect(on()).toEqual([MIRA]));

        await fireEvent(live3d, "layout", {
          nativeEvent: { layout: { x: 0, y: 120, width: 400, height: 380 } },
        });
        const scrollTo = (y: number) =>
          fireEvent.scroll(screen.getByTestId("friends"), {
            nativeEvent: {
              contentOffset: { x: 0, y },
              contentSize: { width: 400, height: 3000 },
              layoutMeasurement: { width: 400, height: 800 },
            },
          });
        const gone = jest.spyOn(people, "reset").mockClear();
        await scrollTo(499);
        expect(gone).not.toHaveBeenCalled();
        setScene.mockClear();
        await scrollTo(501);
        expect(gone).toHaveBeenCalledTimes(1);
        await scrollTo(0);
        expect(on()).toEqual([MIRA]);
      });

      it("gets a friend going again with a set at the same weight", async () => {
        const wake = jest.spyOn(people, "wake");
        await open(`/friend-workout/${MIRA_WORKOUT}`);
        expect(await screen.findByText("Latest set")).toBeTruthy();
        const live = net.server.workouts[0];
        if (!live) throw new Error("fixture");
        live.updatedAt = ago(0);
        await net.changed(MIRA);
        wake.mockClear();
        live.entries[0]?.sets.push(set(nextUuid(), 2, 80, 5, 0));
        live.updatedAt = ago(-1);
        await net.changed(MIRA);
        expect(await screen.findByText("3 sets")).toBeTruthy();
        expect(wake).toHaveBeenCalled();
      });

      it("leaves an outline where a friend will stand, then you high five", async () => {
        const setScene = jest.spyOn(people, "setScene");
        const pair = () =>
          setScene.mock.lastCall?.[0].figures.map((f) => [
            f.person.id,
            !!f.ghost,
            f.move,
          ]);
        net.server.owners = net.server.owners.filter((o) => o.self);
        await open("/friends");
        expect(await screen.findByText("Train with a friend")).toBeTruthy();
        const outline = [
          [USER_ID, false, "offer"],
          [USER_ID, true, "offer"],
        ];
        await waitFor(() => expect(pair()).toEqual(outline));

        await act(async () => appRouter.push("/add-friend"));
        const input = await screen.findByLabelText("Invite link or code");
        await waitFor(() => expect(pair()).toEqual(outline));
        await fireEvent.changeText(input, `${SERVER_URL}/i/${INVITE_TOKEN}`);
        await fireEvent.press(
          screen.getByRole("button", { name: "Accept invite" }),
        );
        await waitFor(() =>
          expect(pair()).toEqual([
            [USER_ID, false, "five"],
            [SAM, false, "five"],
          ]),
        );
      });

      it("says you're friends out loud, and leaves the keyboard alone once you've left", async () => {
        const say = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
        const dismiss = jest.spyOn(Keyboard, "dismiss");
        const accept = async () => {
          await fireEvent.changeText(
            await screen.findByLabelText("Invite link or code"),
            `${SERVER_URL}/i/${INVITE_TOKEN}`,
          );
          await fireEvent.press(
            screen.getByRole("button", { name: "Accept invite" }),
          );
        };
        const router = await open("/friends");
        await act(async () => appRouter.push("/add-friend"));
        await accept();
        await waitFor(() =>
          expect(say).toHaveBeenCalledWith("You and Sam are now friends"),
        );
        expect(dismiss).toHaveBeenCalled();

        let release = () => {};
        net.server.holdAccept = new Promise((r) => {
          release = r;
        });
        await accept();
        await fireEvent.press(screen.getByRole("button", { name: "Done" }));
        await waitFor(() => expect(router.getPathname()).toBe("/friends"));
        say.mockClear();
        dismiss.mockClear();
        await act(async () => release());
        await waitFor(() =>
          expect(net.calls.filter((c) => c.endsWith("/accept"))).toHaveLength(
            2,
          ),
        );
        expect(say).not.toHaveBeenCalled();
        expect(dismiss).not.toHaveBeenCalled();
      });

      it("keeps what you typed next, and what you typed before another invite covered it", async () => {
        const field = () => screen.findByLabelText("Invite link or code");
        await open("/friends");
        await act(async () => appRouter.push("/add-friend"));
        let release = () => {};
        net.server.holdAccept = new Promise((r) => {
          release = r;
        });
        await fireEvent.changeText(
          await field(),
          `${SERVER_URL}/i/${INVITE_TOKEN}`,
        );
        await fireEvent.press(
          screen.getByRole("button", { name: "Accept invite" }),
        );
        await fireEvent.changeText(await field(), "another");
        await act(async () => release());
        expect(
          await screen.findByText("You and Sam are now friends"),
        ).toBeTruthy();
        expect((await field()).props.value).toBe("another");

        await act(async () =>
          appRouter.push(
            `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
          ),
        );
        await waitFor(() =>
          expect(screen.queryByLabelText("Invite link or code")).toBeNull(),
        );
        await act(async () => appRouter.back());
        expect((await field()).props.value).toBe("another");
      });

      it("keeps the link and the code you made while another invite covers it", async () => {
        await open("/friends");
        await act(async () => appRouter.push("/add-friend"));
        await fireEvent.press(
          await screen.findByRole("button", { name: "Create invite link" }),
        );
        const link = (await screen.findByLabelText("Invite link")).props
          .children;
        await fireEvent.press(screen.getByText("New to lite"));
        await fireEvent.press(
          screen.getByRole("button", { name: "Create sign-up invite" }),
        );
        const code = await screen.findByLabelText(/^Sign-up code /);

        await act(async () =>
          appRouter.push(
            `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
          ),
        );
        await waitFor(() =>
          expect(screen.queryByLabelText(/^Sign-up code /)).toBeNull(),
        );
        await act(async () => appRouter.back());
        expect(
          await screen.findByLabelText(code.props.accessibilityLabel),
        ).toBeTruthy();
        await fireEvent.press(screen.getByText("Already on lite"));
        expect(
          (await screen.findByLabelText("Invite link")).props.children,
        ).toBe(link);
      });

      it("lets them stand there a moment, then buzzes when your hands meet", async () => {
        jest
          .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
          .mockResolvedValue(false);
        const seen: string[] = [];
        jest.spyOn(people, "setScene").mockImplementation((scene) => {
          const sam = scene.figures.find((f) => f.id === SAM);
          if (sam?.move && seen.at(-1) !== sam.move) seen.push(sam.move);
        });
        const buzz = jest.spyOn(Haptic, "confirm").mockImplementation(() => {
          seen.push("buzz");
        });
        await open("/add-friend");
        await fireEvent.changeText(
          await screen.findByLabelText("Invite link or code"),
          `${SERVER_URL}/i/${INVITE_TOKEN}`,
        );
        await fireEvent.press(
          screen.getByRole("button", { name: "Accept invite" }),
        );
        await waitFor(() => expect(buzz).toHaveBeenCalled(), { timeout: 3000 });
        expect(seen).toEqual(["offer", "five", "buzz"]);
      });

      it("doesn't buzz when you leave the app before your hands meet", async () => {
        jest
          .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
          .mockResolvedValue(false);
        const setScene = jest.spyOn(people, "setScene");
        const sam = () =>
          setScene.mock.lastCall?.[0].figures.find((f) => f.id === SAM);
        const listen = jest.spyOn(AppState, "addEventListener");
        const buzz = jest.spyOn(Haptic, "confirm").mockImplementation(() => {});
        await open("/add-friend");
        await fireEvent.changeText(
          await screen.findByLabelText("Invite link or code"),
          `${SERVER_URL}/i/${INVITE_TOKEN}`,
        );
        const before = listen.mock.calls.length;
        await fireEvent.press(
          screen.getByRole("button", { name: "Accept invite" }),
        );
        await waitFor(() => expect(sam()?.move).toBe("five"));
        await act(async () => {
          // Only the high five's, so the sync carries on.
          for (const [event, told] of listen.mock.calls.slice(before))
            if (event === "change") told("background");
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(3000);
        });
        expect(buzz).not.toHaveBeenCalled();
      });

      it("doesn't buzz when the answer comes while you're away", async () => {
        const buzz = jest.spyOn(Haptic, "confirm").mockImplementation(() => {});
        await open("/add-friend");
        let release = () => {};
        net.server.holdAccept = new Promise((r) => {
          release = r;
        });
        await fireEvent.changeText(
          await screen.findByLabelText("Invite link or code"),
          `${SERVER_URL}/i/${INVITE_TOKEN}`,
        );
        await fireEvent.press(
          screen.getByRole("button", { name: "Accept invite" }),
        );
        (AppState as { currentState: unknown }).currentState = "background";
        await act(async () => release());
        expect(
          await screen.findByText("You and Sam are now friends"),
        ).toBeTruthy();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(3000);
        });
        expect(buzz).not.toHaveBeenCalled();
      });

      it("shows who sent an invite the way they'll look on Friends", async () => {
        const setScene = jest.spyOn(people, "setScene");
        const sam = () =>
          setScene.mock.lastCall?.[0].figures.find((f) => f.id === SAM);
        await open(
          `/invite?server=${encodeURIComponent(SERVER_URL)}&token=${INVITE_TOKEN}`,
        );
        await waitFor(() => expect(sam()?.move).toBe("offer"));
        const before = sam()?.person;
        await fireEvent.press(
          await screen.findByRole("button", { name: "Accept invite" }),
        );
        await waitFor(() => expect(sam()?.move).toBe("five"));
        await fireEvent.press(
          await screen.findByRole("button", { name: "Go to friends" }),
        );
        // Sam starts training, and stands at the top.
        net.server.workouts.push({
          ...finished(SAM, "Legs", 0, [[exerciseId("Barbell Squat"), 60, 5]]),
          startedAt: ago(10),
          updatedAt: ago(-1),
          finishedAt: null,
        });
        await net.changed(SAM);
        await fireEvent.press(
          await screen.findByRole("button", { name: /^Show Sam, / }),
        );
        await waitFor(() => expect(sam()?.move).not.toBe("five"));
        await waitFor(() => expect(sam()?.person).toBe(before));
      });

      it("leaves the figures out when 3D doesn't work", async () => {
        jest.spyOn(console, "warn").mockImplementation(() => {});
        await act(async () => glFailed(new Error("no GL")));
        try {
          await open("/friends");
          expect(await screen.findByText("Now, 20 min")).toBeTruthy();
          expect(screen.queryByTestId("live-stage")).toBeNull();
          await act(async () => appRouter.push(`/friend/${JUN}`));
          expect(await screen.findByText("Best lifts")).toBeTruthy();
          expect(screen.queryByTestId("friend-panel")).toBeNull();
          await act(async () =>
            appRouter.push(`/friend-workout/${MIRA_WORKOUT}`),
          );
          expect(
            await screen.findByLabelText("Legs, training now"),
          ).toBeTruthy();
          expect(screen.queryByTestId("friend-panel")).toBeNull();
        } finally {
          await act(async () => forgetGlFailure());
        }
      });
    });

    it("opens a friend's profile with streak, calendar, best lifts and paged history", async () => {
      const bench = exerciseId("Barbell Bench Press - Medium Grip");
      // 25 more workouts every other day, so history needs a second page.
      for (let i = 0; i < 25; i++)
        net.server.workouts.push(
          finished(JUN, `Session ${i + 1}`, 2 + i * 2, [[bench, 60 + i, 5]]),
        );
      const router = await open("/friends");
      await openProfile("Jun");
      await waitFor(() => expect(router.getPathname()).toBe(`/friend/${JUN}`));
      expect(
        await screen.findByLabelText(/^Current streak: \d+ weeks? in a row$/),
      ).toBeTruthy();
      expect(
        screen.getByLabelText(/^Trained on \d+ days of the last 90$/),
      ).toBeTruthy();
      expect(screen.getByLabelText("Workouts: 26")).toBeTruthy();
      expect(screen.getByText("Trained lately")).toBeTruthy();
      expect(
        screen.getByRole("adjustable", {
          name: /^Jun\. Lit up: .*Chest/,
        }),
      ).toBeTruthy();
      expect(screen.getByText("Best lifts")).toBeTruthy();
      expect(screen.queryByText("Best times")).toBeNull();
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
      expect(screen.getByText("Exercises you both do")).toBeTruthy();
      expect(screen.getByText("Muscles trained")).toBeTruthy();
      // Best set is by estimated max: Jun's 60 kg × 8 beats their 65 kg × 5,
      // and your 55 kg × 5, in the last 30 days.
      expect(
        screen.getByLabelText(
          "Jun: best 60 kg × 8, Estimated max 76 kg, 3 sets, ahead",
        ),
      ).toBeTruthy();
      // In words, not a colour, and only on the side that leads.
      expect(
        within(screen.getByLabelText(/^Jun: best/)).getByText(", ahead"),
      ).toBeTruthy();
      expect(screen.getAllByText(", ahead")).toHaveLength(1);
      // The name gives way, so "ahead" still shows beside a long one.
      const name = () =>
        within(screen.getByLabelText(/^Jun: best/)).getByText("Jun");
      expect(StyleSheet.flatten(name().props.style).flexShrink).toBe(1);
      // Large text wraps it. At the normal size it stays on one line.
      const before = Dimensions.get("window");
      for (const [fontScale, lines] of [
        [2, undefined],
        [1, 1],
      ] as const) {
        await act(() => Dimensions.set({ window: { ...before, fontScale } }));
        expect(name().props.numberOfLines).toBe(lines);
      }
      await act(() => Dimensions.set({ window: before }));
      for (const side of [/^You: best/, /^Jun: best/])
        expect(
          StyleSheet.flatten(screen.getByLabelText(side).props.style),
        ).not.toHaveProperty("borderLeftWidth");

      await fireEvent.press(screen.getByRole("tab", { name: "All time" }));
      expect(
        await screen.findByLabelText("Workouts: you 2, Jun 1"),
      ).toBeTruthy();
      // Your older 70 kg set now counts and leads.
      expect(
        screen.getByLabelText(
          /^You: best 70 kg × 5, Estimated max [\d.]+ kg, 2 sets, ahead$/,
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
        await screen.findByRole("button", { name: "Leaderboards" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/leaderboards"));
      // Two workouts beat Jun's one; Mira's live workout isn't finished.
      expect(
        await screen.findByLabelText(/^Rank 1, You, 2 workouts,/),
      ).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 2, Jun, 1 workout,/)).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 3, Mira, 0 workouts,/)).toBeTruthy();

      await fireEvent.press(screen.getByRole("tab", { name: "Exercise" }));
      // The name is part of the button, and "Cancel" closes the search again.
      const pick = await screen.findByRole("button", {
        name: /^Change exercise, ./,
      });
      const name = String(pick.props.accessibilityLabel).replace(
        "Change exercise, ",
        "",
      );
      // One target: no second button for the word at its end.
      expect(screen.getAllByRole("button", { name: /^Change/ })).toHaveLength(
        1,
      );
      const buzz = jest.spyOn(Haptic, "tap");
      await fireEvent.press(within(pick).getByText(name));
      expect(buzz).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText("Search exercises")).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /^Cancel/ })).toHaveLength(
        1,
      );
      await fireEvent.press(screen.getByText("Cancel"));
      expect(screen.queryByLabelText("Search exercises")).toBeNull();
      await fireEvent.press(screen.getByText("Change"));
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
          /^Rank 1, You, 100 kg × 5 Estimated max [\d.]+ kg, 2 sets$/,
        ),
      ).toBeTruthy();
      expect(screen.queryByLabelText(/^Rank 2,/)).toBeNull();
    });

    it.each([
      [1, "beside", undefined],
      [Math.fround(1.3), "under", "100%"],
      [2, "under", "100%"],
    ])(
      "at %sx text, shows a whole estimated max %s the name",
      async (fontScale, _place, width) => {
        const real = Dimensions.get;
        const get = jest.spyOn(Dimensions, "get").mockImplementation((of) => ({
          ...real.call(Dimensions, of),
          fontScale,
        }));
        const check = async () => {
          const [label] = await screen.findAllByText(
            /^Estimated max [\d.]+ kg$/,
          );
          expect(label?.props.numberOfLines).toBeUndefined();
          const box = StyleSheet.flatten(label?.parent?.props.style);
          expect(box.width).toBe(width);
          expect(box.maxWidth).toBe(width ? undefined : "45%");
        };
        // The board opens on the bench press.
        const bench = exerciseId("Barbell Bench Press - Medium Grip");
        net.server.workouts.push(
          finished(USER_ID, "Push", 2, [[bench, 100, 5]]),
        );
        try {
          await open(`/friend/${JUN}`);
          await check();
          await act(async () => appRouter.replace("/leaderboards"));
          await fireEvent.press(
            await screen.findByRole("tab", { name: "Exercise" }),
          );
          await check();
        } finally {
          get.mockRestore();
        }
      },
    );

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
        private: false,
        reactions: [],
        comments: [],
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

    it("hides a just-removed friend across Friends, leaderboards, profile and compare before pull lands", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(finished(USER_ID, "Upper", 3, [[bench, 50, 5]]));
      const router = await open(`/friend/${JUN}`);
      expect(
        await screen.findByRole("button", { name: /^More for / }),
      ).toBeTruthy();
      // Removing succeeds on the server, then pulls fail so Jun stays in local owners.
      net.server.failPulls = true;
      await pressRemoveFriend();
      await answerSheet("Remove");
      await waitFor(() => expect(router.getPathname()).toBe("/friends"));

      expect(await everyone()).toEqual(["Mira"]);
      await closeSheet();
      expect(screen.queryByTestId("poster")).toBeNull();

      // Leaderboards screen hides Jun and recomputes ranks cleanly.
      await fireEvent.press(
        screen.getByRole("button", { name: "Leaderboards" }),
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
      await act(async () => appRouter.push(`/friend-workout/${JUN_WORKOUT}`));
      expect(
        await screen.findByText("This workout is no longer available"),
      ).toBeTruthy();
    });

    describe("a leaderboard while another one is read", () => {
      /** Holds the leaderboard reads until one of the returned functions runs. */
      function holdBoard() {
        let release = () => {};
        let fail = (_: Error) => {};
        mockBoardGate = new Promise<void>((resolve, reject) => {
          release = resolve;
          fail = reject;
        });
        return {
          release: () => act(async () => release()),
          fail: () => act(async () => fail(new Error("disk"))),
        };
      }
      const tap = (name: string) =>
        fireEvent.press(screen.getByRole("tab", { name }));

      it("keeps the last window's rows, then swaps them", async () => {
        const bench = exerciseId("Incline Dumbbell Press");
        net.server.workouts.push(
          // Ten days ago, so it counts in 30 days and not in 7.
          finished(USER_ID, "Upper", 10, [[bench, 50, 5]]),
        );
        await open("/leaderboards");
        const month = /, You, 1 workout,/;
        expect(await screen.findByLabelText(month)).toBeTruthy();

        const read = holdBoard();
        await tap("7 days");
        expect(screen.getByLabelText(month)).toBeTruthy();
        await read.release();
        expect(await screen.findByLabelText(/, You, 0 workouts,/)).toBeTruthy();
        expect(screen.queryByLabelText(month)).toBeNull();
      });

      it("drops the rows when the new window can't be read", async () => {
        await open("/leaderboards");
        expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
        const read = holdBoard();
        await tap("7 days");
        expect(screen.getByLabelText(/^Rank 1, /)).toBeTruthy();
        await read.fail();
        await waitFor(() =>
          expect(screen.queryByLabelText(/^Rank 1, /)).toBeNull(),
        );
        // The page says so, with no alert over an empty board.
        const failed = () => screen.queryByText("Couldn't load leaderboard");
        expect(failed()).toBeTruthy();
        expect(alertSpy).not.toHaveBeenCalled();
        mockBoardGate = null;
        await fireEvent.press(
          screen.getByRole("button", { name: "Try again" }),
        );
        expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
        expect(failed()).toBeNull();

        // So does the next window that can be read.
        const next = holdBoard();
        await tap("90 days");
        await next.fail();
        await waitFor(() => expect(failed()).toBeTruthy());
        mockBoardGate = null;
        await tap("30 days");
        expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
        expect(failed()).toBeNull();
      });

      it("keeps the rows after a failed re-read, until the next window is read", async () => {
        await open("/leaderboards");
        expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
        const again = holdBoard();
        await net.changed(MIRA);
        await again.fail();
        await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
        expect(screen.getByLabelText(/^Rank 1, /)).toBeTruthy();

        const read = holdBoard();
        await tap("7 days");
        expect(screen.getByLabelText(/^Rank 1, /)).toBeTruthy();
        // A second failure in a row alerts nobody, and swaps the rows for "Try again".
        await read.fail();
        await waitFor(() =>
          expect(screen.queryByLabelText(/^Rank 1, /)).toBeNull(),
        );
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
        expect(alertSpy).toHaveBeenCalledTimes(1);
      });

      it("titles an exercise's board after the exercise it's about", async () => {
        const title = (name: string) => screen.queryByRole("header", { name });
        await open("/leaderboards");
        await tap("Exercise");
        const bench = "Barbell Bench Press - Medium Grip";
        expect(await screen.findByRole("header", { name: bench })).toBeTruthy();

        const read = holdBoard();
        await fireEvent.press(
          screen.getByRole("button", { name: "Barbell Squat" }),
        );
        expect(
          screen.getByRole("button", {
            name: "Change exercise, Barbell Squat",
          }),
        ).toBeTruthy();
        expect(title(bench)).toBeTruthy();
        expect(title("Barbell Squat")).toBeNull();
        await read.release();
        expect(
          await screen.findByRole("header", { name: "Barbell Squat" }),
        ).toBeTruthy();
        expect(title(bench)).toBeNull();

        const range = holdBoard();
        await tap("30 days");
        expect(title("Barbell Squat")).toBeTruthy();
        await range.fail();
        await waitFor(() => expect(title("Barbell Squat")).toBeNull());
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      });

      it("alerts when a window it still has can't be read again", async () => {
        const retry = () => screen.queryByRole("button", { name: "Try again" });
        await open("/leaderboards");
        expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
        const read = holdBoard();
        await tap("7 days");
        await read.fail();
        await waitFor(() => expect(retry()).toBeTruthy());
        expect(alertSpy).not.toHaveBeenCalled();

        // The 30 days' rows come back, and stay when their own re-read fails.
        const again = holdBoard();
        await tap("30 days");
        expect(await screen.findByLabelText(/^Rank 1, /)).toBeTruthy();
        await again.fail();
        await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
        expect(screen.getByLabelText(/^Rank 1, /)).toBeTruthy();
        expect(retry()).toBeNull();
      });
    });

    it("shows the compare empty state when neither lifter trained in the selected range", async () => {
      // Remove Jun's recent workout so neither lifter has a workout in the last 30 days.
      net.server.workouts = net.server.workouts.filter(
        (w) => w.id !== JUN_WORKOUT,
      );
      await open(`/compare/${JUN}`);
      expect(
        await screen.findByText(
          "Neither of you finished a workout in this range. Try a longer one.",
        ),
      ).toBeTruthy();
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

    it("opens your month from Home, steps back a month, and opens the year", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(
        // Private ones count in your own recap.
        finished(USER_ID, "Push", 3, [[bench, 60, 5]], { private: true }),
        finished(USER_ID, "Push", 5, [[bench, 50, 5]]),
        finished(USER_ID, "Push", 40, [[bench, 40, 5]]),
      );
      const router = await open("/");
      await fireEvent.press(
        await screen.findByRole("button", { name: "June" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/recap"));
      expect(
        await screen.findByRole("header", { name: "June so far" }),
      ).toBeTruthy();
      // Two workouts say nothing against the month before.
      expect(screen.getByLabelText("2 workouts")).toBeTruthy();
      expect(screen.getByLabelText("Trained on 2 days: 10, 12")).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: "Incline Dumbbell Press, 60 kg for 5",
        }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();

      await fireEvent.press(
        screen.getByRole("button", { name: "Previous month" }),
      );
      expect(
        await screen.findByLabelText("1 workout, Your first month"),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Previous month" }),
      ).toBeDisabled();

      await fireEvent.press(screen.getByRole("tab", { name: "Year" }));
      expect(
        await screen.findByLabelText("3 workouts, Your first year"),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "January, 0 workouts" }),
      ).toBeDisabled();
      // A month shows on the year's page first, and opens from there.
      await fireEvent.press(
        screen.getByRole("button", { name: "June, 2 workouts" }),
      );
      expect(screen.getByLabelText("2 workouts")).toBeTruthy();
      expect(screen.getByRole("header", { name: "June 2026" })).toBeTruthy();
      // The lifts are still the year's, and say so.
      expect(
        screen.getByRole("header", { name: "Best lifts of 2026" }),
      ).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Open June" }));
      expect(
        await screen.findByRole("header", { name: "June so far" }),
      ).toBeTruthy();
      // All of it was one page, so Back leaves it.
      await act(async () => appRouter.back());
      await waitFor(() => expect(router.getPathname()).toBe("/"));
    });

    it("shows what a muscle looks like on you, and lets go of it in another month", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(
        finished(USER_ID, "Push", 3, [[bench, 60, 5]]),
        finished(USER_ID, "Push", 40, [[bench, 40, 5]]),
      );
      await open("/recap");
      const chest = () => screen.getByRole("button", { name: "Chest, 1 set" });
      await screen.findByRole("button", { name: "Chest, 1 set" });
      await fireEvent.press(chest());
      expect(chest()).toBeSelected();
      await fireEvent.press(
        screen.getByRole("button", { name: "Previous month" }),
      );
      await screen.findByRole("header", { name: "May" });
      expect(chest()).not.toBeSelected();
    });

    it("starts another tab at its top, and keeps your place in another month", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(
        finished(USER_ID, "Push", 3, [[bench, 60, 5]]),
        finished(USER_ID, "Push", 40, [[bench, 40, 5]]),
      );
      await open("/recap");
      await screen.findByRole("header", { name: "June so far" });
      const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo" as never);
      // It's already a mock, which has the earlier tests' calls.
      scrollTo.mockClear();
      await fireEvent.press(
        screen.getByRole("button", { name: "Previous month" }),
      );
      await screen.findByRole("header", { name: "May" });
      expect(scrollTo).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole("tab", { name: "Year" }));
      await screen.findByRole("header", { name: "2026 so far" });
      expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    });

    it("keeps every number and month without 3D", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(finished(USER_ID, "Push", 3, [[bench, 60, 5]]));
      jest.spyOn(console, "warn").mockImplementation(() => {});
      await open("/recap");
      await screen.findByTestId("recap-stage");
      await act(async () => glFailed(new Error("no GL")));
      try {
        expect(screen.queryByTestId("recap-stage")).toBeNull();
        expect(
          screen.getByLabelText("1 workout, Your first month"),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Chest, 1 set" }),
        ).toBeDisabled();
        await fireEvent.press(screen.getByRole("tab", { name: "Friends" }));
        await fireEvent.press(
          await screen.findByRole("button", { name: /^Show You, / }),
        );
        expect(screen.getByText("You")).toBeTruthy();
      } finally {
        await act(async () => forgetGlFailure());
      }
    });

    it("shows the month with friends by name and leaves private workouts out, also your own", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      const long = "Maximiliana Featherstonehaugh";
      net.server.owners = net.server.owners.map((o) =>
        o.userId === MIRA ? { ...o, displayName: long } : o,
      );
      net.server.workouts.push(
        finished(USER_ID, "Push", 3, [[bench, 60, 5]]),
        finished(USER_ID, "Secret", 4, [[bench, 200, 5]], { private: true }),
        finished(MIRA, "Push", 3, [[bench, 30, 5]]),
      );
      await open("/recap?year=2026&month=6");
      expect(await screen.findByLabelText(/^2 workouts/)).toBeTruthy();
      await fireEvent.press(screen.getByRole("tab", { name: "Friends" }));
      // Mira's other workout is still running, so it isn't counted.
      expect(await screen.findByText("3 workouts")).toBeTruthy();
      expect(
        screen.getByText("Together, on 2 days, two or more of you on 1"),
      ).toBeTruthy();
      expect(screen.getByLabelText("Trained on 1 day: 12")).toBeTruthy();
      await fireEvent.press(
        screen.getByRole("button", { name: `${long}, 1 workout` }),
      );
      expect(screen.getByText(long)).toBeTruthy();
      // With the private one you would have lifted 2,600 kg.
      await fireEvent.press(
        screen.getByRole("button", { name: "You, 1 workout" }),
      );
      expect(screen.getByLabelText("600 kg lifted")).toBeTruthy();
    });

    it("waits for the next sync after you remove a friend", async () => {
      await removeNoaWhilePullsFail();
      await act(async () => appRouter.push("/recap/group"));
      expect(await screen.findByText("Updating your friends")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Noa,/ })).toBeNull();
      net.server.failPulls = false;
      net.server.owners = net.server.owners.filter(
        (o) => o.displayName !== "Noa",
      );
      await net.changed(MIRA);
      await waitFor(() =>
        expect(screen.queryByText("Updating your friends")).toBeNull(),
      );
      expect(
        screen.getByRole("button", { name: /^Jun, \d+ workout/ }),
      ).toBeTruthy();
    });

    it("opens the group's month from Friends, which says so when nobody trained", async () => {
      net.server.workouts = [];
      const router = await open("/friends");
      await fireEvent.press(
        await screen.findByRole("button", { name: "June, all of you" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/recap/group"));
      expect(router.getSearchParams()).toEqual({ year: "2026", month: "6" });
      expect(await screen.findByText("No workouts yet")).toBeTruthy();
    });

    it("asks for a friend when there's no group, and says when a month is empty", async () => {
      net.server.owners = net.server.owners.filter((o) => o.self);
      await open("/recap/group");
      expect(await screen.findByText("Only you so far")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Previous month" }),
      ).toBeNull();
      await act(async () => appRouter.push("/recap"));
      expect(await screen.findByText("No workouts yet")).toBeTruthy();
      expect(screen.queryByRole("tab", { name: "Friends" })).toBeNull();
    });

    it.each(["/recap", "/recap/group"])(
      "names no month on %s until it's read",
      async (path) => {
        let release = () => {};
        mockRecapGate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const titles = () =>
          screen.container
            .queryAll((n) => n.type === "RNSScreenStackHeaderConfig")
            .map((n) => n.props.title);
        await open(path);
        await act(() => jest.advanceTimersByTimeAsync(1_000));
        expect(titles().at(-1)).toBe("Recap");
        expect(screen.queryByText("June")).toBeNull();
        await act(async () => release());
        expect(
          await screen.findByRole("header", { name: "June so far" }),
        ).toBeTruthy();
      },
    );

    it("shows no recap until the first sync is done", async () => {
      net.server.failPulls = true;
      await open("/recap");
      expect(
        await screen.findByText("Your history is still syncing"),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Previous month" }),
      ).toBeNull();
      await act(async () => appRouter.push("/recap?year=2026"));
      expect(screen.queryByText(/No workouts/)).toBeNull();
      await act(async () => appRouter.push("/recap/group"));
      expect(
        await screen.findByText("This shows up once all of it is here."),
      ).toBeTruthy();
      expect(screen.queryByText("Only you so far")).toBeNull();
    });

    it("goes by the server's clock at a new year, and steps back from a month that hasn't started", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(finished(USER_ID, "Push", 3, [[bench, 60, 5]]));
      // The phone says 15 June, the server 1 January.
      net.server.clockOffsetMs = 200 * 24 * 60 * 60 * 1000;
      await open("/");
      await fireEvent.press(
        await screen.findByRole("button", { name: "January" }),
      );
      expect(
        await screen.findByRole("header", { name: "January so far" }),
      ).toBeTruthy();
      await fireEvent.press(screen.getByRole("tab", { name: "Year" }));
      expect(
        await screen.findByRole("header", { name: "2027 so far" }),
      ).toBeTruthy();
      // And back to the server's month, not the phone's.
      await fireEvent.press(screen.getByRole("tab", { name: "Month" }));
      expect(
        await screen.findByRole("header", { name: "January so far" }),
      ).toBeTruthy();
      expect(await screen.findByText("No workouts yet")).toBeTruthy();

      for (const path of ["/recap", "/recap/group"] as const) {
        await act(async () =>
          appRouter.push({ pathname: path, params: { year: 2027, month: 2 } }),
        );
        expect(
          await screen.findByRole("header", { name: "February" }),
        ).toBeTruthy();
        await fireEvent.press(
          screen.getByRole("button", { name: "Previous month" }),
        );
        expect(
          await screen.findByRole("header", { name: "January so far" }),
        ).toBeTruthy();
      }
    });

    describe("achievements", () => {
      const bench = exerciseId("Barbell Bench Press - Medium Grip");

      it("opens from Home, and each plate says its name and progress", async () => {
        const mine = finished(USER_ID, "Push", 3, [[bench, 80, 5]]);
        net.server.workouts.push(mine);
        const router = await open("/");
        await fireEvent.press(
          await screen.findByRole("button", { name: /^Achievements/ }),
        );
        await waitFor(() => expect(router.getPathname()).toBe("/achievements"));
        expect(await screen.findByText("Next up")).toBeTruthy();
        expect(screen.getByText("Not yet")).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Squat. 0 of 60 kg" }),
        ).toBeTruthy();
        // Your own list has the social ones, and nobody aims for a month off.
        expect(
          screen.getByRole("button", { name: "Cheers given. 0 of 1" }),
        ).toBeTruthy();
        expect(screen.queryByText("Welcome back")).toBeNull();

        await fireEvent.press(
          screen.getByRole("button", {
            name: "Bench press. Reached 80 kg bench press. 80 of 100 kg",
          }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe("/achievements/bench_press"),
        );
        expect(
          await screen.findByLabelText("20 kg to go. 80 of 100 kg"),
        ).toBeTruthy();
        expect(
          screen.getByLabelText("100 kg bench press. Not yet"),
        ).toBeTruthy();
        await fireEvent.press(
          screen.getByRole("button", {
            name: /^80 kg bench press\. Reached /,
          }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe(`/history/${mine.id}`),
        );
      });

      it("shows a friend's from their page, without the social ones", async () => {
        const theirs = finished(JUN, "Push", 3, [[bench, 80, 5]]);
        net.server.workouts.push(theirs);
        const router = await open(`/friend/${JUN}`);
        await fireEvent.press(
          await screen.findByRole("button", { name: /^Achievements/ }),
        );
        expect(await screen.findByText("Reached")).toBeTruthy();
        expect(router.getPathname()).toBe("/achievements");
        for (const name of [/^Cheers/, /^Trained with/])
          expect(screen.queryByRole("button", { name })).toBeNull();
        await fireEvent.press(
          screen.getByRole("button", { name: /^Bench press\. Reached/ }),
        );
        await fireEvent.press(
          await screen.findByRole("button", {
            name: /^80 kg bench press\. Reached /,
          }),
        );
        await waitFor(() =>
          expect(router.getPathname()).toBe(`/friend-workout/${theirs.id}`),
        );
      });

      /** Hears about a change on another phone, as the live socket tells it. */
      const syncNow = async () => {
        const socket = sockets.filter((s) => !s.closed).at(-1);
        if (!socket) throw new Error("no open live socket");
        await act(async () => {
          socket.onmessage?.({
            data: JSON.stringify({ t: "changed", owner: USER_ID }),
          });
        });
        await act(() => jest.advanceTimersByTimeAsync(1_500));
      };

      it("goes away when the friend removes you while it's open", async () => {
        net.server.workouts.push(finished(JUN, "Push", 3, [[bench, 80, 5]]));
        await open(`/achievements?userId=${JUN}`);
        expect(await screen.findByText("Reached")).toBeTruthy();
        net.server.owners = net.server.owners.filter((o) => o.userId !== JUN);
        // Only the list of friends changed, so this pull has no rows.
        net.server.workouts = [];
        net.server.customExercises = [];
        await syncNow();
        expect(
          await screen.findByText("You're no longer friends"),
        ).toBeTruthy();
        expect(screen.queryByText("Reached")).toBeNull();
      });

      it("updates a workout's plates when a sync changes your history", async () => {
        const mine = finished(USER_ID, "Push", 3, [[bench, 80, 5]]);
        net.server.workouts.push(mine);
        await open(`/history/${mine.id}`);
        expect(
          await screen.findByRole("button", { name: /^80 kg bench press/ }),
        ).toBeTruthy();
        // An older workout from another phone got there first.
        net.server.workouts.push(
          finished(USER_ID, "Push", 5, [[bench, 80, 5]]),
        );
        await syncNow();
        await waitFor(() =>
          expect(
            screen.queryByRole("button", { name: /^80 kg bench press/ }),
          ).toBeNull(),
        );
      });

      it("shows nothing for someone who isn't a friend", async () => {
        await open("/achievements?userId=0193c8a1-0000-7000-8000-0000000000ff");
        expect(
          await screen.findByText("You're no longer friends"),
        ).toBeTruthy();
      });

      it("shows nothing as final before the first sync is done", async () => {
        await open("/");
        expect(
          await screen.findByRole("button", { name: "Choose a workout" }),
        ).toBeTruthy();
        mockSqliteDb?.exec("UPDATE sync_meta SET first_sync_done = 0");
        net.server.failPulls = true;
        await act(async () => appRouter.push("/achievements"));
        expect(
          await screen.findByText("Your history is still syncing"),
        ).toBeTruthy();
        expect(screen.queryByText("Not yet")).toBeNull();
        await act(async () => appRouter.push("/achievements/workouts"));
        await waitFor(() =>
          expect(
            screen.getAllByText("Your history is still syncing").length,
          ).toBeGreaterThan(0),
        );
      });
    });
  });
});
