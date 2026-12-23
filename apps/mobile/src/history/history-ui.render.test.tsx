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
import { userEvent } from "@testing-library/react-native";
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
import { AccessibilityInfo, Alert, AppState } from "react-native";
import { stage } from "@/iron/stage";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
// When set, home and history can't read, so a test can see the error states.
let mockFailReads = false;

jest.mock("@lite/core", () => {
  const actual = jest.requireActual<typeof import("@lite/core")>("@lite/core");
  const failing =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (mockFailReads) throw new Error("disk I/O error");
      return fn(...args);
    };
  return {
    ...actual,
    readSelfHome: failing(actual.readSelfHome),
    readSelfWorkouts: failing(actual.readSelfWorkouts),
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

/** The open question titled `title`: its words and its answers. */
async function findQuestion(title: string) {
  let node = await screen.findByRole("header", { name: title });
  while (!within(node).queryByRole("button", { name: "Keep" })) {
    if (!node.parent) throw new Error(`no answers under ${title}`);
    node = node.parent;
  }
  return within(node);
}

/** Holds the answer that goes ahead until it fires. */
async function holdAnswer(title: string, button: string): Promise<void> {
  const question = await findQuestion(title);
  await userEvent.longPress(question.getByRole("button", { name: button }), {
    duration: 700,
  });
}

describe("home, history and progress", () => {
  let consoleErrors: string[] = [];
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockFailReads = false;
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
    let errors: string[] = [];
    let unhandled: string[] = [];
    let systemAlerts: unknown[][] = [];
    try {
      await cleanup();
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      errors = [...consoleErrors];
      unhandled = [...net.unhandled];
      systemAlerts = [...alertSpy.mock.calls];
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
    // The app asks and tells in its own dialogs.
    expect(systemAlerts).toEqual([]);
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

  it("shows this week, your streak, rung bells and the last six workouts on Home", async () => {
    const { push } = seedHistory();
    for (const d of [50, 60, 70])
      net.server.workouts.push(finished(`Older ${d}`, d, [[SQUAT, 80, 5]]));
    const router = await open("/");

    expect(
      await screen.findByLabelText(
        /^Weekly streak: [1-9]\d* weeks?\. Best: [1-9]/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(/^Trained [1-9] days? this week: .*Tuesday/),
    ).toBeTruthy();

    expect(
      screen.getByRole("button", { name: "Start empty workout" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Routines" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Exercises" })).toBeTruthy();

    // Six recent workouts, newest first; the oldest one waits in History.
    expect(
      screen
        .getAllByRole("button", { name: /, \d+ sets?\b/ })
        .map((b) => String(b.props.accessibilityLabel).split(",")[0]),
    ).toEqual(["Push", "Pull", "Legs", "Old bench", "Older 50", "Older 60"]);

    // Both bells on one set make one row, and it opens that workout.
    await fireEvent.press(
      screen.getByRole("button", { name: "Your bell was rung for 1 PR" }),
    );
    const rung = await screen.findByRole("button", {
      name: `Jun and Mira rang the bell for your ${BENCH_NAME}, 100 kg, 5 reps`,
    });
    expect(within(rung).getByText("100×5")).toBeTruthy();
    await fireEvent.press(rung);
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    expect(await screen.findByLabelText("Workout title")).toBeTruthy();
    // Oldest first in the workout itself.
    expect(screen.getByLabelText("Mira and Jun rang the bell")).toBeTruthy();
  });

  /** The workouts listed in History, top to bottom. */
  const rowTitles = () =>
    screen
      .getAllByRole("button", { name: /, \d+ sets?, .*\bkg\b/ })
      .map((b) => String(b.props.accessibilityLabel).split(",")[0]);

  it("opens all history from Home", async () => {
    seedHistory();
    const router = await open("/");
    await fireEvent.press(
      await screen.findByRole("button", { name: "History" }),
    );
    await waitFor(() => expect(router.getPathname()).toBe("/history"));
    expect(
      await screen.findByRole("button", { name: /^Old bench, / }),
    ).toBeTruthy();
    expect(rowTitles()).toEqual(["Push", "Pull", "Legs", "Old bench"]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("offers another go when home or history can't be read, and clears its bar after", async () => {
    seedHistory();
    mockFailReads = true;
    const alert = jest.spyOn(Alert, "alert");
    const router = await open("/");
    expect(await screen.findByText("Couldn't load home")).toBeTruthy();
    mockFailReads = false;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    const history = await screen.findByRole("button", { name: "History" });

    mockFailReads = true;
    await fireEvent.press(history);
    await waitFor(() => expect(router.getPathname()).toBe("/history"));
    expect(await screen.findByText("Couldn't load history")).toBeTruthy();
    expect(screen.getByText("Error: disk I/O error")).toBeTruthy();
    expect(stage.has("bar")).toBe(true);
    // The screen says it, so no alert on top.
    expect(alert).not.toHaveBeenCalled();
    mockFailReads = false;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /^Old bench, / }),
    ).toBeTruthy();
    expect(stage.has("bar")).toBe(false);
  });

  it("shows an empty Home for a new account", async () => {
    await open("/");
    expect(
      await screen.findByLabelText("Weekly streak: 0 weeks. Best: 0 weeks."),
    ).toBeTruthy();
    expect(screen.getByLabelText("Trained 0 days this week")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start empty workout" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /, \d+ sets?\b/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Your bell was rung/ }),
    ).toBeNull();
  });

  it("pages through history 20 at a time", async () => {
    for (let d = 1; d <= 26; d++)
      net.server.workouts.push(
        finished(`Session ${d}`, d, [[BENCH, 60 + d, 5]]),
      );
    await open("/history");

    expect(
      await screen.findByRole("button", { name: /^Session 1, / }),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull(),
    );
    // The list only draws rows near its window, so make the window tall.
    const row = screen.getByRole("button", { name: /^Session 1, / });
    const tall = { width: 400, height: 10_000 };
    await fireEvent(row, "contentSizeChange", tall.width, tall.height);
    await fireEvent.scroll(row, {
      nativeEvent: {
        contentOffset: { x: 0, y: 0 },
        contentSize: tall,
        layoutMeasurement: tall,
      },
    });
    await waitFor(() => expect(rowTitles()).toHaveLength(26));
    expect(rowTitles()).toEqual(
      Array.from({ length: 26 }, (_, i) => `Session ${i + 1}`),
    );
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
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

    expect(
      screen.getByLabelText(
        "Against Pull: Sets +1, Reps +7, Volume +240 kg, Change +43%",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Mira and Jun rang the bell")).toBeTruthy();
    // Bench beat the old 90 kg session, so its set holds PRs.
    expect(
      screen.getByLabelText(/^Set 1, 100 kg, 5 reps, PR, .*Weight/),
    ).toBeTruthy();
    expect(screen.getByLabelText("PR: 1")).toBeTruthy();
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
    expect(
      await screen.findByRole("alert", {
        name: /^Saved as routine\. "Push A" is in your routines with 2 exercises/,
      }),
    ).toBeTruthy();
    expect(
      db().prepare("SELECT name FROM routines WHERE owner_id = ?").all(USER_ID),
    ).toEqual([{ name: "Push A" }]);
    expect(
      db().prepare("SELECT title FROM workouts WHERE id = ?").get(push.id),
    ).toEqual({ title: "Push A" });
  });

  it("deletes a workout after confirming and goes back", async () => {
    const { push } = seedHistory();
    const router = await open("/history");
    await fireEvent.press(
      await screen.findByRole("button", { name: /^Push, / }),
    );
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${push.id}`),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Delete workout" }),
    );
    const question = await findQuestion("Delete workout?");
    expect(question.getByText("Push, 2 sets")).toBeTruthy();
    // A quick tap on the answer isn't enough.
    await userEvent.press(question.getByRole("button", { name: "Delete" }));
    expect(
      db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
    ).toEqual({ id: push.id });
    await holdAnswer("Delete workout?", "Delete");
    await waitFor(() => expect(router.getPathname()).toBe("/history"));
    expect(
      db().prepare("SELECT id FROM workouts WHERE id = ?").get(push.id),
    ).toBeUndefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Push, / })).toBeNull(),
    );
    expect(rowTitles()).toEqual(["Pull", "Legs", "Old bench"]);
  });

  it("shows the gone card after a delete that landed while another screen was open", async () => {
    const { push } = seedHistory();
    const router = await open(`/history/${push.id}`);
    await fireEvent.press(
      await screen.findByRole("button", { name: "Delete workout" }),
    );
    await findQuestion("Delete workout?");
    // The user opens an exercise before the delete lands.
    await act(async () => {
      expoRouter.push(`/exercises/${BENCH}`);
    });
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/exercises/${BENCH}`),
    );
    await holdAnswer("Delete workout?", "Delete");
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
    expect(screen.queryByLabelText("Workout title")).toBeNull();
  });

  it("charts an exercise's progress with all-time bests and range tabs", async () => {
    seedHistory();
    await open(`/exercises/${BENCH}`);

    expect(await screen.findByLabelText("e1RM: 116.5 kg")).toBeTruthy();
    expect(screen.getByLabelText("best: 100 kg")).toBeTruthy();
    expect(screen.getByLabelText("best set: 500 kg")).toBeTruthy();
    expect(screen.getByLabelText("sessions: 2")).toBeTruthy();

    // Six months holds both bench sessions, and it opens on the latest.
    expect(
      screen.getByRole("radio", { name: "6M", checked: true }),
    ).toBeTruthy();
    const chart = () => screen.getByRole("adjustable");
    expect(chart()).toHaveAccessibleName("e1RM over 2 sessions, best 116.5 kg");
    expect(chart()).toHaveAccessibilityValue({ text: "116.5 kg, 16 Jun" });
    await userEvent.accessibilityAction(chart(), "decrement");
    expect(chart()).toHaveAccessibilityValue({ text: "105 kg, 8 May" });

    await fireEvent.press(screen.getByRole("radio", { name: "Weight" }));
    expect(chart()).toHaveAccessibleName("Weight over 2 sessions, best 100 kg");
    expect(chart()).toHaveAccessibilityValue({ text: "90 kg, 8 May" });

    await fireEvent.press(screen.getByRole("radio", { name: "All" }));
    expect(
      await screen.findByRole("radio", { name: "All", checked: true }),
    ).toBeTruthy();
    expect(chart()).toHaveAccessibleName(/^Weight over 2 sessions/);
  });

  it("shows the latest session again when a shorter range drops the picked one", async () => {
    seedHistory();
    await open(`/exercises/${BENCH}`);
    await screen.findByLabelText("sessions: 2");
    const chart = () => screen.getByRole("adjustable");
    await userEvent.accessibilityAction(chart(), "decrement");
    expect(chart()).toHaveAccessibilityValue({ text: "105 kg, 8 May" });
    await fireEvent.press(screen.getByRole("radio", { name: "3M" }));
    expect(chart()).toHaveAccessibilityValue({ text: "116.5 kg, 16 Jun" });
  });

  it("shows no bests or chart for an exercise you haven't logged", async () => {
    seedHistory();
    const unlogged = LIBRARY_EXERCISES.find(
      (e) => ![BENCH, ROW, SQUAT, CURL].includes(e.id),
    );
    if (!unlogged) throw new Error("fixture");
    await open(`/exercises/${unlogged.id}`);
    expect(
      await screen.findByRole("header", { name: unlogged.name }),
    ).toBeTruthy();
    // Long enough for the history read to land.
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole("adjustable")).toBeNull();
    expect(screen.queryByLabelText(/^sessions?: /)).toBeNull();
    expect(screen.queryByLabelText(/^best: /)).toBeNull();
  });
});
