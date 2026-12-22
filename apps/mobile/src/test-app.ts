// The whole app against a made-up server, for the render tests. Native modules
// are faked in jest.setup.cjs.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { format } from "node:util";
import { afterEach, beforeEach, expect, jest } from "@jest/globals";
import {
  LIBRARY_EXERCISES,
  PROTOCOL_VERSION,
  type PullCustomExercise,
  type PullOwner,
  type PullReaction,
  type PullResponse,
  type PullWorkout,
  type PushRequest,
  type Uuid,
} from "@lite/core";
import {
  act,
  cleanup,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { AccessibilityInfo, AppState, Share } from "react-native";
import { rest } from "@/crew/rest";

export const NOW = Date.parse("2026-06-17T12:00:00.000Z");
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
export const SERVER_URL = "https://lite.example.test";
export const INVITE_TOKEN = "k3Jd9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-";
export const id = (n: string): Uuid =>
  `0193c8a1-0000-7000-8000-${n.padStart(12, "0")}`;
export const ME = id("1");
const DEVICE = id("2");
export const MIRA = id("a1");
export const JUN = id("a2");
export const SAM = id("a3");

export const exerciseId = (name: string): Uuid => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise ${name}`);
  return e.id;
};
export const BENCH = "Barbell Bench Press - Medium Grip";
export const ROW = "Bent Over Barbell Row";
export const SQUAT = "Barbell Squat";

type PullEntry = PullWorkout["entries"][number];
type PullSet = PullEntry["sets"][number];

/** One set. Without `doneMinAgo` it's still to do. */
export const set = (
  n: string,
  kg: number | null,
  reps: number | null,
  doneMinAgo: number | null = null,
  prKinds: string[] = [],
): Omit<PullSet, "position"> => ({
  id: id(n),
  type: "normal",
  weightG: kg === null ? null : kg * 1000,
  reps,
  durationS: null,
  distanceM: null,
  rpe: null,
  completedAt: doneMinAgo === null ? null : ago(doneMinAgo),
  prKinds,
});

export const lift = (
  n: string,
  name: string,
  ...sets: Omit<PullSet, "position">[]
): Omit<PullEntry, "position"> => ({
  id: id(n),
  exerciseId: exerciseId(name),
  supersetGroup: null,
  restSeconds: null,
  notes: null,
  sets: sets.map((s, position) => ({ ...s, position })),
});

export const workout = (
  n: string,
  ownerId: Uuid,
  title: string,
  startedMinAgo: number,
  finishedMinAgo: number | null,
  ...entries: Omit<PullEntry, "position">[]
): PullWorkout => ({
  id: id(n),
  ownerId,
  updatedAt: ago(finishedMinAgo ?? 1),
  title,
  notes: null,
  startedAt: ago(startedMinAgo),
  finishedAt: finishedMinAgo === null ? null : ago(finishedMinAgo),
  routineId: null,
  source: "app",
  entries: entries.map((e, position) => ({ ...e, position })),
});

interface Phone {
  db: DatabaseSync | null;
  secure: Map<string, string>;
  kv: Map<string, string>;
  /** The file the document picker returns. */
  picked: { name: string; text: string } | null;
}
export const phone = (globalThis as unknown as { mockPhone: Phone }).mockPhone;

const freshServer = () => ({
  owners: [
    { userId: ME, self: true, displayName: "alex", friendsSince: null },
  ] as PullOwner[],
  workouts: [] as PullWorkout[],
  customExercises: [] as PullCustomExercise[],
  reactions: [] as PullReaction[],
  routines: [] as PullResponse["routines"],
  routineFolders: [] as PullResponse["routineFolders"],
  /** Everything but /v1/meta throws while set. */
  offline: false,
  /** Pulls wait for it, so a test can look before they land. */
  holdPull: null as Promise<void> | null,
  holdDelete: null as Promise<void> | null,
  holdAccept: null as Promise<void> | null,
  logoutStatus: 204 as 204 | 401,
  pushed: [] as PushRequest["ops"],
  calls: [] as string[],
  devices: [
    { id: DEVICE, name: "Pixel 8", platform: "android", current: true },
    { id: id("3"), name: "iPad Air", platform: "ios", current: false },
  ],
});
export let server = freshServer();
let rev = 0;
let unhandled: string[] = [];
let errors: string[] = [];

const befriend = (userId: Uuid, displayName: string): PullOwner => ({
  userId,
  self: false,
  displayName,
  friendsSince: ago(90 * 24 * 60),
});
export const friends = () => {
  server.owners.push(befriend(MIRA, "Mira"), befriend(JUN, "Jun"));
};

// One class for the whole file: app-store.tsx reads globalThis.WebSocket once.
const sockets: FakeWebSocket[] = [];
class FakeWebSocket {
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

/** The server says `owner` changed something, as /v1/live does, and the app pulls. */
export async function changed(owner: Uuid) {
  const socket = sockets.filter((s) => !s.closed).at(-1);
  if (!socket) throw new Error("no open live socket");
  await act(async () => {
    socket.onmessage?.({ data: JSON.stringify({ t: "changed", owner }) });
  });
  await act(() => jest.advanceTimersByTimeAsync(1_500));
}

const reply = (status: number, body: unknown = null) => ({
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

async function answer(
  input: string,
  init?: { method?: string; body?: string },
) {
  const url = new URL(input);
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  server.calls.push(call);
  if (url.origin !== SERVER_URL) {
    unhandled.push(input);
    throw new Error(`Unexpected origin ${input}`);
  }
  if (call === "GET /v1/meta")
    return reply(200, {
      version: "test",
      commit: "test",
      protocolVersion: PROTOCOL_VERSION,
      minProtocolVersion: PROTOCOL_VERSION,
    });
  if (server.offline) throw new Error("network down");
  const expiresAt = new Date(NOW + 7 * 86_400_000).toISOString();
  switch (call) {
    case "POST /v1/register":
    case "POST /v1/login":
      return reply(201, JSON.parse(session()));
    case "POST /v1/sync/push": {
      const { ops } = JSON.parse(init?.body ?? "{}") as PushRequest;
      server.pushed.push(...ops);
      return reply(200, {
        rev: ++rev,
        results: ops.map((op) => ({ opId: op.opId, status: "applied" })),
      });
    }
    case "GET /v1/sync/pull": {
      if (server.holdPull) await server.holdPull;
      const known = new Set(server.owners.map((o) => o.userId));
      const res: PullResponse = {
        serverTime: new Date(Date.now()).toISOString(),
        owners: server.owners,
        profile: null,
        workouts: server.workouts.filter((w) => known.has(w.ownerId)),
        customExercises: server.customExercises,
        routines: server.routines,
        routineFolders: server.routineFolders,
        bodyWeights: [],
        reactions: server.reactions,
        deleted: [],
        cursor: String(++rev),
        hasMore: false,
        reset: false,
      };
      // Your own rows come once, so a later pull can't undo what a test did.
      server.workouts = server.workouts.filter((w) => w.ownerId !== ME);
      server.customExercises = server.customExercises.filter(
        (x) => x.ownerId !== ME,
      );
      server.routines = [];
      server.routineFolders = [];
      return reply(200, res);
    }
    case "POST /v1/invites":
      return reply(201, {
        token: INVITE_TOKEN,
        url: `${SERVER_URL}/i/${INVITE_TOKEN}`,
        expiresAt,
      });
    case "POST /v1/server-invites":
      return reply(201, { code: "LIFT-2026", expiresAt });
    case `POST /v1/invites/${INVITE_TOKEN}/accept`:
      if (server.holdAccept) await server.holdAccept;
      if (!server.owners.some((o) => o.userId === SAM))
        server.owners.push(befriend(SAM, "Sam"));
      return reply(200, { friend: { userId: SAM, displayName: "Sam" } });
    case "GET /v1/devices":
      return reply(200, {
        devices: server.devices.map((d) => ({
          ...d,
          createdAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: ago(5),
        })),
      });
    case "POST /v1/logout":
      return reply(server.logoutStatus);
  }
  const gone = /^DELETE \/v1\/(friends|devices)\/(.+)$/.exec(call);
  if (gone?.[1] === "devices") {
    server.devices = server.devices.filter((d) => d.id !== gone[2]);
    return reply(204);
  }
  if (gone) {
    if (server.holdDelete) await server.holdDelete;
    if (!server.owners.some((o) => o.userId === gone[2]))
      return reply(404, { error: "not_friends" });
    server.owners = server.owners.filter((o) => o.userId !== gone[2]);
    return reply(204);
  }
  unhandled.push(call);
  throw new Error(`Unhandled fetch ${call}`);
}

const session = () =>
  JSON.stringify({
    serverUrl: SERVER_URL,
    user: { id: ME, username: "alex", createdAt: "2026-01-01T00:00:00.000Z" },
    deviceId: DEVICE,
    token: "test-token",
  });

/** Fresh phone and server around every test. Fails it on console errors and unknown requests. */
export function useTestApp({ signedIn = true } = {}) {
  const { fetch: realFetch, WebSocket: RealWebSocket } = globalThis;
  let state: unknown;
  beforeEach(() => {
    phone.secure.clear();
    phone.kv.clear();
    phone.picked = null;
    phone.db = new DatabaseSync(":memory:");
    if (signedIn) phone.secure.set("session", session());
    server = freshServer();
    sockets.length = 0;
    unhandled = [];
    errors = [];
    globalThis.fetch = answer as unknown as typeof fetch;
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    state = AppState.currentState;
    (AppState as { currentState: unknown }).currentState = "active";
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    jest.spyOn(Share, "share").mockResolvedValue({
      action: Share.sharedAction,
      activityType: undefined,
    });
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(format(...args));
    });
  });
  afterEach(async () => {
    try {
      await act(async () => rest.stop());
      // Unmount while the database is open, so effects finish cleanly.
      await cleanup();
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      jest.restoreAllMocks();
      globalThis.fetch = realFetch;
      globalThis.WebSocket = RealWebSocket;
      (AppState as { currentState: unknown }).currentState = state;
      phone.db?.close();
      phone.db = null;
      jest.useRealTimers();
    }
    expect({ errors, unhandled }).toEqual({ errors: [], unhandled: [] });
  });
}

export async function open(initialUrl = "/") {
  jest.useFakeTimers({ now: NOW });
  return renderRouter("./src/app", { initialUrl });
}

export const row = (sql: string, ...params: SQLInputValue[]) => {
  if (!phone.db) throw new Error("no db");
  return phone.db.prepare(sql).get(...params);
};
export const rows = (sql: string, ...params: SQLInputValue[]) => {
  if (!phone.db) throw new Error("no db");
  return phone.db.prepare(sql).all(...params);
};

export const button = (name: string | RegExp) =>
  screen.getByRole("button", { name });

/** Waits for a control by its spoken name, then presses it. */
export async function press(
  name: string | RegExp,
  role: "button" | "radio" | "checkbox" | "tab" | "switch" = "button",
) {
  await fireEvent.press(await screen.findByRole(role, { name }));
}

/** Two taps in one go, before the screen can update. */
export async function pressTwice(name: string | RegExp) {
  const target = await screen.findByRole("button", { name });
  await act(async () => {
    const click = target.props.onClick as (e: unknown) => void;
    click({ nativeEvent: {} });
    click({ nativeEvent: {} });
  });
}

export async function type(label: string, text: string, { blur = false } = {}) {
  const field = await screen.findByLabelText(label);
  await fireEvent.changeText(field, text);
  if (blur) await fireEvent(field, "blur");
}
