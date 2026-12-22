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
import { AccessibilityInfo, AppState, Share } from "react-native";
import { alertStore } from "@/ui/alert";
import { whenLabel } from "./logic";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
// When set, the space's friend reads wait for it, so a test can look at the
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
const NOA: Uuid = "0193c8a1-0000-7000-8000-0000000000a4";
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

type Element = ReturnType<typeof screen.getByRole>;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const findButton = (name: string | RegExp) =>
  screen.findByRole("button", { name });
const noDialog = () => alertStore.current() === null;
/** A friend's lane says their name first. */
const lane = (name: string) => new RegExp(`^${name}, `);

/** What the closest ancestor of a labelled view tells a screen reader about updates. */
function liveRegion(label: string): unknown {
  let node: Element | null = screen.getByLabelText(label);
  while (node) {
    const region = node.props.accessibilityLiveRegion;
    if (region !== undefined) return region;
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
  let shareSpy: jest.SpiedFunction<typeof Share.share>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockOverviewGate = null;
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
    alertStore.reset();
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

  /** Opens the app with the friends' lanes raised. */
  async function openFriends() {
    const router = await open("/friends");
    // Friends share the one timeline, so the link lands there.
    await findButton("Leaderboards");
    expect(router.getPathname()).toBe("/");
    return router;
  }

  /** From the friends' lanes, opens a friend's profile. */
  async function openProfile(name: string) {
    await fireEvent.press(await findButton(lane(name)));
    expect(await findButton(`Remove ${name}`)).toBeTruthy();
  }

  /** Taps the hold key and says yes in the dialog it opens. */
  async function unfriend(name: string) {
    await fireEvent.press(await findButton(`Remove ${name}`));
    expect(await screen.findByText(`Remove ${name}?`)).toBeTruthy();
    await fireEvent.press(
      screen.getAllByRole("button", { name: "Remove" }).at(-1) as Element,
    );
  }

  const gone = (name: string) =>
    waitFor(() =>
      expect(screen.queryByRole("button", { name: lane(name) })).toBeNull(),
    );

  /** A friend with no workouts. */
  const noa = {
    userId: NOA,
    self: false,
    displayName: "Noa",
    friendsSince: null,
  };

  const inviteLink = (server = SERVER_URL) =>
    `/invite?server=${encodeURIComponent(server)}&token=${INVITE_TOKEN}`;

  it("gives each friend a lane: who's live, who trained when, and a clap for their record", async () => {
    await openFriends();
    expect(
      await findButton("Mira, training now, Barbell Squat 20 min"),
    ).toBeTruthy();
    expect(button("Jun, Yesterday")).toBeTruthy();

    // One tap claps: written to SQLite, queued for push, shown at once.
    const clap = "Clap for Jun's Incline Dumbbell Press 65 kg × 5 record";
    await fireEvent.press(button(clap));
    const mine = await findButton(`${clap}. 1 clap from You`);
    expect(mine.props.accessibilityState?.selected).toBe(true);
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 0 });
    await waitFor(() => expect(net.pushedEntities).toContain("reaction"));

    // A second tap takes it back.
    await fireEvent.press(mine);
    expect((await findButton(clap)).props.accessibilityState?.selected).toBe(
      false,
    );
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 1 });
    expect(noDialog()).toBe(true);
  });

  it("says who's training from the week view, and raises the lanes from there", async () => {
    await open("/");
    await fireEvent.press(await findButton("Friends, Mira training now"));
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    expect(button("Jun, Yesterday")).toBeTruthy();
    await fireEvent.press(button("Back to just you"));
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    expect(screen.queryByRole("button", { name: "Jun, Yesterday" })).toBeNull();
  });

  it("follows a live friend: new sets appear as they sync, then the workout finishes", async () => {
    const router = await openFriends();
    await fireEvent.press(await findButton("Follow Mira live"));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${MIRA_WORKOUT}`),
    );
    expect(await screen.findByLabelText("Sets: 2")).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
    // Only the numbers are a live region; elapsed time ticks every minute.
    expect(screen.getByText("20 min").props.accessibilityLiveRegion).toBe(
      "none",
    );
    expect(liveRegion("Sets: 2")).toBe("polite");
    expect(screen.queryByLabelText(/^Time:/)).toBeNull();
    expect(screen.getByLabelText("Barbell Squat")).toBeTruthy();
    expect(screen.getAllByLabelText(/80 kg × 5/)).toHaveLength(2);

    // Mira logs a set. The server nudges over /v1/live and the app pulls.
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries[0]?.sets.push(
      set("0193c8a1-0000-7000-8000-0000000000f3", 2, 85, 3, 0, ["weight"]),
    );
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findByText("Weight PR 85 kg × 3")).toBeTruthy();
    expect(screen.getByLabelText("Sets: 3")).toBeTruthy();

    // Mira finishes. The clock turns into the time it took.
    live.finishedAt = ago(0);
    live.updatedAt = ago(0);
    await net.changed(MIRA);
    expect(await screen.findByLabelText("Time: 20 min")).toBeTruthy();
    expect(screen.getByText("Legs")).toBeTruthy();
    expect(liveRegion("Sets: 3")).toBe("none");
    expect(noDialog()).toBe(true);
  });

  it("removes a friend who hasn't logged a workout yet", async () => {
    net.server.owners.push(noa);
    const router = await openFriends();
    expect(await findButton("Noa, New")).toBeTruthy();
    await openProfile("Noa");
    expect(screen.queryByText("Records")).toBeNull();
    await unfriend("Noa");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await gone("Noa");
    expect(button(lane("Mira"))).toBeTruthy();
  });

  // Removes Noa from their profile while every pull fails, so the local
  // owners list keeps Noa.
  async function removeNoaWhilePullsFail() {
    net.server.owners.push(noa);
    const router = await openFriends();
    await openProfile("Noa");
    net.server.failPulls = true;
    await unfriend("Noa");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(net.calls).toContain(`DELETE /v1/friends/${NOA}`);
    await gone("Noa");
    return router;
  }

  it("keeps a removed friend hidden while pulls fail, and shows them once a later pull lists them again", async () => {
    await removeNoaWhilePullsFail();
    // Noa adds us back before any pull got through, so no read ever saw Noa
    // gone. The first pull that works lists Noa, and that's the truth.
    net.server.owners.push(noa);
    net.server.failPulls = false;
    await net.changed(NOA);
    expect(await findButton("Noa, New")).toBeTruthy();
  });

  it("keeps a removed friend hidden until the space has re-read after the sync", async () => {
    net.server.owners.push(noa);
    const router = await openFriends();
    await openProfile("Noa");
    // Hold every friends read from here: the pull that drops Noa succeeds and
    // ends the hide, but the screen still shows its earlier read, which lists Noa.
    let release = () => {};
    mockOverviewGate = new Promise((r) => {
      release = r;
    });
    const pullsBefore = net.pulls();
    await unfriend("Noa");
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await act(async () => {});
    expect(button(lane("Jun"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: lane("Noa") })).toBeNull();
    mockOverviewGate = null;
    await act(async () => release());
    await gone("Noa");
  });

  it("shows a removed friend again as soon as you accept their invite", async () => {
    const router = await removeNoaWhilePullsFail();
    net.server.inviter = { userId: NOA, displayName: "Noa" };
    await fireEvent.press(button("Add friend"));
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
    await fireEvent.changeText(
      await screen.findByLabelText("Invite link or code"),
      `${SERVER_URL}/i/${INVITE_TOKEN}`,
    );
    await fireEvent.press(button("Accept invite"));
    // Pulls still fail, and the stale local list has Noa: show them.
    expect(await screen.findByText("You + Noa")).toBeTruthy();
    expect(router.getPathname()).toBe("/");
    expect(await findButton("Noa, New")).toBeTruthy();
  });

  it("treats a friend already removed elsewhere as removed, without an error", async () => {
    const router = await openFriends();
    await openProfile("Jun");
    // Jun unfriended us from their phone before we confirmed.
    net.server.owners = net.server.owners.filter((o) => o.userId !== JUN);
    await unfriend("Jun");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(net.calls).toContain(`DELETE /v1/friends/${JUN}`);
    await gone("Jun");
    expect(noDialog()).toBe(true);
  });

  it("leaves the profile as soon as the unfriend succeeds, before the pull", async () => {
    const router = await openFriends();
    await openProfile("Jun");
    // Hold the pull that drops Jun: the screen must not wait for it, or it
    // would repaint as "not friends" first.
    let release = () => {};
    net.server.holdPull = new Promise((r) => {
      release = r;
    });
    await unfriend("Jun");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(screen.queryByText("Not friends")).toBeNull();
    net.server.holdPull = null;
    await act(async () => release());
    await gone("Jun");
  });

  it("doesn't navigate when an unfriend finishes after you left the screen", async () => {
    let release = () => {};
    net.server.holdDelete = new Promise((r) => {
      release = r;
    });
    const router = await openFriends();
    await openProfile("Jun");
    await unfriend("Jun");
    await act(async () => appRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await fireEvent.press(await findButton("Leaderboards"));
    await waitFor(() => expect(router.getPathname()).toBe("/leaderboards"));
    // The remove starts a pull right after its navigation decision, so wait
    // for that pull, then let everything after it settle.
    const pullsBefore = net.pulls();
    await act(async () => release());
    await waitFor(() => expect(net.pulls()).toBeGreaterThan(pullsBefore));
    await act(async () => {});
    expect(router.getPathname()).toBe("/leaderboards");
  });

  it.each([
    ["an invite link", inviteLink()],
    ["the add friend page", "/add-friend"],
  ])(
    "doesn't navigate when an accept from %s finishes after you left",
    async (_, path) => {
      let release = () => {};
      net.server.holdAccept = new Promise((r) => {
        release = r;
      });
      const router = await openFriends();
      await act(async () => appRouter.push(path as never));
      if (path === "/add-friend")
        await fireEvent.changeText(
          await screen.findByLabelText("Invite link or code"),
          `${SERVER_URL}/i/${INVITE_TOKEN}`,
        );
      await fireEvent.press(await findButton("Accept invite"));
      await act(async () => appRouter.back());
      await fireEvent.press(await findButton("Follow Mira live"));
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
    },
  );

  it("says a workout went quiet without finishing, rather than looking finished", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    // No activity for over 3 hours and no finishedAt: no longer training now.
    live.startedAt = ago(4 * 60 + 20);
    live.updatedAt = ago(4 * 60);
    await open(`/friend-workout/${MIRA_WORKOUT}`);
    expect(await screen.findByLabelText("Time: Open")).toBeTruthy();
    expect(screen.getByLabelText("Sets: 2")).toBeTruthy();
    expect(liveRegion("Sets: 2")).toBe("none");
  });

  it("shows a friend in their first minute, before any set", async () => {
    const live = net.server.workouts[0];
    if (!live) throw new Error("fixture");
    live.entries = [];
    live.startedAt = ago(0);
    live.updatedAt = ago(0);
    await openFriends();
    expect(await findButton("Mira, training now, Just started")).toBeTruthy();
    await fireEvent.press(button("Follow Mira live"));
    expect(await screen.findByLabelText("Sets: 0")).toBeTruthy();
    // Nothing to copy yet.
    expect(
      screen.queryByRole("button", { name: "Save as routine" }),
    ).toBeNull();
  });

  it("opens a finished workout from its friend's profile and claps there", async () => {
    const router = await openFriends();
    await openProfile("Jun");
    await fireEvent.press(button("Push, Yesterday, 1 record"));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${JUN_WORKOUT}`),
    );
    expect(await screen.findByText("Weight PR 65 kg × 5")).toBeTruthy();
    expect(screen.getByLabelText("Zercher carry")).toBeTruthy();
    const clap = "Clap for Incline Dumbbell Press 65 kg × 5";
    await fireEvent.press(button(clap));
    expect(await findButton(`${clap}. 1 clap from You`)).toBeTruthy();
    expect(reactionRow(JUN_PR_SET)).toEqual({ removed: 0 });
  });

  it("shows a missing workout without crashing", async () => {
    const router = await open(
      "/friend-workout/0193c8a1-0000-7000-8000-0000000000ff",
    );
    expect(await screen.findByText("This workout is gone")).toBeTruthy();
    // The space sits under a screen opened from a link, so Back lands there.
    await fireEvent.press(button("Back"));
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("adds a friend: creates invites to share and accepts a pasted link", async () => {
    const router = await openFriends();
    await fireEvent.press(button("Add friend"));
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));

    // Friend invite link, shared through the system sheet.
    await fireEvent.press(await findButton("Create a friend invite link"));
    const link = `${SERVER_URL}/i/${INVITE_TOKEN}`;
    expect(await screen.findByText(link)).toBeTruthy();
    expect(screen.getByText("Expires in 7 days Works once")).toBeTruthy();
    await fireEvent.press(button("Share"));
    expect(shareSpy).toHaveBeenCalledWith({
      message: `Add me as a friend on lite: ${link}`,
    });

    // Server sign-up code.
    await fireEvent.press(button("Create a sign-up code"));
    expect(await screen.findByText("LIFT-2026")).toBeTruthy();
    await fireEvent.press(
      screen.getAllByRole("button", { name: "Share" }).at(-1) as Element,
    );
    expect(shareSpy).toHaveBeenLastCalledWith({
      message: expect.stringContaining("LIFT-2026"),
    });

    // Accepting: garbage, then another server, then the real link.
    const input = screen.getByLabelText("Invite link or code");
    await fireEvent.changeText(input, "not an invite");
    await fireEvent.press(button("Accept invite"));
    expect(
      await screen.findByText(
        "That doesn't look like a valid invite link or code.",
      ),
    ).toBeTruthy();
    await fireEvent.changeText(
      input,
      `https://other.example/i/${INVITE_TOKEN}`,
    );
    await fireEvent.press(button("Accept invite"));
    expect(
      await screen.findByText(
        "This invite is for https://other.example, not your current server.",
      ),
    ).toBeTruthy();
    expect(net.calls.some((c) => c.includes("/accept"))).toBe(false);

    // The pull after accepting gives Sam a lane.
    await fireEvent.changeText(input, link);
    await fireEvent.press(button("Accept invite"));
    expect(await screen.findByText("You + Sam")).toBeTruthy();
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);
    expect(router.getPathname()).toBe("/");
    expect(await findButton("Sam, New")).toBeTruthy();
    expect(noDialog()).toBe(true);
  });

  it("accepts an invite from a lite://invite deep link", async () => {
    const router = await open(inviteLink());
    await fireEvent.press(await findButton("Accept invite"));
    expect(await screen.findByText("You + Sam")).toBeTruthy();
    expect(router.getPathname()).toBe("/");
    expect(net.calls).toContain(`POST /v1/invites/${INVITE_TOKEN}/accept`);
  });

  it("refuses a deep link for another server", async () => {
    await open(inviteLink("https://other.example"));
    expect(
      await screen.findByText(
        "This invite is for https://other.example, not your current server.",
      ),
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
    const input = await screen.findByLabelText("Invite link or code");
    await fireEvent.changeText(input, `${SERVER_URL}/i/${INVITE_TOKEN}`);
    await fireEvent(input, "submitEditing");
    await fireEvent(input, "submitEditing");
    await act(async () => release());
    expect(await screen.findByText("You + Sam")).toBeTruthy();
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
    await openFriends();
    expect(await findButton(`Jun, ${byServer}`)).toBeTruthy();
  });

  it("goes back to the one space after a deep link opened over the add friend page", async () => {
    const router = await openFriends();
    await fireEvent.press(button("Add friend"));
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
    await act(async () => appRouter.push(inviteLink() as never));
    await fireEvent.press(await findButton("Accept invite"));
    expect(await screen.findByText("You + Sam")).toBeTruthy();
    // The add friend page and the invite are gone.
    // The stack sits inside expo-router's "__root" route.
    const stack = router.getRouterState()?.routes[0]?.state as
      | { routes: { name: string }[] }
      | undefined;
    expect(stack?.routes.map((r) => r.name)).toEqual(["index"]);
  });

  it("offers a first friend when there are none", async () => {
    net.server.owners = net.server.owners.filter((o) => o.self);
    const router = await open("/friends");
    await fireEvent.press(await findButton("Add your first friend"));
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
  });

  describe("profiles, copies, comparing and rankings", () => {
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

    it("claps for a live friend's record, and shows who clapped for yours", async () => {
      const live = net.server.workouts[0];
      const liveSet = live?.entries[0]?.sets[1];
      if (!live || !liveSet) throw new Error("fixture");
      liveSet.prKinds = ["weight"];
      // Your own PR, which Mira and Jun clapped for.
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

      await openFriends();
      const clap = "Clap for Mira's Barbell Squat 80 kg × 5 record";
      await fireEvent.press(await findButton(clap));
      expect(await findButton(`${clap}. 1 clap from You`)).toBeTruthy();
      expect(reactionRow(liveSet.id)).toEqual({ removed: 0 });

      // Your workout says who clapped, next to the record.
      await act(async () => appRouter.push(`/history/${mine.id}`));
      expect(
        await screen.findByLabelText("Claps from Mira and Jun"),
      ).toBeTruthy();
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

      const router = await open(`/friend-workout/${JUN_WORKOUT}`);
      expect(await screen.findByText("Felt strong today")).toBeTruthy();
      expect(screen.getByText("Slow negatives")).toBeTruthy();
      expect(screen.getByLabelText("Superset")).toBeTruthy();
      expect(screen.getByText("@8.5")).toBeTruthy();
      expect(screen.getByLabelText("Volume: 1,220 kg")).toBeTruthy();
      expect(screen.getByLabelText("Sets: 4")).toBeTruthy();
      // Unfriending lives on their profile, one tap away.
      expect(screen.queryByRole("button", { name: "Remove Jun" })).toBeNull();
      await fireEvent.press(button("Jun's profile"));
      await waitFor(() => expect(router.getPathname()).toBe(`/friend/${JUN}`));
    });

    it("copies a friend's workout into a new active workout and opens it", async () => {
      const router = await open(`/friend-workout/${JUN_WORKOUT}`);
      await fireEvent.press(
        await findButton("Copy Jun's workout and start it"),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      const active = mockSqliteDb
        ?.prepare(
          "SELECT id, title FROM workouts WHERE owner_id = ? AND finished_at IS NULL",
        )
        .all(USER_ID) as { id: string; title: string }[];
      expect(active).toHaveLength(1);
      expect(active[0]?.title).toBe("Push");
      // The copy's sets start planned, with the first one ready to log.
      expect(await findButton("Log set 1")).toBeTruthy();
      // Jun's custom exercise is cloned into yours, so the copy survives an unfriend.
      const custom = mockSqliteDb
        ?.prepare("SELECT name FROM custom_exercises WHERE owner_id = ?")
        .all(USER_ID) as { name: string }[];
      expect(custom.map((c) => c.name)).toEqual(["Zercher carry"]);
      await waitFor(() => expect(net.pushedEntities).toContain("workout"));
      expect(net.pushedEntities).toContain("customExercise");
      expect(noDialog()).toBe(true);
    });

    it("explains instead of copying when you're already in a workout", async () => {
      const router = await open(`/friend-workout/${JUN_WORKOUT}`);
      const copy = "Copy Jun's workout and start it";
      await fireEvent.press(await findButton(copy));
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      await act(async () => appRouter.push(`/friend-workout/${JUN_WORKOUT}`));
      await fireEvent.press(await findButton(copy));
      expect(
        await screen.findByText("You're already in a workout"),
      ).toBeTruthy();
      expect(screen.getByText(/Finish your current workout/)).toBeTruthy();
      const count = mockSqliteDb
        ?.prepare(
          "SELECT COUNT(*) AS n FROM workouts WHERE owner_id = ? AND finished_at IS NULL",
        )
        .get(USER_ID) as { n: number };
      expect(count.n).toBe(1);
      // "Go to workout" takes you to the one you're in.
      await fireEvent.press(button("Go to workout"));
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      expect(await findButton("Log set 1")).toBeTruthy();
    });

    it("saves a friend's workout as a routine and says what it added", async () => {
      await open(`/friend-workout/${JUN_WORKOUT}`);
      await fireEvent.press(await findButton("Save as routine"));
      expect(await screen.findByText("Saved as routine")).toBeTruthy();
      expect(
        screen.getByText(/2 exercises and 4 sets[\s\S]*1 custom exercise/),
      ).toBeTruthy();
      const routines = mockSqliteDb
        ?.prepare("SELECT name FROM routines WHERE owner_id = ?")
        .all(USER_ID) as { name: string }[];
      expect(routines.map((r) => r.name)).toEqual(["Push"]);
      await waitFor(() => expect(net.pushedEntities).toContain("routine"));
    });

    it("opens a friend's profile with streak, trained days, records and every workout", async () => {
      const bench = exerciseId("Barbell Bench Press - Medium Grip");
      for (let i = 0; i < 25; i++)
        net.server.workouts.push(
          finished(JUN, `Session ${i + 1}`, 2 + i * 2, [[bench, 60 + i, 5]]),
        );
      const router = await openFriends();
      await fireEvent.press(await findButton(lane("Jun")));
      await waitFor(() => expect(router.getPathname()).toBe(`/friend/${JUN}`));
      expect(await screen.findByLabelText(/^Weeks: \d+$/)).toBeTruthy();
      expect(
        screen.getByLabelText(/^Trained on \d+ of the last 90 days$/),
      ).toBeTruthy();
      expect(screen.getByLabelText("Workouts: 26")).toBeTruthy();
      expect(screen.getByText("Records")).toBeTruthy();
      // The newest first, then the rest a page at a time.
      expect(button(/^Push, Yesterday/)).toBeTruthy();
      const oldest = () =>
        screen.queryByRole("button", { name: /^Session 25,/ });
      expect(oldest()).toBeNull();
      for (let i = 0; i < 5 && !oldest(); i++)
        await fireEvent.press(button("Older workouts"));
      expect(oldest()).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Older workouts" }),
      ).toBeNull();
      // Any workout opens its detail.
      await fireEvent.press(button(/^Session 25,/));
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
      await fireEvent.press(await findButton("Compare with Jun"));
      await waitFor(() => expect(router.getPathname()).toBe(`/compare/${JUN}`));
      expect(
        await screen.findByLabelText("Workouts: you 1, Jun 1"),
      ).toBeTruthy();
      expect(screen.getByText("Same lifts")).toBeTruthy();
      expect(screen.getByText("Share of sets")).toBeTruthy();
      // Best set is by estimated max: Jun's 60 kg × 8 beats their 65 kg × 5,
      // and your 55 kg × 5, in the last 30 days.
      expect(
        screen.getByLabelText(
          /^Incline Dumbbell Press\. You 55 kg × 5 .*, 1 set\. Jun 60 kg × 8 e1RM 76 kg, 3 sets, ahead$/,
        ),
      ).toBeTruthy();

      await fireEvent.press(button("All time"));
      expect(
        await screen.findByLabelText("Workouts: you 2, Jun 1"),
      ).toBeTruthy();
      // Your older 70 kg set now counts and leads.
      expect(
        screen.getByLabelText(
          /^Incline Dumbbell Press\. You 70 kg × 5 .*, 2 sets, ahead\. Jun /,
        ),
      ).toBeTruthy();
    });

    it("ranks the group by activity and by an exercise you pick", async () => {
      const squat = exerciseId("Barbell Squat");
      net.server.workouts.push(
        finished(USER_ID, "Legs", 2, [[squat, 100, 5]]),
        finished(USER_ID, "Legs", 5, [[squat, 90, 5]]),
      );
      const router = await openFriends();
      await fireEvent.press(button("Leaderboards"));
      await waitFor(() => expect(router.getPathname()).toBe("/leaderboards"));
      // Two workouts beat Jun's one; Mira's live workout isn't finished.
      expect(
        await screen.findByLabelText(/^Rank 1, You, 2 workouts,/),
      ).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 2, Jun, 1 workout,/)).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 3, Mira, 0 workouts,/)).toBeTruthy();

      await fireEvent.press(button("Lift"));
      await fireEvent.press(await findButton(/Change exercise$/));
      await fireEvent.changeText(
        screen.getByLabelText("Search exercises"),
        "Barbell Squat",
      );
      await act(() => jest.advanceTimersByTimeAsync(50));
      await fireEvent.press(await findButton("Barbell Squat"));
      // Your 100 kg beats nobody else's squat: Jun has none, and Mira's
      // live sets don't count until she finishes.
      expect(
        await screen.findByLabelText(
          /^Rank 1, You, 100 kg × 5, e1RM [\d.]+ kg, 2 sets$/,
        ),
      ).toBeTruthy();
      expect(screen.queryByLabelText(/^Rank 2,/)).toBeNull();
    });

    it("uses server time for the profile when the server's clock is ahead", async () => {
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
        await screen.findByLabelText("Trained on 2 of the last 90 days"),
      ).toBeTruthy();
      expect(button(/^Server today, Today/)).toBeTruthy();
    });

    it("hides a just-removed friend from rankings, their profile, compare and their workouts before a pull lands", async () => {
      const bench = exerciseId("Incline Dumbbell Press");
      net.server.workouts.push(finished(USER_ID, "Upper", 3, [[bench, 50, 5]]));
      const router = await open(`/friend/${JUN}`);
      await findButton("Remove Jun");
      // Removing succeeds on the server, then pulls fail so Jun stays in local owners.
      net.server.failPulls = true;
      await unfriend("Jun");
      await waitFor(() => expect(router.getPathname()).toBe("/"));
      await gone("Jun");

      // Ranks close up without Jun.
      await act(async () => appRouter.push("/leaderboards"));
      expect(
        await screen.findByLabelText(/^Rank 1, You, 1 workout,/),
      ).toBeTruthy();
      expect(screen.getByLabelText(/^Rank 2, Mira, 0 workouts,/)).toBeTruthy();
      expect(screen.queryByLabelText(/Jun/)).toBeNull();

      for (const path of [`/compare/${JUN}`, `/friend/${JUN}`]) {
        await act(async () => appRouter.push(path as never));
        expect(await screen.findByText("Not friends")).toBeTruthy();
        await act(async () => appRouter.back());
      }
      await act(async () => appRouter.push(`/friend-workout/${JUN_WORKOUT}`));
      expect(await screen.findByText("This workout is gone")).toBeTruthy();
    });

    it("says so when neither lifter trained in the compared range", async () => {
      // Remove Jun's recent workout so neither lifter has a workout in the last 30 days.
      net.server.workouts = net.server.workouts.filter(
        (w) => w.id !== JUN_WORKOUT,
      );
      await open(`/compare/${JUN}`);
      expect(await screen.findByText("Nothing yet")).toBeTruthy();
    });
  });
});
