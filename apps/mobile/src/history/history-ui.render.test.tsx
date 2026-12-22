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
  type PullReaction,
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
} from "expo-router/testing-library";
import { AccessibilityInfo, AppState } from "react-native";
import { alertStore } from "@/ui/alert";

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
    reactions: [] as PullReaction[],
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
          reactions: first ? server.reactions : [],
          deleted: [],
          cursor: String(++rev),
          hasMore: false,
          reset: false,
        };
        return json(200, res);
      }
      if (url.pathname === "/v1/devices") return json(200, { devices: [] });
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

/** Answers the open question by pressing one of its buttons. */
const answer = async (text: string) =>
  fireEvent.press(await screen.findByRole("button", { name: text }));

describe("home, history and progress", () => {
  let consoleErrors: string[] = [];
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
    alertStore.reset();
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
    net.server.reactions = [MIRA, JUN].map((ownerId, i) => ({
      id: nextUuid(),
      ownerId,
      targetOwnerId: USER_ID,
      updatedAt: ago(60 - i),
      workoutId: push.id,
      setId: benchSet.id,
      removed: false,
    }));
    return { push, pull, legs, old, benchSet };
  }

  /** The title of the space says what is under the middle of the screen. */
  const step = async (from: RegExp, actionName: "earlier" | "later") => {
    await fireEvent(await screen.findByLabelText(from), "accessibilityAction", {
      nativeEvent: { actionName },
    });
    await act(() => jest.advanceTimersByTimeAsync(1_500));
  };

  it("walks back through your workouts from today and opens the one in the middle", async () => {
    const { push } = seedHistory();
    const router = await open("/");

    expect(
      await screen.findByLabelText("Today, 3 workouts in 30 days"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(/^[1-9]\d* weeks? in a row\. Best [1-9]\d*\.$/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start an empty workout" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Exercises" })).toBeTruthy();

    await step(/^Today, /, "earlier");
    // Two friends clapped for a set in it.
    expect(screen.getByLabelText(/^Push, .*, 2 claps$/)).toBeTruthy();
    await step(/^Push, /, "earlier");
    await step(/^Pull, /, "earlier");
    await step(/^Legs, /, "earlier");
    expect(screen.getByRole("button", { name: /^Old bench, / })).toBeTruthy();
    await step(/^Old bench, /, "later");
    expect(screen.getByRole("button", { name: /^Legs, / })).toBeTruthy();

    // One press comes all the way back.
    await fireEvent.press(
      screen.getByRole("button", { name: "Back to today" }),
    );
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    await step(/^Today, /, "earlier");
    await fireEvent.press(screen.getByRole("button", { name: /^Push, / }));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    expect(await screen.findByLabelText("Workout title")).toBeTruthy();
    // Oldest clap first on the record itself.
    expect(screen.getByLabelText("Claps from Mira and Jun")).toBeTruthy();
  });

  it("opens /history on the years, with each month added up", async () => {
    seedHistory();
    const router = await open("/history");
    expect(
      await screen.findByLabelText(/^June.*, 3 workouts /),
    ).toBeTruthy();
    expect(router.getPathname()).toBe("/");
    await step(/^June/, "earlier");
    expect(screen.getByLabelText(/^May.*, 1 workout /)).toBeTruthy();
    // Pressing the month goes in to its days.
    await fireEvent.press(screen.getByRole("button", { name: /^May/ }));
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    expect(screen.getByRole("button", { name: /^Old bench, / })).toBeTruthy();
  });

  it("shows an empty space for a new account", async () => {
    await open("/");
    expect(await screen.findByLabelText("Today")).toBeTruthy();
    expect(screen.getByLabelText("0 weeks in a row. Best 0.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start an empty workout" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "New routine" })).toBeTruthy();
  });

  it("keeps every workout within reach, however many there are", async () => {
    for (let d = 1; d <= 26; d++)
      net.server.workouts.push(
        finished(`Session ${d}`, d, [[BENCH, 60 + d, 5]]),
      );
    await open("/history");
    await step(/^June/, "earlier");
    await fireEvent.press(await screen.findByRole("button", { name: /^May/ }));
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    // 30 days back is past the first workout, so it stops there.
    expect(screen.getByRole("button", { name: /^Session 26, / })).toBeTruthy();
  });

  it("edits a finished workout's title and notes, compares it with last time, and shows PRs and reactions", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);

    const title = await screen.findByLabelText("Workout title");
    await fireEvent.changeText(title, "Push day");
    await fireEvent(title, "blur");
    await waitFor(() =>
      expect(
        db().prepare("SELECT title FROM workouts WHERE id = ?").get(push.id),
      ).toEqual({ title: "Push day" }),
    );

    const notes = screen.getByLabelText("Workout notes");
    await fireEvent.changeText(notes, "  Felt strong  ");
    await fireEvent(notes, "blur");
    await waitFor(() =>
      expect(
        db().prepare("SELECT notes FROM workouts WHERE id = ?").get(push.id),
      ).toEqual({ notes: "Felt strong" }),
    );

    expect(screen.getByText(/^vs /)).toBeTruthy();
    expect(screen.getByLabelText(/^Sets: [+−±]\d+$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Volume: [+−±]/)).toBeTruthy();
    expect(screen.getByLabelText("Claps from Mira and Jun")).toBeTruthy();
    // Bench beat the old 90 kg session, so its set holds records.
    expect(screen.getByLabelText(/, 100 kg × 5, .* PR/)).toBeTruthy();
  });

  it("saves your own workout as a routine", async () => {
    const { push } = seedHistory();
    await open(`/history/${push.id}`);
    // Renamed with the keyboard still up: the routine takes the new name, and the title saves.
    await fireEvent.changeText(
      await screen.findByLabelText("Workout title"),
      "Push A",
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Save as routine" }),
    );
    expect(await screen.findByText(/Push A/)).toBeTruthy();
    expect(
      db().prepare("SELECT name FROM routines WHERE owner_id = ?").all(USER_ID),
    ).toEqual([{ name: "Push A" }]);
    expect(
      db().prepare("SELECT title FROM workouts WHERE id = ?").get(push.id),
    ).toEqual({ title: "Push A" });
  });

  it("deletes a workout after confirming and goes back", async () => {
    const { push } = seedHistory();
    const router = await open("/");
    await step(/^Today, /, "earlier");
    await fireEvent.press(screen.getByRole("button", { name: /^Push, / }));
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Delete workout" }),
    );
    // A tap asks. Holding would have gone straight through.
    expect(await screen.findByText("Delete Push?")).toBeTruthy();
    expect(screen.getByText("2 sets. No undo.")).toBeTruthy();
    await answer("Delete");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(
      db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
    ).toBeUndefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Push, / })).toBeNull(),
    );
    // Three days ago is next in line now.
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    await step(/^Today, /, "earlier");
    expect(screen.getByRole("button", { name: /^Pull, / })).toBeTruthy();
  });

  it("shows the gone card after a delete that landed while another screen was open", async () => {
    const { push } = seedHistory();
    const router = await open(`/history/${push.id}`);
    await fireEvent.press(
      await screen.findByRole("button", { name: "Delete workout" }),
    );
    // The user opens an exercise before the delete lands.
    await act(async () => {
      expoRouter.push(`/exercises/${BENCH}`);
    });
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/exercises/${BENCH}`),
    );
    await answer("Delete");
    await waitFor(() =>
      expect(
        db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
      ).toBeUndefined(),
    );
    expect(router.getPathname()).toBe(`/exercises/${BENCH}`);
    await act(async () => {
      expoRouter.back();
    });
    expect(await screen.findByText("This workout was deleted")).toBeTruthy();
  });

  it("shows an exercise's progress with all-time bests and ranges", async () => {
    const { push } = seedHistory();
    const router = await open(`/exercises/${BENCH}`);

    expect(await screen.findByLabelText("Sessions: 2")).toBeTruthy();
    expect(screen.getByLabelText("Heaviest: 100 kg")).toBeTruthy();
    expect(screen.getByLabelText(/^Best set: /)).toBeTruthy();

    await fireEvent.press(
      screen.getByRole("button", { name: "See it over time" }),
    );
    await act(() => jest.advanceTimersByTimeAsync(1_500));
    // Six months holds both bench sessions.
    expect(
      screen.getByRole("button", { name: "6 months" }).props.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(
      screen.getByLabelText(/ over 2 sessions, from 105 kg to 116\.5 kg/),
    ).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "All time" }));
    expect(await screen.findByLabelText(/ over 2 sessions, /)).toBeTruthy();
    await fireEvent.press(
      screen.getByRole("button", { name: /^Open the workout from / }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
  });

  it("says so for an exercise you haven't logged", async () => {
    seedHistory();
    const unlogged = LIBRARY_EXERCISES.find(
      (e) => ![BENCH, ROW, SQUAT, CURL].includes(e.id),
    );
    if (!unlogged) throw new Error("fixture");
    await open(`/exercises/${unlogged.id}`);
    expect(await screen.findByLabelText("No sessions yet")).toBeTruthy();
  });
});
