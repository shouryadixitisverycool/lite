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
import { AccessibilityInfo, AppState, Share } from "react-native";
import { alertStore } from "@/ui/alert";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
let mockSqliteDb: DatabaseSync | null = null;
// What the document picker hands back next.
let mockPicked:
  | { canceled: true }
  | { canceled: false; name: string; text: string } = { canceled: true };

// While set, the importer waits on it between chunks, so a test can see the running state.
let mockImportGate: Promise<void> | null = null;

jest.mock("@lite/core", () => {
  const actual = jest.requireActual<typeof import("@lite/core")>("@lite/core");
  return {
    ...actual,
    previewHevyCsvImport: (
      text: string,
      options: Parameters<typeof actual.previewHevyCsvImport>[1],
    ) =>
      actual.previewHevyCsvImport(text, {
        ...options,
        // One workout per transaction, so there's a yield between workouts.
        maxRowsPerTransaction: 1,
        yieldToUi: async () => {
          if (mockImportGate) await mockImportGate;
        },
      }),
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

// The picker returns a cache file URI, and expo-file-system reads it.
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(async () =>
    mockPicked.canceled
      ? { canceled: true, assets: null }
      : {
          canceled: false,
          assets: [
            {
              name: mockPicked.name,
              uri: `file:///cache/${mockPicked.name}`,
              lastModified: 0,
            },
          ],
        },
  ),
}));

jest.mock("expo-file-system", () => ({
  File: class {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    async text() {
      if (mockPicked.canceled) throw new Error("nothing picked");
      return mockPicked.text;
    }
  },
}));

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const SERVER_URL = "https://lite.example.test";
const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const IPAD_ID: Uuid = "0193c8a1-0000-7000-8000-000000000003";
const LITE_WORKOUT: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";

const HEADER =
  "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe";
const row = (
  title: string,
  start: string,
  exercise: string,
  set: number,
  kg: number,
  reps: number,
) =>
  `"${title}","${start}","${start.replace("07:00", "08:00")}","","${exercise}","","",${set},normal,${kg},${reps},,,`;
/** Three workouts: two from before the first lite workout (June 1), one after. */
const HEVY_CSV = [
  HEADER,
  row("Push", "2024-01-15 07:00", "Bench Press (Barbell)", 0, 60, 8),
  row("Push", "2024-01-15 07:00", "Bench Press (Barbell)", 1, 62.5, 6),
  row("Push", "2024-01-15 07:00", "Zercher Carry", 0, 40, 1),
  row("Push", "2024-02-10 07:00", "Bench Press (Barbell)", 0, 65, 5),
  row("Legs", "2024-07-01 07:00", "Squat (Barbell)", 0, 100, 5),
].join("\n");

function liteWorkout(): PullWorkout {
  return {
    id: LITE_WORKOUT,
    ownerId: USER_ID,
    updatedAt: "2024-06-01T11:00:00.000Z",
    title: "First lite workout",
    notes: null,
    startedAt: "2024-06-01T10:00:00.000Z",
    finishedAt: "2024-06-01T11:00:00.000Z",
    routineId: null,
    source: "app",
    entries: [],
  };
}

// One class for the whole file: app-store.tsx reads globalThis.WebSocket once,
// when the first test imports it.
const sockets: FakeWebSocket[] = [];
class FakeWebSocket {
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
  sockets.length = 0;
  let rev = 0;
  const server = {
    workouts: [liteWorkout()],
    /** Pulls answer 503 while set, so the first sync never finishes. */
    failPulls: false,
    /** The device list and logout throw like an unreachable server while set. */
    offline: false,
    /** What logout answers with: 204, or 401 when the token is already gone. */
    logoutStatus: 204 as 204 | 401,
    /** Logout revokes the token, then the connection drops before the reply. */
    revokeThenFail: false,
    devices: [
      {
        id: DEVICE_ID,
        name: "Pixel 8",
        platform: "android",
        createdAt: "2026-01-01T00:00:00.000Z",
        lastSeenAt: new Date(NOW).toISOString(),
        current: true,
      },
      {
        id: IPAD_ID,
        name: "iPad Air",
        platform: "ios",
        createdAt: "2026-02-01T00:00:00.000Z",
        lastSeenAt: new Date(NOW - 3 * 86_400_000).toISOString(),
        current: false,
      },
    ],
  };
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
        if (server.failPulls) return json(503, { error: "unavailable" });
        const res: PullResponse = {
          serverTime: new Date().toISOString(),
          owners: [
            {
              userId: USER_ID,
              self: true,
              displayName: "alex",
              friendsSince: null,
            },
          ],
          profile: null,
          workouts: server.workouts,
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
        // Sent once; later pulls bring nothing new.
        server.workouts = [];
        return json(200, res);
      }
      if (url.pathname === "/v1/devices" && method === "GET") {
        if (server.offline) throw new Error("network down");
        return json(200, { devices: server.devices });
      }
      const device = /^\/v1\/devices\/([^/]+)$/.exec(url.pathname);
      if (device && method === "DELETE") {
        server.devices = server.devices.filter((d) => d.id !== device[1]);
        return json(204, null);
      }
      if (url.pathname === "/v1/server-invites" && method === "POST")
        return json(201, {
          code: "LIFT-2026",
          expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
        });
      if (url.pathname === "/v1/logout" && method === "POST") {
        if (server.revokeThenFail) {
          // The token is gone, but the reply never arrives.
          for (const socket of sockets) socket.close(4401, "revoked");
          throw new Error("connection reset");
        }
        if (server.offline) throw new Error("network down");
        if (server.logoutStatus === 401)
          return json(401, { error: "unauthorized" });
        // Like the real server: this device's live socket closes with 4401
        // before the reply goes out.
        for (const socket of sockets) socket.close(4401, "revoked");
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
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
    },
  };
}

const sql = <T,>(query: string, ...params: (string | number)[]) =>
  mockSqliteDb?.prepare(query).all(...params) as T[];

describe("settings and Hevy import", () => {
  let consoleErrors: string[] = [];
  let shareSpy: jest.SpiedFunction<typeof Share.share>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockSecureStore.clear();
    mockKvStore.clear();
    mockKvStore.set("splashSeen", "1");
    mockPicked = { canceled: true };
    mockImportGate = null;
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

  async function open(url: string) {
    jest.useFakeTimers({ now: NOW });
    return renderRouter("./src/app", { initialUrl: url });
  }

  /** Presses `button` in the open question, which must be titled `title`. */
  async function answer(title: string, button: string) {
    expect(await screen.findByText(title)).toBeTruthy();
    // The question lies over the page, so its button is the last one.
    const last = screen.getAllByRole("button", { name: button }).at(-1);
    if (!last) throw new Error(`no ${button} button on ${title}`);
    await fireEvent.press(last);
  }

  describe("settings", () => {
    it("saves the display name and switches kg and lb", async () => {
      await open("/settings");
      const field = await screen.findByLabelText("Display name");
      expect(field.props.value).toBe("alex");

      await fireEvent.changeText(field, "  Alex B ");
      await fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() =>
        expect(
          sql<{ display_name: string }>(
            "SELECT display_name FROM profiles WHERE id = ?",
            USER_ID,
          )[0]?.display_name,
        ).toBe("Alex B"),
      );
      // Saved, so the key to save goes away and the field shows the clean name.
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Save name" })).toBeNull(),
      );
      expect(screen.getByLabelText("Display name").props.value).toBe("Alex B");

      // An empty name doesn't save.
      await fireEvent.changeText(screen.getByLabelText("Display name"), "  ");
      await fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      expect(
        await screen.findByText("Enter a name your friends see."),
      ).toBeTruthy();

      const pounds = screen.getByRole("button", { name: "Pounds" });
      expect(pounds.props.accessibilityState.selected).toBe(false);
      await fireEvent.press(pounds);
      // The chip stays on lb after the write lands, so app.weightUnit followed it.
      await waitFor(() =>
        expect(
          sql<{ weight_unit: string }>(
            "SELECT weight_unit FROM profiles WHERE id = ?",
            USER_ID,
          )[0]?.weight_unit,
        ).toBe("lb"),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Pounds" }).props
            .accessibilityState.selected,
        ).toBe(true),
      );
      await waitFor(() => expect(net.pushedEntities).toContain("profile"));
    });

    it("shows sync status, and dismisses and clears sync errors", async () => {
      await open("/settings");
      expect(await screen.findByText("Synced")).toBeTruthy();

      const insert = mockSqliteDb?.prepare(
        "INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      insert?.run(
        "0193c8a1-0000-7000-8000-0000000000e1",
        "0193c8a1-0000-7000-8000-0000000000f1",
        "set",
        "0193c8a1-0000-7000-8000-0000000000c1",
        "invalid_field",
        "reps must be between 0 and 1000",
        NOW - 5 * 60_000,
      );
      insert?.run(
        "0193c8a1-0000-7000-8000-0000000000e2",
        "0193c8a1-0000-7000-8000-0000000000f2",
        "workout",
        "0193c8a1-0000-7000-8000-0000000000c2",
        "deleted",
        "The workout was deleted",
        NOW - 60_000,
      );
      mockSqliteDb
        ?.prepare(
          "UPDATE sync_meta SET hevy_deleted_skipped_ids_json = ? WHERE id = 1",
        )
        .run(JSON.stringify(["a", "b", "c"]));

      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      const header = await screen.findByRole("button", {
        name: "2 changes couldn't sync",
      });
      expect(
        screen.getByText("3 workouts skipped, you deleted them"),
      ).toBeTruthy();

      await fireEvent.press(header);
      expect(screen.getByText("reps must be between 0 and 1000")).toBeTruthy();
      expect(screen.getByText("The workout was deleted")).toBeTruthy();

      await fireEvent.press(
        screen.getByRole("button", {
          name: "Dismiss Set error: reps must be between 0 and 1000",
        }),
      );
      expect(
        await screen.findByRole("button", { name: "1 change couldn't sync" }),
      ).toBeTruthy();
      expect(screen.queryByText("reps must be between 0 and 1000")).toBeNull();

      await fireEvent.press(screen.getByRole("button", { name: "Clear all" }));
      await answer("Clear all sync errors?", "Clear all");
      await waitFor(() =>
        expect(screen.queryByText(/couldn't sync/)).toBeNull(),
      );
      expect(sql("SELECT id FROM sync_errors")).toHaveLength(0);
    });

    it("generates a server invite code and shares it", async () => {
      await open("/settings");
      expect(await screen.findByText("@alex lite.example.test")).toBeTruthy();
      await fireEvent.press(
        screen.getByRole("button", { name: "Generate server invite code" }),
      );
      expect(await screen.findByText("LIFT-2026")).toBeTruthy();
      expect(screen.getByText("Expires in 7 days Works once")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Share code" }));
      expect(shareSpy).toHaveBeenCalledTimes(1);
      const message = shareSpy.mock.calls[0]?.[0].message ?? "";
      expect(message).toContain("LIFT-2026");
      expect(message).toContain(SERVER_URL);
    });

    it("lists devices, retries when offline, and revokes another device", async () => {
      net.server.offline = true;
      await open("/settings");
      expect(
        await screen.findByText(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ).toBeTruthy();
      net.server.offline = false;
      await fireEvent.press(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByText("Pixel 8")).toBeTruthy();
      expect(screen.getByText("This one")).toBeTruthy();
      expect(screen.getByText(/^iOS.*3 days ago$/)).toBeTruthy();
      // No revoke button on this device.
      expect(
        screen.queryByRole("button", { name: "Revoke Pixel 8" }),
      ).toBeNull();

      await fireEvent.press(
        screen.getByRole("button", { name: "Revoke iPad Air" }),
      );
      await answer("Revoke iPad Air?", "Revoke");
      await waitFor(() => expect(screen.queryByText("iPad Air")).toBeNull());
      expect(net.calls).toContain(`DELETE /v1/devices/${IPAD_ID}`);
    });

    it("signs out on the server and keeps local data", async () => {
      await open("/settings");
      expect(await screen.findByText("Synced")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");

      expect(await screen.findByLabelText("Server URL")).toBeTruthy();
      expect(net.calls).toContain("POST /v1/logout");
      expect(sockets.some((x) => x.closed)).toBe(true);
      expect(mockSecureStore.has("session")).toBe(false);
      // Workouts stay.
      expect(
        sql("SELECT id FROM workouts WHERE id = ?", LITE_WORKOUT),
      ).toHaveLength(1);
      // No "sign-in expired" note: this sign-out was on purpose.
      expect(screen.queryByText(/sign-in expired/i)).toBeNull();

      // Sync stopped: nothing more goes out after a while.
      const after = net.calls.length;
      await act(() => jest.advanceTimersByTimeAsync(60_000));
      expect(
        net.calls.slice(after).filter((c) => c.includes("/sync/")),
      ).toEqual([]);
    });

    it("signs out on this phone anyway when the server can't be reached", async () => {
      await open("/settings");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.offline = true;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await answer("Couldn't reach lite.example.test", "Sign out anyway");
      expect(await screen.findByLabelText("Server URL")).toBeTruthy();
      expect(mockSecureStore.has("session")).toBe(false);
    });

    it("signs out without asking when the server already forgot the token", async () => {
      await open("/settings");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.logoutStatus = 401;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      expect(await screen.findByLabelText("Server URL")).toBeTruthy();
      expect(screen.queryByText(/^Couldn't/)).toBeNull();
      expect(screen.queryByText(/sign-in expired/i)).toBeNull();
    });

    it("asks to sign in again when you cancel after the server already revoked the token", async () => {
      await open("/settings");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.revokeThenFail = true;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await answer("Couldn't reach lite.example.test", "Cancel");
      expect(await screen.findByText(/sign-in expired/i)).toBeTruthy();
      expect(mockSecureStore.has("session")).toBe(false);
    });

    it("stays signed in when you cancel an offline sign-out", async () => {
      await open("/settings");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.offline = true;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await answer("Couldn't reach lite.example.test", "Cancel");
      expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
      expect(mockSecureStore.has("session")).toBe(true);
    });
  });

  describe("Hevy import", () => {
    it("asks for the first sync before importing", async () => {
      net.server.failPulls = true;
      await open("/settings/import-hevy");
      expect(
        await screen.findByText(
          "Sync once first, so nothing is imported twice",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Choose CSV file" }),
      ).toBeNull();

      net.server.failPulls = false;
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      expect(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      ).toBeTruthy();
    });

    it("moves on by itself when the first sync lands", async () => {
      net.server.failPulls = true;
      await open("/settings/import-hevy");
      expect(
        await screen.findByText(
          "Sync once first, so nothing is imported twice",
        ),
      ).toBeTruthy();
      net.server.failPulls = false;
      // The engine's own retry after the failed pull, no tap.
      await act(() => jest.advanceTimersByTimeAsync(120_000));
      expect(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      ).toBeTruthy();
    });

    it("explains a file that isn't a Hevy export", async () => {
      await open("/settings/import-hevy");
      mockPicked = {
        canceled: false,
        name: "strong.csv",
        text: "Date,Workout Name,Exercise Name\n2024-01-01,Push,Bench",
      };
      await fireEvent.press(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      );
      expect(
        await screen.findByText("This doesn't look like a Hevy export"),
      ).toBeTruthy();
      expect(screen.getByText(/^strong\.csv: /)).toBeTruthy();
      await fireEvent.press(
        screen.getByRole("button", { name: "Choose another file" }),
      );
      expect(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      ).toBeTruthy();
    });

    it("previews counts, follows the switch, imports with progress and sums up", async () => {
      const router = await open("/settings/import-hevy");
      // The first sync brings the first lite workout (June 1, 2024).
      await waitFor(() =>
        expect(
          sql("SELECT id FROM workouts WHERE id = ?", LITE_WORKOUT),
        ).toHaveLength(1),
      );
      mockPicked = { canceled: false, name: "workouts.csv", text: HEVY_CSV };
      await fireEvent.press(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      );

      expect(await screen.findByText("of 3 in workouts.csv")).toBeTruthy();
      expect(screen.getByLabelText("2 to import")).toBeTruthy();
      expect(screen.getByText(/^1 since .*, maybe logged/)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Import 2 workouts" }),
      ).toBeTruthy();

      const toggle = screen.getByRole("button", {
        name: "Also import 1 workout from after you started using lite",
      });
      expect(toggle.props.accessibilityState.selected).toBe(false);
      await fireEvent.press(toggle);
      const go = screen.getByRole("button", { name: "Import 3 workouts" });
      await fireEvent.press(go);
      // A second tap while it runs does nothing.
      await fireEvent.press(go);

      expect(await screen.findByText("5 sets")).toBeTruthy();
      expect(screen.getByText("3")).toBeTruthy();
      expect(screen.getByText("workouts")).toBeTruthy();
      expect(screen.getByText("1 new exercises")).toBeTruthy();
      expect(sql("SELECT id FROM workouts WHERE source = 'hevy'")).toHaveLength(
        3,
      );
      await waitFor(() => expect(net.pushedEntities).toContain("workout"));

      await fireEvent.press(
        screen.getByRole("button", { name: "See your history" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/"));
    });

    it("shows progress while it writes, and the same file again imports nothing", async () => {
      await open("/settings/import-hevy");
      await waitFor(() =>
        expect(
          sql("SELECT id FROM workouts WHERE id = ?", LITE_WORKOUT),
        ).toHaveLength(1),
      );
      mockPicked = { canceled: false, name: "workouts.csv", text: HEVY_CSV };
      await fireEvent.press(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      );
      let release = () => {};
      mockImportGate = new Promise<void>((r) => {
        release = r;
      });
      await fireEvent.press(
        await screen.findByRole("button", { name: "Import 2 workouts" }),
      );
      expect(await screen.findByRole("progressbar")).toBeTruthy();
      expect(screen.getByLabelText(/^Writing workouts/)).toBeTruthy();
      expect(screen.getByText("of 2")).toBeTruthy();
      // Back is hidden while it runs.
      expect(
        screen.queryByRole("button", { name: "Choose another file" }),
      ).toBeNull();
      mockImportGate = null;
      await act(async () => release());
      expect(
        await screen.findByText("1 after you started lite, skipped"),
      ).toBeTruthy();

      await fireEvent.press(
        screen.getByRole("button", { name: "See your history" }),
      );
      // Opened straight on the import, so back lands on home; reopen the import.
      await act(async () => {
        const { router } = require("expo-router");
        router.push("/settings/import-hevy");
      });
      await fireEvent.press(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      );
      expect(await screen.findByText("2 already here")).toBeTruthy();
      // Nothing new, but the PR pass can still run, for an import that died before it.
      await fireEvent.press(
        screen.getByRole("button", { name: "Recheck PRs" }),
      );
      expect(
        await screen.findByRole("button", { name: "See your history" }),
      ).toBeTruthy();
      expect(sql("SELECT id FROM workouts WHERE source = 'hevy'")).toHaveLength(
        2,
      );
    });
  });
});
