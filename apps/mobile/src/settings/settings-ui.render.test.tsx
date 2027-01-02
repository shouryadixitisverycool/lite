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
  customExerciseIdFor,
  PROTOCOL_VERSION,
  type PullResponse,
  type PullWorkout,
  type PushRequest,
  type PushResponse,
  type Uuid,
} from "@lite/core";
import { router } from "expo-router";
import {
  act,
  cleanup,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { AccessibilityInfo, Alert, AppState, ScrollView } from "react-native";
import { thisDevice } from "@/account/this-device";
import { isOldHelpClosed } from "@/exercises/old-help-offer";
import { forgetGlFailure, glFailed } from "@/stage/gl-support";
import { dragSheet, sheetDrags } from "@/ui/bottom-sheet.testing";
import { answerSheet, askedOnSheet } from "@/ui/confirm-sheet.testing";
import { Haptic } from "@/ui/haptic";
import { glyphs } from "@/ui/icon-glyphs";
import * as profile from "./profile";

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

const mockPush = {
  allowed: true,
  isAllowed: () => mockPush.allowed,
  register: jest.fn(async (..._args: string[]) => "push-token"),
  unregister: jest.fn(async (_deviceId: string) => {}),
  unregisterSaved: jest.fn(async () => {}),
  setFriends: jest.fn(),
  setVisibleWorkout: jest.fn(),
  openSettings: jest.fn(),
};

jest.mock("expo", () => {
  const actual = jest.requireActual<typeof import("expo")>("expo");
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) =>
      name === "PushNotifications"
        ? mockPush
        : actual.requireOptionalNativeModule(name),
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

// The picker returns a cache file URI, and fetch() reads it.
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

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const SERVER_URL = "https://lite.example.test";
const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const OTHER_USER_ID: Uuid = "0193c8a1-0000-7000-8000-0000000000ff";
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
    private: false,
    reactions: [],
    comments: [],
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
    /** The server has dropped this app's version of the protocol. */
    needsNewApp: false,
    /** The device list and logout throw like an unreachable server while set. */
    offline: false,
    /** The device list, the push settings and logout wait for it while set. */
    hold: null as Promise<void> | null,
    /** What logout answers with: 204, or 401 when the token is already gone. */
    logoutStatus: 204 as 204 | 401,
    /** Logout revokes the token, then the connection drops before the reply. */
    revokeThenFail: false,
    /** Whose account a sign-in and the pulls answer for. */
    userId: USER_ID,
    /** 404 is a server from before push. */
    push: {
      status: 200,
      enabled: true,
      failPatch: false,
      signedOut: false,
      categories: {
        friendStarted: true,
        friendFinished: true,
        friendPr: true,
        reaction: true,
        comment: true,
        answer: true,
        joined: true,
        fromTheFuture: true,
      } as Record<string, boolean>,
    },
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
  const pushSettings = () => ({
    enabled: server.push.enabled,
    firebase: server.push.enabled
      ? {
          projectId: "lite-demo",
          appId: "1:1:android:a",
          apiKey: "key",
          senderId: "1",
        }
      : null,
    categories: { ...server.push.categories },
  });
  const pushTokens: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const json = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });

  const fetchMock = jest.fn(
    async (input: string, init?: { method?: string; body?: string }) => {
      if (input.startsWith("file:///cache/")) {
        const picked = mockPicked;
        if (picked.canceled) throw new Error("nothing picked");
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          json: async () => {
            throw new Error("CSV file is not JSON");
          },
          text: async () => picked.text,
        };
      }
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
          protocolVersion: PROTOCOL_VERSION + (server.needsNewApp ? 1 : 0),
          minProtocolVersion: PROTOCOL_VERSION + (server.needsNewApp ? 1 : 0),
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
        if (server.hold) await server.hold;
        if (server.failPulls) return json(503, { error: "unavailable" });
        const res: PullResponse = {
          serverTime: new Date().toISOString(),
          owners: [
            {
              userId: server.userId,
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
          people: [],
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
        if (server.hold) await server.hold;
        if (server.offline) throw new Error("network down");
        return json(200, { devices: server.devices });
      }
      const device = /^\/v1\/devices\/([^/]+)$/.exec(url.pathname);
      if (device && method === "DELETE") {
        if (server.hold) await server.hold;
        if (server.offline) throw new Error("network down");
        server.devices = server.devices.filter((d) => d.id !== device[1]);
        return json(204, null);
      }
      if (url.pathname === "/v1/server-invites" && method === "POST")
        return json(201, {
          code: "7KQ2M-XW9PD-0F3RT-HB8NC",
          url: `${SERVER_URL}/join/7KQ2M-XW9PD-0F3RT-HB8NC`,
          expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
        });
      if (url.pathname === "/v1/push" && method === "GET") {
        if (server.hold) await server.hold;
        return json(server.push.status, pushSettings());
      }
      if (url.pathname === "/v1/push/token" && method === "PUT") {
        pushTokens.push(JSON.parse(init?.body ?? "{}").token);
        return json(204, null);
      }
      if (url.pathname === "/v1/push/categories" && method === "PATCH") {
        if (server.hold) await server.hold;
        if (server.push.signedOut) return json(401, { error: "unauthorized" });
        if (server.push.failPatch) return json(503, { error: "unavailable" });
        Object.assign(server.push.categories, JSON.parse(init?.body ?? "{}"));
        return json(200, pushSettings());
      }
      if (url.pathname === "/v1/login" && method === "POST")
        return json(200, {
          user: {
            id: server.userId,
            username: "alex",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          deviceId: DEVICE_ID,
          token: "test-token",
        });
      if (url.pathname === "/v1/logout" && method === "POST") {
        if (server.revokeThenFail) {
          // The token is gone, but the reply never arrives.
          for (const socket of sockets) socket.close(4401, "revoked");
          throw new Error("connection reset");
        }
        if (server.hold) await server.hold;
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
    pushTokens,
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
  let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
  let net: ReturnType<typeof installFakeServer>;
  let appStateBefore: unknown;

  beforeEach(() => {
    mockSecureStore.clear();
    mockKvStore.clear();
    mockKvStore.set("splashSeen", "1");
    mockPicked = { canceled: true };
    mockImportGate = null;
    mockPush.allowed = true;
    mockPush.register.mockClear();
    mockPush.unregister.mockClear();
    mockPush.unregisterSaved.mockClear();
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

  /** Holds the device list and the push settings until the returned function runs. */
  function holdServer() {
    let release = () => {};
    net.server.hold = new Promise<void>((r) => {
      release = r;
    });
    return () => act(async () => release());
  }

  /** Presses `button` on the open question, which must be titled `title`. */
  async function answer(title: string, button: string) {
    await waitFor(() => expect(askedOnSheet()?.title).toBe(title));
    await answerSheet(button);
  }

  it("says what to try when the database can't be opened, without the raw error", async () => {
    mockSqliteDb?.close();
    mockSqliteDb = null;
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await open("/settings");
    expect(
      await screen.findByRole("header", {
        name: "lite couldn't open your workouts",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/^Close lite and open it again\./)).toBeTruthy();
    expect(
      screen.getByText(/deletes any workouts that haven't synced/),
    ).toBeTruthy();
    expect(screen.queryByText(/not initialized/)).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "Couldn't open the database",
      expect.objectContaining({ message: "test database not initialized" }),
    );
  });

  describe("settings", () => {
    it("saves the display name", async () => {
      await open("/settings/account");
      const change = (name: string) =>
        fireEvent.press(
          screen.getByRole("button", { name: `Change name, ${name}` }),
        );
      await screen.findByRole("button", { name: "Change name, alex" });
      await change("alex");
      const field = screen.getByLabelText("Name your friends see");
      expect(field.props.value).toBe("alex");

      await fireEvent.changeText(field, "  Alex B ");
      await fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      expect(
        await screen.findByText("Saved. Friends see it after the next sync."),
      ).toBeTruthy();
      expect(
        sql<{ display_name: string }>(
          "SELECT display_name FROM profiles WHERE id = ?",
          USER_ID,
        )[0]?.display_name,
      ).toBe("Alex B");
      await waitFor(() => expect(net.pushedEntities).toContain("profile"));

      // An empty name doesn't save.
      await change("Alex B");
      await fireEvent.changeText(
        screen.getByLabelText("Name your friends see"),
        "  ",
      );
      await fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      expect(
        await screen.findByText("Enter a name your friends see."),
      ).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByText("Alex B")).toBeTruthy();
      expect(screen.queryByLabelText("Name your friends see")).toBeNull();

      await act(async () => router.push("/settings"));
      expect(
        await screen.findByRole("button", { name: "Account, Alex B. Synced" }),
      ).toBeTruthy();
    });

    it("puts a screen reader back on your name after Save and after Cancel", async () => {
      const follow = jest
        .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
        .mockClear();
      await open("/settings/account");
      const change = async (from: string) =>
        fireEvent.press(
          await screen.findByRole("button", { name: `Change name, ${from}` }),
        );
      await change("alex");
      await fireEvent.changeText(
        screen.getByLabelText("Name your friends see"),
        "Alex B",
      );
      expect(follow).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      await screen.findByText("Saved. Friends see it after the next sync.");
      // Android drops an event for a view that isn't on screen yet.
      expect(follow).not.toHaveBeenCalled();
      await waitFor(() => expect(follow).toHaveBeenCalledTimes(1));

      await change("Alex B");
      await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(follow).toHaveBeenCalledTimes(2));
      expect(follow).toHaveBeenLastCalledWith(expect.anything(), "focus");
    });

    it("keeps a name another phone changed while the field was open and untouched", async () => {
      await open("/settings/account");
      const change = async (from: string) => {
        await fireEvent.press(
          await screen.findByRole("button", { name: `Change name, ${from}` }),
        );
        return screen.getByLabelText("Name your friends see");
      };
      const save = () =>
        fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      await fireEvent.changeText(await change("alex"), "Alex B");
      await save();
      const field = await change("Alex B");
      expect(field.props.value).toBe("Alex B");

      mockSqliteDb?.exec("UPDATE profiles SET display_name = 'Robin'");
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      await waitFor(() =>
        expect(screen.getByLabelText("Name your friends see").props.value).toBe(
          "Robin",
        ),
      );
      await save();
      await screen.findByRole("button", { name: "Change name, Robin" });
      expect(sql("SELECT display_name FROM profiles")).toEqual([
        { display_name: "Robin" },
      ]);

      // Cancel drops what you typed.
      await fireEvent.changeText(await change("Robin"), "Sam");
      await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
      await screen.findByRole("button", { name: "Change name, Robin" });
    });

    it("shows your workouts, and keeps what you typed when the 3D fails", async () => {
      jest.spyOn(console, "warn").mockImplementation(() => {});
      await open("/settings/account");
      expect(await screen.findByText("1 workout")).toBeTruthy();
      expect(screen.getByText(/^Since /)).toBeTruthy();
      expect(screen.getByTestId("you")).toBeTruthy();
      await fireEvent.press(
        screen.getByRole("button", { name: "Change name, alex" }),
      );
      await fireEvent.changeText(
        screen.getByLabelText("Name your friends see"),
        "Sam\nLee",
      );
      try {
        await act(async () => glFailed(new Error("no context")));
        expect(screen.queryByTestId("you")).toBeNull();
        expect(screen.getByLabelText("Name your friends see").props.value).toBe(
          "Sam Lee",
        );
      } finally {
        await act(async () => forgetGlFailure());
      }
    });

    it("has an arrow on Look, which opens the themes and the bottom bar", async () => {
      await open("/settings");
      const look = await screen.findByRole("button", {
        name: "Look. Themes and bottom bar",
      });
      const arrow = String.fromCharCode(glyphs.chevron_right);
      // Only drawn: the button's name already says where it goes.
      expect(within(look).queryByText(arrow)).toBeNull();
      within(look).getByText(arrow, { includeHiddenElements: true });
      await fireEvent.press(look);
      await screen.findByRole("button", { name: "Lite, light and dark" });
      expect(screen).toHavePathname("/settings/appearance");
    });

    it("switches kg and lb", async () => {
      await open("/settings/weights");
      const pounds = await screen.findByRole("tab", { name: "Pounds" });
      expect(
        screen.getByText("Logged sets keep the same weight."),
      ).toBeTruthy();
      expect(pounds.props.accessibilityState.selected).toBe(false);
      await fireEvent.press(pounds);
      // The pill stays on lb after the write lands, so app.weightUnit followed it.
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
          screen.getByRole("tab", { name: "Pounds" }).props.accessibilityState
            .selected,
        ).toBe(true),
      );
      await waitFor(() => expect(net.pushedEntities).toContain("profile"));
    });

    it("sets who can see new workouts, and syncs it", async () => {
      await open("/settings/friends");
      await screen.findByLabelText("Who sees new workouts");
      const tab = (name: string) =>
        within(screen.getByLabelText("Who sees new workouts")).getByRole(
          "tab",
          { name },
        );
      expect(tab("Friends").props.accessibilityState.selected).toBe(true);
      expect(screen.getByText("Who sees new workouts")).toBeTruthy();
      for (const [name, saved] of [
        ["Only me", 1],
        ["Friends", 0],
      ] as const) {
        await fireEvent.press(tab(name));
        await waitFor(() =>
          expect(
            sql(
              "SELECT private_by_default FROM profiles WHERE id = ?",
              USER_ID,
            ),
          ).toEqual([{ private_by_default: saved }]),
        );
        await waitFor(() =>
          expect(tab(name).props.accessibilityState.selected).toBe(true),
        );
      }
      await waitFor(() => expect(net.pushedEntities).toContain("profile"));
    });

    it("keeps the username as the name when a choice comes before the first sync", async () => {
      net.server.failPulls = true;
      await open("/settings/friends");
      const choice = await screen.findByLabelText("Who sees new workouts");
      expect(sql("SELECT first_sync_done FROM sync_meta")).toEqual([
        { first_sync_done: 0 },
      ]);
      expect(sql("SELECT id FROM profiles")).toEqual([]);
      await fireEvent.press(
        within(choice).getByRole("tab", { name: "Only me" }),
      );
      await waitFor(() =>
        expect(
          sql("SELECT display_name, private_by_default FROM profiles"),
        ).toEqual([{ display_name: "", private_by_default: 1 }]),
      );
      await waitFor(() =>
        expect(
          within(screen.getByLabelText("Who sees new workouts")).getByRole(
            "tab",
            { name: "Only me" },
          ).props.accessibilityState.selected,
        ).toBe(true),
      );
      await act(async () => router.push("/settings/account"));
      expect(
        await screen.findByRole("button", { name: "Change name, alex" }),
      ).toBeTruthy();
    });

    it("shows sync status, and dismisses and clears sync errors", async () => {
      await open("/settings/account");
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
      insert?.run(
        "0193c8a1-0000-7000-8000-0000000000e3",
        "0193c8a1-0000-7000-8000-0000000000f3",
        "routine",
        "0193c8a1-0000-7000-8000-0000000000c3",
        "too_large",
        "",
        NOW - 30_000,
      );
      mockSqliteDb
        ?.prepare(
          "UPDATE sync_meta SET hevy_deleted_skipped_ids_json = ? WHERE id = 1",
        )
        .run(JSON.stringify(["a", "b", "c"]));

      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      expect(
        await screen.findByText("The server refused 3 changes"),
      ).toBeTruthy();
      expect(screen.getByText("They're still on this phone.")).toBeTruthy();
      expect(screen.getByText("reps must be between 0 and 1000")).toBeTruthy();
      expect(screen.getByText("The workout was deleted")).toBeTruthy();
      // The code shows only when there is no message.
      expect(screen.queryByText("invalid_field")).toBeNull();
      expect(screen.getByText("too_large")).toBeTruthy();
      expect(screen.getByText(/^Set, \d+ min ago$/)).toBeTruthy();

      await fireEvent.press(
        screen.getByRole("button", {
          name: "Dismiss Set error: reps must be between 0 and 1000",
        }),
      );
      expect(
        await screen.findByText("The server refused 2 changes"),
      ).toBeTruthy();
      expect(screen.getByText("Everything else is synced")).toBeTruthy();
      expect(screen.queryByText("Synced")).toBeNull();
      expect(screen.queryByText("reps must be between 0 and 1000")).toBeNull();

      await act(async () => router.push("/settings"));
      expect(
        await screen.findByRole("button", {
          name: "Account, alex. 2 changes didn't sync",
        }),
      ).toBeTruthy();
      expect(
        screen.getByText("3 workouts skipped because you deleted them"),
      ).toBeTruthy();
      await act(async () => router.back());

      await fireEvent.press(screen.getByRole("button", { name: "Clear all" }));
      expect(askedOnSheet()?.message).toBe(
        "The changes stay on this phone, and won't be sent again.",
      );
      await answer("Clear all these messages?", "Clear all");
      await waitFor(() =>
        expect(screen.queryByText(/^The server refused/)).toBeNull(),
      );
      expect(sql("SELECT id FROM sync_errors")).toHaveLength(0);
    });

    it("shows five refused changes, and the others when you ask", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      const insert = mockSqliteDb?.prepare(
        "INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      for (let i = 1; i <= 7; i++)
        insert?.run(
          `0193c8a1-0000-7000-8000-0000000000e${i}`,
          `0193c8a1-0000-7000-8000-0000000000f${i}`,
          "set",
          `0193c8a1-0000-7000-8000-0000000000c${i}`,
          "invalid_field",
          `Reason ${i}`,
          NOW,
        );
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      await screen.findByText("The server refused 7 changes");
      expect(screen.getAllByText(/^Reason /)).toHaveLength(5);
      await fireEvent.press(screen.getByRole("button", { name: "Show more" }));
      expect(screen.getAllByText(/^Reason /)).toHaveLength(7);
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("invites someone new through the add-friend sheet", async () => {
      const router = await open("/settings/friends");
      await screen.findByRole("button", { name: "Invite someone new" });
      // The button says it all.
      expect(screen.queryByText(/^Invite someone to/)).toBeNull();
      expect(screen.queryByText(/need an invite/)).toBeNull();
      await fireEvent.press(
        screen.getByRole("button", { name: "Invite someone new" }),
      );
      await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
      // It opens on the side for someone without an account.
      expect(
        await screen.findByRole("switch", { name: "Add as friend" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Create invite link" }),
      ).toBeNull();
      await fireEvent.press(
        screen.getByRole("button", { name: "Create sign-up invite" }),
      );
      expect(await screen.findByText("7KQ2M-XW9PD-0F3RT-HB8NC")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(router.getPathname()).toBe("/settings/friends"),
      );
    });

    it("lists your phones, retries when offline, and removes another one", async () => {
      net.server.offline = true;
      await open("/settings/account");
      expect(
        await screen.findByText(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ).toBeTruthy();
      expect(screen.getByText(thisDevice.name)).toBeTruthy();
      expect(screen.getByText("This phone")).toBeTruthy();
      net.server.offline = false;
      await fireEvent.press(screen.getByRole("button", { name: "Try again" }));

      expect(await screen.findByText("Pixel 8")).toBeTruthy();
      expect(screen.getByText("This phone")).toBeTruthy();
      expect(screen.getByText("lite.example.test")).toBeTruthy();
      expect(screen.getByText("@alex")).toBeTruthy();
      expect(screen.getByText("iOS, 3 days ago")).toBeTruthy();
      expect(screen.queryByText(/devices signed in/)).toBeNull();
      // This one can only sign out.
      expect(
        screen.queryByRole("button", { name: "Remove Pixel 8" }),
      ).toBeNull();

      await fireEvent.press(
        screen.getByRole("button", { name: "Remove iPad Air" }),
      );
      await answer("Remove iPad Air?", "Remove");
      await waitFor(() => expect(screen.queryByText("iPad Air")).toBeNull());
      expect(net.calls).toContain(`DELETE /v1/devices/${IPAD_ID}`);
    });

    it("has this phone there while it looks for the others", async () => {
      const release = holdServer();
      await open("/settings/account");
      const loading = await screen.findByText("Looking for your other phones");
      expect(loading.props.accessibilityState).toEqual({ busy: true });
      expect(screen.getByText(thisDevice.name)).toBeTruthy();
      expect(screen.getByText("This phone")).toBeTruthy();

      await release();
      expect(await screen.findByText("iPad Air")).toBeTruthy();
      expect(screen.queryByText("Looking for your other phones")).toBeNull();
    });

    // Which comes first on the page.
    const first = () => {
      const page = JSON.stringify(screen.toJSON());
      return page.indexOf('"Sync now"') < page.indexOf('"iPad Air"')
        ? "sync"
        : "phones";
    };

    it("puts sync over the phones only while something's wrong, and holds it there through a retry", async () => {
      const follow = jest
        .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
        .mockClear();
      net.server.failPulls = true;
      await open("/settings/account");
      await screen.findByText("Can't reach your server");
      await screen.findByText("iPad Air");
      expect(first()).toBe("sync");

      const release = holdServer();
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      expect(await screen.findByText("Syncing")).toBeTruthy();
      expect(first()).toBe("sync");
      // The old reason is out of sight, and its room stays.
      expect(screen.queryByText(/^Retrying/)).toBeNull();
      screen.getByText(/^Retrying/, { includeHiddenElements: true });
      expect(follow).not.toHaveBeenCalled();

      net.server.failPulls = false;
      await release();
      expect(await screen.findByText("Synced")).toBeTruthy();
      await waitFor(() => expect(first()).toBe("phones"));
      // Your tap moved it, so a screen reader goes along.
      await waitFor(() =>
        expect(follow).toHaveBeenCalledWith(expect.anything(), "focus"),
      );
    });

    it("tells a screen reader about changes refused while you were away", async () => {
      const said = jest
        .spyOn(AccessibilityInfo, "announceForAccessibility")
        .mockClear();
      const follow = jest
        .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
        .mockClear();
      await open("/settings/account");
      await screen.findByText("Synced");
      await act(async () => router.push("/settings/appearance"));
      mockSqliteDb?.exec(
        `INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES ('0193c8a1-0000-7000-8000-0000000000e7', '0193c8a1-0000-7000-8000-0000000000f7', 'set', '0193c8a1-0000-7000-8000-0000000000c7', 'invalid_field', 'reps must be between 0 and 1000', ${NOW})`,
      );
      expect(said).not.toHaveBeenCalled();
      await act(async () => router.back());
      await screen.findByText("The server refused 1 change");
      expect(said.mock.calls).toEqual([
        ["The server refused 1 change. Everything else is synced"],
      ]);

      // You dismissed it, so a screen reader goes along.
      follow.mockClear();
      await fireEvent.press(screen.getByRole("button", { name: /^Dismiss / }));
      await screen.findByText("Synced");
      await waitFor(() =>
        expect(follow).toHaveBeenCalledWith(expect.anything(), "focus"),
      );
      expect(said).toHaveBeenCalledTimes(1);
    });

    it("keeps a screen reader's place when the last refused change goes while sync is failing", async () => {
      net.server.failPulls = true;
      await open("/settings/account");
      await screen.findByText("Can't reach your server");
      await act(async () => router.push("/settings/appearance"));
      mockSqliteDb?.exec(
        `INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES ('0193c8a1-0000-7000-8000-0000000000e8', '0193c8a1-0000-7000-8000-0000000000f8', 'set', '0193c8a1-0000-7000-8000-0000000000c8', 'invalid_field', 'reps must be between 0 and 1000', ${NOW})`,
      );
      await act(async () => router.back());
      await screen.findByText("The server refused 1 change");
      const follow = jest
        .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
        .mockClear();
      await fireEvent.press(screen.getByRole("button", { name: /^Dismiss / }));
      await waitFor(() =>
        expect(screen.queryByText("The server refused 1 change")).toBeNull(),
      );
      await waitFor(() => expect(follow).toHaveBeenCalledTimes(1));
      expect(screen.getByText("Can't reach your server")).toBeTruthy();
    });

    it("moves a screen reader at once when the last refused change goes during a sync", async () => {
      await open("/settings");
      mockSqliteDb?.exec(
        `INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES ('0193c8a1-0000-7000-8000-0000000000e9', '0193c8a1-0000-7000-8000-0000000000f8', 'set', '0193c8a1-0000-7000-8000-0000000000c8', 'invalid_field', 'reps must be between 0 and 1000', ${NOW})`,
      );
      await act(async () => router.push("/settings/account"));
      await screen.findByText("The server refused 1 change");
      await screen.findByText("iPad Air");
      const release = holdServer();
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      await screen.findByText("Syncing");
      const follow = jest
        .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
        .mockClear();
      await fireEvent.press(screen.getByRole("button", { name: /^Dismiss / }));
      await waitFor(() => expect(follow).toHaveBeenCalledTimes(1));
      expect(screen.getByText("Syncing")).toBeTruthy();
      await release();
      await screen.findByText("Synced");
    });

    it("says why sync stopped over the phones when the app is too old", async () => {
      net.server.needsNewApp = true;
      await open("/settings/account");
      expect(await screen.findByText("Sync paused")).toBeTruthy();
      // The app's own notice says it too.
      expect(
        screen.getAllByText("Update lite to keep syncing.").length,
      ).toBeGreaterThan(0);
      await screen.findByText("iPad Air");
      expect(first()).toBe("sync");
    });

    it("signs out on the server and keeps local data", async () => {
      mockKvStore.set(
        "restSettings",
        JSON.stringify({ sound: true, exercises: { [LITE_WORKOUT]: 60 } }),
      );
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");

      // It opens on "Sign in", and only the password is left to type.
      expect(
        await screen.findByRole("header", { name: "Sign in" }),
      ).toBeTruthy();
      const typed = (label: string) => screen.getByLabelText(label).props.value;
      expect(typed("Server URL")).toBe(SERVER_URL);
      expect(typed("Username")).toBe("alex");
      expect(typed("Password")).toBe("");
      expect(JSON.stringify([...mockKvStore])).not.toContain("test-token");
      expect(net.calls).toContain("POST /v1/logout");
      expect(sockets.some((x) => x.closed)).toBe(true);
      expect(mockSecureStore.has("session")).toBe(false);
      // The rests of this account's exercises go. How the phone alerts stays.
      const kept = () => JSON.parse(mockKvStore.get("restSettings") ?? "");
      await waitFor(() => expect(kept().exercises).toEqual({}));
      expect(kept().sound).toBe(true);
      // Workouts stay.
      expect(
        sql("SELECT id FROM workouts WHERE id = ?", LITE_WORKOUT),
      ).toHaveLength(1);
      // No "sign-in expired" note: this sign-out was on purpose.
      expect(screen.queryByText(/sign-in expired/)).toBeNull();

      // Sync stopped: nothing more goes out after a while.
      const after = net.calls.length;
      await act(() => jest.advanceTimersByTimeAsync(60_000));
      expect(
        net.calls.slice(after).filter((c) => c.includes("/sync/")),
      ).toEqual([]);
    });

    it("forgets the rests of exercises even when a slow save lands after signing out", async () => {
      mockKvStore.set(
        "restSettings",
        JSON.stringify({ exercises: { [LITE_WORKOUT]: 60 } }),
      );
      const storage = require("expo-sqlite/kv-store").default as {
        setItem: jest.Mock<(key: string, value: string) => Promise<void>>;
      };
      const save = storage.setItem.getMockImplementation();
      if (!save) throw new Error("no setItem");
      let land = () => {};
      const held = new Promise<void>((resolve) => {
        land = resolve;
      });
      let saves = 0;
      storage.setItem.mockImplementation(async (key, value) => {
        if (key === "restSettings" && ++saves === 1) await held;
        await save(key, value);
      });
      try {
        await open("/settings");
        await fireEvent.press(await screen.findByRole("tab", { name: "Both" }));
        await waitFor(() => expect(saves).toBe(1));
        await act(async () => router.push("/settings/account"));
        await screen.findByRole("button", { name: "Sign out" });
        await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
        await answer("Sign out?", "Sign out");
        await screen.findByRole("header", { name: "Sign in" });
        await act(async () => land());
        await waitFor(() =>
          expect(
            JSON.parse(mockKvStore.get("restSettings") ?? ""),
          ).toMatchObject({ sound: true }),
        );
        await waitFor(() =>
          expect(
            JSON.parse(mockKvStore.get("restSettings") ?? "").exercises,
          ).toEqual({}),
        );
      } finally {
        land();
        storage.setItem.mockImplementation(save);
      }
    });

    const gym = () => JSON.parse(mockKvStore.get("gym") ?? "{}");
    const tap = async (name: string) =>
      fireEvent.press(await screen.findByRole("button", { name }));

    it("turns bars and plates on and off, and adds a size", async () => {
      await open("/settings/weights");
      await tap("Bars and plates");
      await tap("15 kg plate");
      await waitFor(() =>
        expect(gym().kg).toEqual({ plates: [25, 20, 10, 5, 2.5, 1.25] }),
      );
      expect(
        screen.getByRole("button", { name: "15 kg plate", selected: false }),
      ).toBeTruthy();

      await tap("Add EZ bar");
      expect(
        screen.getByRole("button", { name: "Done", disabled: true }),
      ).toBeTruthy();
      expect(sheetDrags()).toBe(true);
      await tap("1");
      expect(sheetDrags()).toBe(false);
      await dragSheet(200);
      for (const key of ["2", "Done"]) await tap(key);
      await waitFor(() => expect(gym().kg.ez).toEqual([12, 10, 7.5]));

      // One bar has to stay.
      for (const size of [12, 10, 7.5]) await tap(`${size} kg EZ bar`);
      await waitFor(() => expect(gym().kg.ez).toEqual([7.5]));
      expect(
        screen.getByRole("button", { name: "7.5 kg EZ bar", selected: true }),
      ).toBeTruthy();
      // Pounds have their own.
      expect(gym().lb).toEqual({});
      expect(sql("SELECT * FROM outbox")).toEqual([]);
    });

    it("keeps the gym's bars and plates when you sign out, but not the bar of each exercise", async () => {
      const kit = JSON.stringify({ kg: { ez: [12] }, lb: {} });
      mockKvStore.set("gym", kit);
      mockKvStore.set(
        "exerciseBars",
        JSON.stringify({ kg: { [LITE_WORKOUT]: 10 }, lb: {} }),
      );
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await screen.findByRole("header", { name: "Sign in" });
      await waitFor(() => expect(mockKvStore.has("exerciseBars")).toBe(false));
      expect(mockKvStore.get("gym")).toBe(kit);
    });

    it("signs out on this phone anyway when the server can't be reached", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.offline = true;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await answer("Sign out on this phone only?", "Sign out anyway");
      await screen.findByRole("header", { name: "Sign in" });
      expect(mockSecureStore.has("session")).toBe(false);
    });

    it("says when the server can't be reached, then synced once it answers", async () => {
      net.server.failPulls = true;
      await open("/settings/account");
      expect(await screen.findByText("Can't reach your server")).toBeTruthy();
      expect(screen.getByText(/^Retrying in \d+s\.$/)).toBeTruthy();
      net.server.failPulls = false;
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      expect(await screen.findByText("Synced")).toBeTruthy();
    });

    it("shows a refused change without a tap", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      mockSqliteDb
        ?.prepare(
          "INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "0193c8a1-0000-7000-8000-0000000000e1",
          "0193c8a1-0000-7000-8000-0000000000f1",
          "set",
          "0193c8a1-0000-7000-8000-0000000000c1",
          "invalid_field",
          "reps must be between 0 and 1000",
          NOW,
        );
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      expect(
        await screen.findByText("reps must be between 0 and 1000"),
      ).toBeTruthy();
    });

    it("signs out without asking when the server already forgot the token", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.logoutStatus = 401;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await screen.findByRole("header", { name: "Sign in" });
      expect(askedOnSheet()).toBeNull();
      expect(screen.queryByText(/sign-in expired/)).toBeNull();
    });

    it("takes the question away when the server ends the sign-in while it's open", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      expect(askedOnSheet()?.title).toBe("Sign out?");
      await act(async () => {
        for (const socket of sockets) socket.close(4401, "revoked");
      });
      expect(await screen.findByText(/sign-in expired/)).toBeTruthy();
      expect(askedOnSheet()).toBeNull();
      expect(net.calls.some((call) => call.includes("/v1/logout"))).toBe(false);
    });

    it("takes the question away when a link opens another screen", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      expect(askedOnSheet()?.title).toBe("Sign out?");
      await act(async () => router.push("/friends"));
      expect(askedOnSheet()).toBeNull();
      expect(mockSecureStore.has("session")).toBe(true);
    });

    it("asks to sign in again when you cancel after the server already revoked the token", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      const rests = JSON.stringify({ exercises: { [LITE_WORKOUT]: 60 } });
      mockKvStore.set("restSettings", rests);
      net.server.revokeThenFail = true;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await answer("Sign out on this phone only?", "Cancel");
      expect(await screen.findByText(/sign-in expired/)).toBeTruthy();
      // The same person signs in again, so their rests stay.
      expect(mockKvStore.get("restSettings")).toBe(rests);
      expect(mockSecureStore.has("session")).toBe(false);
      expect(screen.getByLabelText("Server URL").props.value).toBe(SERVER_URL);
      expect(screen.getByLabelText("Username").props.value).toBe("alex");
    });

    it.each([
      ["keeps", "the same account", USER_ID, { [LITE_WORKOUT]: 60 }],
      ["forgets", "another account", OTHER_USER_ID, {}],
    ])(
      "%s the rests of exercises when %s signs in after an expired sign-in",
      async (_, __, userId, exercises) => {
        mockSecureStore.delete("session");
        mockKvStore.set(
          "localDataOwner",
          JSON.stringify({ userId: USER_ID, serverUrl: SERVER_URL }),
        );
        mockKvStore.set(
          "restSettings",
          JSON.stringify({ sound: true, exercises: { [LITE_WORKOUT]: 60 } }),
        );
        net.server.userId = userId;
        await open("/settings/account");
        // An older app saved the server and no username.
        await screen.findByRole("header", { name: "Sign in" });
        expect(screen.getByLabelText("Server URL").props.value).toBe(
          SERVER_URL,
        );
        for (const [label, text] of [
          ["Username", "alex"],
          ["Password", "correct-horse-battery"],
        ] as const)
          await fireEvent.changeText(screen.getByLabelText(label), text);
        await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));

        await waitFor(() => expect(mockSecureStore.has("session")).toBe(true));
        const kept = JSON.parse(mockKvStore.get("restSettings") ?? "");
        expect(kept.exercises).toEqual(exercises);
        expect(kept.sound).toBe(true);
      },
    );

    it("still asks about an offline sign-out over a Remove opened meanwhile", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      const [remove] = await screen.findAllByRole("button", {
        name: /^Remove /,
      });
      net.server.offline = true;
      const release = holdServer();
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await fireEvent.press(remove as never);
      expect(askedOnSheet()?.title).toMatch(/^Remove /);
      await release();
      await answer("Sign out on this phone only?", "Cancel");
      expect(mockSecureStore.has("session")).toBe(true);
      expect(net.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    });

    it("stays signed in when you cancel an offline sign-out", async () => {
      await open("/settings/account");
      expect(await screen.findByText("Synced")).toBeTruthy();
      net.server.offline = true;
      await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
      await answer("Sign out?", "Sign out");
      await answer("Sign out on this phone only?", "Cancel");
      expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
      expect(mockSecureStore.has("session")).toBe(true);
    });
  });

  describe("notifications", () => {
    const toggle = (name: string) => screen.getByRole("switch", { name });

    it("drops the last account's alerts when launch finds no session", async () => {
      mockSecureStore.delete("session");
      await open("/settings/friends");
      expect(await screen.findByText("Create your account")).toBeTruthy();
      await waitFor(() =>
        expect(mockPush.unregisterSaved).toHaveBeenCalledTimes(1),
      );
      expect(mockPush.setFriends).toHaveBeenLastCalledWith("{}");
      expect(mockPush.register).not.toHaveBeenCalled();
    });

    it("registers this phone and signs it out of push", async () => {
      await open("/settings/friends");
      await screen.findByRole("switch", { name: "A friend hits a PR" });
      expect(mockPush.register).toHaveBeenCalledWith(
        "lite-demo",
        "1:1:android:a",
        "key",
        "1",
        DEVICE_ID,
      );
      expect(net.pushTokens).toEqual(["push-token"]);
      expect(mockPush.setFriends).toHaveBeenCalledWith("{}");
      expect(mockPush.unregister).not.toHaveBeenCalled();
      expect(mockPush.unregisterSaved).not.toHaveBeenCalled();

      await act(async () => router.push("/settings/account"));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Sign out" }),
      );
      await answer("Sign out?", "Sign out");
      await screen.findByRole("header", { name: "Sign in" });
      expect(mockPush.unregister.mock.calls).toEqual([[DEVICE_ID]]);
    });

    it("leaves out the kinds an older server doesn't know", async () => {
      delete net.server.push.categories.answer;
      delete net.server.push.categories.joined;
      await open("/settings/friends");
      expect(
        await screen.findByRole("switch", { name: "A friend comments on you" }),
      ).toBeTruthy();
      expect(screen.queryByText("Answers")).toBeNull();
      expect(screen.queryByText("Accepted invites")).toBeNull();
    });

    it("shows the same things while loading, with nothing to choose and no state", async () => {
      const chips = [
        "A friend starts training",
        "A friend finishes a workout",
        "A friend hits a PR",
        "A friend reacts to you",
        "A friend comments on you",
        "A friend answers you",
        "A friend accepts your invite",
      ];
      const levels = ["Everything", "Only about you", "Nothing", "Your mix"];
      net.server.push.categories.friendPr = false;
      const release = holdServer();
      await open("/settings/friends");
      expect(await screen.findByText("What buzzes your phones")).toBeTruthy();
      for (const name of [...levels, ...chips]) {
        const it = screen.getByLabelText(name);
        // Android reads a switch or a radio without a state as off, so it isn't one yet.
        expect(it.props.accessibilityRole).toBeUndefined();
        expect(it.props.accessibilityState).toMatchObject({ busy: true });
        expect(it.props.accessibilityState.checked).toBeUndefined();
        expect(it).toBeDisabled();
        await fireEvent.press(it);
      }

      await release();
      await waitFor(() =>
        expect(toggle("A friend starts training")).toBeChecked(),
      );
      expect(toggle("A friend hits a PR")).not.toBeChecked();
      expect(screen.getByRole("radio", { name: "Your mix" })).toBeChecked();
      expect(net.calls).not.toContain("PATCH /v1/push/categories");
    });

    it("sets every kind with a level, in one request, and brings your mix back after a restart", async () => {
      const level = (name: string) => screen.getByRole("radio", { name });
      const saves = () =>
        net.calls.filter((c) => c === "PATCH /v1/push/categories").length;
      const on = () =>
        Object.entries(net.server.push.categories)
          // The app leaves a kind it doesn't know alone.
          .filter(([k, v]) => v && k !== "fromTheFuture")
          .map(([k]) => k)
          .sort();
      await open("/settings/friends");
      await waitFor(() => expect(level("Everything")).toBeChecked());
      // There's no mix to go back to yet.
      expect(level("Your mix")).toBeDisabled();

      await fireEvent.press(toggle("A friend starts training"));
      expect(level("Your mix")).toBeChecked();
      await waitFor(() => expect(saves()).toBe(1));
      const mine = on();
      expect(mine).not.toContain("friendStarted");

      await fireEvent.press(level("Only about you"));
      expect(level("Only about you")).toBeChecked();
      await waitFor(() =>
        expect(on()).toEqual(["answer", "comment", "joined", "reaction"]),
      );
      await fireEvent.press(level("Nothing"));
      await waitFor(() => expect(on()).toEqual([]));
      expect(saves()).toBe(3);
      expect(net.server.push.categories).toHaveProperty("fromTheFuture", true);

      await act(() => jest.advanceTimersByTimeAsync(100));
      await cleanup();
      await open("/settings/friends");
      await waitFor(() => expect(level("Nothing")).toBeChecked());
      await fireEvent.press(level("Your mix"));
      await waitFor(() => expect(on()).toEqual(mine));
      expect(level("Your mix")).toBeChecked();
    });

    describe("your mix", () => {
      const level = (name: string) => screen.getByRole("radio", { name });
      const server = () => net.server.push.categories;
      const off = () =>
        Object.keys(server())
          .filter((k) => !server()[k])
          .sort();
      const opened = async () => {
        await open("/settings/friends");
        await waitFor(() => expect(level("Everything")).toBeEnabled());
      };
      const picked = async (name: string) => {
        await fireEvent.press(level(name));
        await waitFor(() => expect(level(name)).toBeChecked());
        await act(() => jest.advanceTimersByTimeAsync(100));
      };
      const restart = async () => {
        await act(() => jest.advanceTimersByTimeAsync(100));
        await cleanup();
        await opened();
      };

      it("has what another phone turned off, and shows it", async () => {
        await opened();
        server().friendStarted = false;
        await fireEvent.press(toggle("A friend hits a PR"));
        await waitFor(() =>
          expect(toggle("A friend starts training")).not.toBeChecked(),
        );
        await picked("Nothing");
        await picked("Your mix");
        expect(off()).toEqual(["friendPr", "friendStarted"]);
      });

      it("is the newest one, also before the server has answered", async () => {
        server().comment = false;
        await opened();
        const release = holdServer();
        await fireEvent.press(toggle("A friend starts training"));
        await fireEvent.press(level("Everything"));
        await fireEvent.press(level("Your mix"));
        expect(toggle("A friend starts training")).not.toBeChecked();
        net.server.hold = null;
        await release();
        await waitFor(() =>
          expect(off()).toEqual(["comment", "friendStarted"]),
        );
        await picked("Nothing");
        await picked("Your mix");
        expect(off()).toEqual(["comment", "friendStarted"]);
      });

      it("isn't one the server refused", async () => {
        server().comment = false;
        await opened();
        net.server.push.failPatch = true;
        await fireEvent.press(toggle("A friend starts training"));
        await waitFor(() => expect(alertSpy).toHaveBeenCalled());
        net.server.push.failPatch = false;
        await waitFor(() =>
          expect(toggle("A friend starts training")).toBeChecked(),
        );
        await picked("Nothing");
        await picked("Your mix");
        expect(off()).toEqual(["comment"]);
      });

      it("stays when the server learns new kinds, which start on", async () => {
        delete server().answer;
        delete server().joined;
        server().comment = false;
        await opened();
        await picked("Nothing");
        Object.assign(server(), { answer: true, joined: true });
        await restart();
        await restart();
        // Nothing with the new kinds on isn't a level, and it isn't your mix either.
        expect(level("Your mix")).toBeChecked();
        await picked("Nothing");
        await picked("Your mix");
        // Nothing turned the new ones off, and your mix doesn't say.
        expect(off()).toEqual(["answer", "comment", "joined"]);
      });
    });

    it("reads the choices again when you come back, and keeps a tap from before the answer", async () => {
      const listen = jest.spyOn(AppState, "addEventListener").mockClear();
      const comeBack = () =>
        act(async () => {
          for (const [type, listener] of listen.mock.calls)
            if (type === "change") listener("active");
        });
      await open("/settings/friends");
      await screen.findByRole("switch", { name: "A friend hits a PR" });
      net.server.push.categories.friendPr = false;
      await comeBack();
      await waitFor(() =>
        expect(toggle("A friend hits a PR")).not.toBeChecked(),
      );

      const release = holdServer();
      await comeBack();
      await fireEvent.press(toggle("A friend starts training"));
      net.server.hold = null;
      await release();
      await act(() => jest.advanceTimersByTimeAsync(100));
      expect(net.server.push.categories.friendStarted).toBe(false);
      expect(toggle("A friend starts training")).not.toBeChecked();

      // Without a connection the page stays as it is.
      net.server.offline = true;
      await comeBack();
      await act(() => jest.advanceTimersByTimeAsync(100));
      expect(toggle("A friend starts training")).not.toBeChecked();
    });

    it("goes back to what the server has when it refuses a level", async () => {
      await open("/settings/friends");
      const you = await screen.findByRole("radio", { name: "Only about you" });
      await waitFor(() => expect(you).toBeEnabled());
      net.server.push.failPatch = true;
      await fireEvent.press(you);
      await waitFor(() =>
        expect(alertSpy.mock.calls.at(-1)?.[0]).toBe(
          "Couldn't change notifications",
        ),
      );
      await waitFor(() =>
        expect(screen.getByRole("radio", { name: "Everything" })).toBeChecked(),
      );
      expect(toggle("A friend starts training")).toBeChecked();
    });

    it("keeps the place of Turn on while loading", async () => {
      mockPush.allowed = false;
      const release = holdServer();
      await open("/settings/friends");
      const name = "Turn on notifications";
      expect(await screen.findByRole("button", { name })).toBeDisabled();
      await release();
      await waitFor(() =>
        expect(screen.getByRole("button", { name })).toBeEnabled(),
      );
    });

    it("flips a switch once from a tap on its text", async () => {
      await open("/settings/zen");
      const haptic = jest.spyOn(Haptic, "toggle");
      const name = "Open every workout in Zen";
      const was = (await screen.findByRole("switch", { name })).props
        .accessibilityState.checked;
      await fireEvent.press(screen.getByText(name));
      expect(toggle(name).props.accessibilityState.checked).toBe(!was);
      expect(haptic.mock.calls).toEqual([[!was]]);
    });

    it("switches a category, and back when the server refuses", async () => {
      await open("/settings/friends");
      await screen.findByRole("switch", { name: "A friend hits a PR" });
      await fireEvent.press(toggle("A friend hits a PR"));
      await waitFor(() =>
        expect(net.server.push.categories.friendPr).toBe(false),
      );
      expect(toggle("A friend hits a PR")).not.toBeChecked();

      net.server.push.failPatch = true;
      await fireEvent.press(toggle("A friend starts training"));
      await waitFor(() =>
        expect(alertSpy.mock.calls.at(-1)?.[0]).toBe(
          "Couldn't change notifications",
        ),
      );
      expect(toggle("A friend starts training")).toBeChecked();
    });

    it("switches comment alerts, and hides them on a server without them", async () => {
      await open("/settings/friends");
      await screen.findByRole("switch", { name: "A friend comments on you" });
      await fireEvent.press(toggle("A friend comments on you"));
      await waitFor(() =>
        expect(net.server.push.categories.comment).toBe(false),
      );
      expect(toggle("A friend comments on you")).not.toBeChecked();
      await cleanup();

      delete net.server.push.categories.comment;
      await open("/settings/friends");
      await screen.findByRole("switch", { name: "A friend reacts to you" });
      expect(screen.queryByText("Comments")).toBeNull();
    });

    it("says a switch or a revoke failed, also after you leave its page", async () => {
      await open("/settings");
      const friends = "Friends. They see new workouts, 7 alerts";
      await fireEvent.press(
        await screen.findByRole("button", { name: friends }),
      );
      const pr = await screen.findByRole("switch", {
        name: "A friend hits a PR",
      });
      let release = holdServer();
      net.server.push.failPatch = true;
      await fireEvent.press(pr);
      await act(async () => router.back());
      net.server.hold = null;
      await release();
      await waitFor(() =>
        expect(alertSpy.mock.calls.at(-1)?.[0]).toBe(
          "Couldn't change notifications",
        ),
      );
      expect(await screen.findByRole("button", { name: friends })).toBeTruthy();

      await act(async () => router.push("/settings/account"));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Remove iPad Air" }),
      );
      release = holdServer();
      await answer("Remove iPad Air?", "Remove");
      await act(async () => router.back());
      net.server.offline = true;
      await release();
      await waitFor(() =>
        expect(alertSpy.mock.calls.at(-1)?.[0]).toBe(
          "Couldn't remove iPad Air",
        ),
      );
    });

    it("says nothing about a switch that fails because you signed out", async () => {
      await open("/settings/friends");
      const pr = await screen.findByRole("switch", {
        name: "A friend hits a PR",
      });
      const release = holdServer();
      net.server.push.signedOut = true;
      await fireEvent.press(pr);
      await waitFor(() =>
        expect(net.calls).toContain("PATCH /v1/push/categories"),
      );
      net.server.hold = null;
      await act(async () => router.push("/settings/account"));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Sign out" }),
      );
      await answer("Sign out?", "Sign out");
      await waitFor(() => expect(mockSecureStore.has("session")).toBe(false));
      await release();
      await act(async () => jest.advanceTimersByTime(1000));
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it("keeps Save over the keyboard while you type a name", async () => {
      const { scrollTo } = (
        ScrollView as unknown as { prototype: { scrollTo: jest.Mock } }
      ).prototype;
      await open("/settings/account");
      await fireEvent.press(
        await screen.findByRole("button", { name: "Change name, alex" }),
      );
      const field = screen.getByLabelText("Name your friends see");
      const layout = (at: typeof field, y: number, height: number) =>
        fireEvent(at, "layout", {
          nativeEvent: { layout: { x: 0, y, width: 320, height } },
        });
      const page = () => screen.getByTestId("settings-page");
      const card = () => screen.getByTestId("name-card");
      await layout(page(), 0, 600);
      await layout(card(), 200, 120);
      scrollTo.mockClear();
      await fireEvent(field, "focus");
      expect(scrollTo).not.toHaveBeenCalled();
      // The keyboard opens, then Save makes the card taller.
      await layout(page(), 0, 300);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 32 });
      await layout(card(), 200, 180);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 92 });
      // Too tall for the room, it shows from its top.
      await layout(card(), 200, 400);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 200 });

      scrollTo.mockClear();
      await fireEvent(field, "blur");
      await layout(page(), 0, 250);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("says a profile change failed after you leave its page", async () => {
      await open("/settings");
      let fail = () => {};
      jest.spyOn(profile, "saveProfile").mockImplementation(
        () =>
          new Promise((resolve) => {
            fail = () => resolve({ ok: false, message: "Couldn't save." });
          }),
      );
      await act(async () => router.push("/settings/friends"));
      await fireEvent.press(
        await screen.findByRole("tab", { name: "Only me" }),
      );
      await act(async () => router.back());
      await act(async () => fail());
      expect(alertSpy.mock.calls.at(-1)?.[0]).toBe(
        "Couldn't save that setting",
      );

      await act(async () => router.push("/settings/account"));
      await fireEvent.press(
        await screen.findByRole("button", { name: "Change name, alex" }),
      );
      await fireEvent.changeText(
        screen.getByLabelText("Name your friends see"),
        "Sam",
      );
      await fireEvent.press(screen.getByRole("button", { name: "Save name" }));
      await act(async () => router.back());
      await act(async () => fail());
      expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Couldn't save your name");
    });

    it("keeps the newest answer when an older one comes last", async () => {
      const release = holdServer();
      await open("/settings");
      const loads = () => net.calls.filter((c) => c === "GET /v1/push").length;
      await waitFor(() => expect(loads()).toBeGreaterThan(0));
      const before = loads();
      net.server.hold = null;
      await act(async () => router.push("/settings/zen"));
      await act(async () => router.back());
      const row = "Friends. They see new workouts, 7 alerts";
      expect(await screen.findByRole("button", { name: row })).toBeTruthy();
      expect(loads()).toBeGreaterThan(before);
      // What the held answer says when it comes at last.
      net.server.push.categories.friendPr = false;
      await release();
      await act(async () => jest.advanceTimersByTime(1000));
      expect(screen.getByRole("button", { name: row })).toBeTruthy();
    });

    it("says on Settings what the Friends page has set, also after a change there", async () => {
      await open("/settings");
      const row = (about: string) =>
        screen.findByRole("button", { name: `Friends. ${about}` });
      await fireEvent.press(await row("They see new workouts, 7 alerts"));
      await fireEvent.press(
        await screen.findByRole("switch", { name: "A friend hits a PR" }),
      );
      await fireEvent.press(screen.getByRole("tab", { name: "Only me" }));
      // Back at once, before the server has the switch.
      await act(async () => router.back());
      await row("Only you see new workouts, 6 alerts");

      mockPush.allowed = false;
      await cleanup();
      await open("/settings");
      await row("Only you see new workouts, notifications are off");
    });

    it("asks for the permission from settings, and gets no token before", async () => {
      mockPush.allowed = false;
      await open("/settings/friends");
      const button = await screen.findByRole("button", {
        name: "Turn on notifications",
      });
      expect(mockPush.register).not.toHaveBeenCalled();
      // Android won't ask again here, so lite opens its settings. The user allows it there.
      mockPush.openSettings.mockImplementation(() => {
        mockPush.allowed = true;
      });
      await fireEvent.press(button);
      await waitFor(() => expect(net.pushTokens).toEqual(["push-token"]));
      expect(
        screen.queryByRole("button", { name: "Turn on notifications" }),
      ).toBeNull();
    });

    it.each([
      ["has push off", { enabled: false }],
      ["is from before push", { status: 404 }],
    ])("says so when the server %s", async (_, push) => {
      Object.assign(net.server.push, push);
      await open("/settings/friends");
      expect(
        await screen.findByText(/This server doesn't send alerts/),
      ).toBeTruthy();
      expect(mockPush.register).not.toHaveBeenCalled();
    });

    it("keeps the workout on screen quiet", async () => {
      await open(`/history/${LITE_WORKOUT}`);
      expect(await screen.findByLabelText("Workout options")).toBeTruthy();
      expect(mockPush.setVisibleWorkout).toHaveBeenLastCalledWith(LITE_WORKOUT);
      await cleanup();
      expect(mockPush.setVisibleWorkout).toHaveBeenLastCalledWith("");
    });

    it("goes on tracking the workout opened on top of another", async () => {
      const other = LITE_WORKOUT.replace(/b1$/, "b2");
      net.server.workouts.push({ ...liteWorkout(), id: other });
      const screenRouter = await open(`/history/${LITE_WORKOUT}`);
      expect(await screen.findByLabelText("Workout options")).toBeTruthy();
      await act(async () => router.push(`/history/${other}`));
      await waitFor(() => expect(screenRouter.getPathname()).toContain(other));
      expect(mockPush.setVisibleWorkout).toHaveBeenLastCalledWith(other);
      await act(async () => router.back());
      expect(mockPush.setVisibleWorkout).toHaveBeenLastCalledWith(LITE_WORKOUT);
    });

    it("opens the running workout from an alert about it", async () => {
      net.server.workouts.push({
        ...liteWorkout(),
        id: LITE_WORKOUT.replace(/b1$/, "b3"),
        finishedAt: null,
      });
      const id = LITE_WORKOUT.replace(/b1$/, "b3");
      const result = await open(`/history/${id}`);
      await waitFor(() => expect(result.getPathname()).toBe("/workout"));
      await waitFor(() =>
        expect(mockPush.setVisibleWorkout).toHaveBeenLastCalledWith(id),
      );
    });
  });

  describe("Hevy import", () => {
    it("opens from Settings and says what it brings in", async () => {
      const router = await open("/settings");
      await fireEvent.press(
        await screen.findByRole("button", {
          name: "Import from Hevy",
        }),
      );
      await waitFor(() =>
        expect(router.getPathname()).toBe("/settings/import-hevy"),
      );
      expect(
        await screen.findByRole("header", { name: "Import your Hevy history" }),
      ).toBeTruthy();
    });

    it("asks for the first sync before importing", async () => {
      net.server.failPulls = true;
      await open("/settings/import-hevy");
      expect(await screen.findByText("Finish your first sync")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Choose CSV file" }),
      ).toBeNull();

      net.server.failPulls = false;
      await fireEvent.press(screen.getByRole("button", { name: "Sync now" }));
      expect(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      ).toBeTruthy();
      expect(
        screen.getByText(
          "In Hevy, open Profile, then Settings, then Export & import data.",
        ),
      ).toBeTruthy();
    });

    it.each([
      ["Help", -1, false],
      ["Added", 1, true],
    ])(
      "asks once whether weight on assisted exercises was help: %s",
      async (answer, sign, closed) => {
        await open("/settings/import-hevy");
        await waitFor(() =>
          expect(
            sql("SELECT id FROM workouts WHERE id = ?", LITE_WORKOUT),
          ).toHaveLength(1),
        );
        mockPicked = {
          canceled: false,
          name: "workouts.csv",
          text: [
            HEVY_CSV,
            row("Pull", "2024-02-11 07:00", "Pull Up (Assisted)", 0, 20, 8),
            row("Pull", "2024-07-02 07:00", "Chin Up (Assisted)", 0, 10, 5),
          ].join("\n"),
        };
        await fireEvent.press(
          await screen.findByRole("button", { name: "Choose CSV file" }),
        );
        expect(
          await screen.findByLabelText("Pull Up (Assisted), 20 kg × 8"),
        ).toBeTruthy();
        // It's only in a workout this import skips.
        expect(screen.queryByLabelText(/^Chin Up/)).toBeNull();

        const go = () =>
          screen.getByRole("button", { name: "Import 3 workouts" });
        expect(go().props.accessibilityState.disabled).toBe(true);
        expect(screen.queryByRole("radio", { name: "Just you" })).toBeNull();
        await fireEvent.press(screen.getByRole("radio", { name: answer }));
        expect(go().props.accessibilityState.disabled).toBe(false);

        // The switch adds an exercise you haven't answered for.
        await fireEvent.press(screen.getByRole("switch"));
        expect(
          screen.getByLabelText("Chin Up (Assisted), 10 kg × 5"),
        ).toBeTruthy();
        const all = screen.getByRole("button", {
          name: "Import 5 workouts",
        });
        expect(all.props.accessibilityState.disabled).toBe(true);
        await fireEvent.press(screen.getByRole("radio", { name: answer }));
        await fireEvent.press(
          screen.getByRole("button", { name: "Import 5 workouts" }),
        );
        expect(await screen.findByText("Imported 5 workouts")).toBeTruthy();
        expect(
          sql(
            "SELECT weight_g FROM sets WHERE ABS(weight_g) IN (10000, 20000) ORDER BY ABS(weight_g)",
          ),
        ).toEqual([{ weight_g: sign * 10000 }, { weight_g: sign * 20000 }]);
        expect(
          await isOldHelpClosed(
            USER_ID,
            customExerciseIdFor(USER_ID, "Pull Up (Assisted)"),
          ),
        ).toBe(closed);
      },
    );

    it("moves on by itself when the first sync lands", async () => {
      net.server.failPulls = true;
      await open("/settings/import-hevy");
      expect(await screen.findByText("Finish your first sync")).toBeTruthy();
      net.server.failPulls = false;
      // The engine's own retry after the failed pull, no tap.
      await act(() => jest.advanceTimersByTimeAsync(120_000));
      expect(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      ).toBeTruthy();
    });

    it("says what is saved when the import stops, without the raw error", async () => {
      await open("/settings/import-hevy");
      mockPicked = { canceled: false, name: "workouts.csv", text: HEVY_CSV };
      await fireEvent.press(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      );
      const go = await screen.findByRole("button", {
        name: /^Import \d+ workouts/,
      });
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      mockSqliteDb?.exec(
        "CREATE TRIGGER full BEFORE INSERT ON workouts BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      await fireEvent.press(go);
      expect(
        await screen.findByText(
          "Any workouts imported so far are saved. Try again to finish.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/disk full/)).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        "The Hevy import stopped",
        expect.objectContaining({
          message: expect.stringContaining("disk full"),
        }),
      );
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
      expect(screen.getByText("strong.csv")).toBeTruthy();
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

      expect(await screen.findByText("workouts.csv")).toBeTruthy();
      expect(screen.getByLabelText("Workouts in file: 3")).toBeTruthy();
      expect(screen.getByLabelText("Ready to import: 2")).toBeTruthy();
      expect(screen.getByLabelText("After you started lite: 1")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Import 2 workouts" }),
      ).toBeTruthy();

      const toggle = screen.getByRole("switch", {
        name: "Also import 1 workout from after you started using lite",
      });
      expect(toggle.props.accessibilityState.checked).toBe(false);
      const haptic = jest.spyOn(Haptic, "toggle");
      await fireEvent.press(screen.getByText(/^Also import 1 workout/));
      expect(screen.getByRole("switch")).toBeChecked();
      expect(haptic.mock.calls).toEqual([[true]]);
      const go = screen.getByRole("button", { name: "Import 3 workouts" });
      await fireEvent.press(go);
      // A second tap while it runs does nothing.
      await fireEvent.press(go);

      expect(await screen.findByText("Imported 3 workouts")).toBeTruthy();
      expect(screen.getByLabelText("Workouts: 3")).toBeTruthy();
      expect(screen.getByLabelText("Sets: 5")).toBeTruthy();
      expect(screen.getByLabelText("Custom exercises created: 1")).toBeTruthy();
      expect(sql("SELECT id FROM workouts WHERE source = 'hevy'")).toHaveLength(
        3,
      );
      await waitFor(() => expect(net.pushedEntities).toContain("workout"));

      await fireEvent.press(screen.getByRole("button", { name: "Go to Home" }));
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
      expect(screen.getByText("Writing workouts…")).toBeTruthy();
      expect(screen.getByText(/^\d of 2 workouts, \d+ sets?$/)).toBeTruthy();
      // Back is hidden while it runs.
      expect(screen.queryByText("Choose another file")).toBeNull();
      mockImportGate = null;
      await release();
      expect(await screen.findByText("Imported 2 workouts")).toBeTruthy();
      expect(screen.getByLabelText("After you started lite: 1")).toBeTruthy();

      await fireEvent.press(
        screen.getByRole("button", { name: "Back to Settings" }),
      );
      // Opened straight on the import, so back lands on home; reopen the import.
      await act(async () => {
        const { router } = require("expo-router");
        router.push("/settings/import-hevy");
      });
      await fireEvent.press(
        await screen.findByRole("button", { name: "Choose CSV file" }),
      );
      expect(await screen.findByLabelText("Already imported: 2")).toBeTruthy();
      // Nothing new, but the PR pass can still run, for an import that died before it.
      await fireEvent.press(
        screen.getByRole("button", { name: "Recheck PRs" }),
      );
      expect(await screen.findByText("Nothing new to import")).toBeTruthy();
      expect(sql("SELECT id FROM workouts WHERE source = 'hevy'")).toHaveLength(
        2,
      );
    });
  });
});
