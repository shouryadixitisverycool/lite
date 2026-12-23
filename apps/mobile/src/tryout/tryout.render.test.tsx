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
import { router as appRouter } from "expo-router";
import {
  act,
  cleanup,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { AccessibilityInfo } from "react-native";
import { PREVIEW_USER_ID } from "@/data/preview-bootstrap.web";
import { alertStore } from "@/ui/alert";

jest.unmock("@/data/preview-bootstrap");
jest.unmock("@/settings/preview");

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

const count = (table: string, own: boolean) =>
  mockSqliteDb
    ?.prepare(
      `SELECT count(*) AS n FROM ${table} WHERE owner_id ${own ? "=" : "<>"} ?`,
    )
    .get(PREVIEW_USER_ID)?.n as number;

describe("try-out build", () => {
  const consoleErrors: string[] = [];
  const original = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };

  beforeEach(() => {
    mockSqliteDb = new DatabaseSync(":memory:");
    require("./offline");
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    alertStore.reset();
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      consoleErrors.push(format(...args));
    });
  });

  afterEach(async () => {
    await cleanup();
    jest.restoreAllMocks();
    Object.assign(globalThis, original);
    mockSqliteDb?.close();
    mockSqliteDb = null;
    jest.useRealTimers();
  });

  it("opens filled and signed in, and keeps what you did", async () => {
    await renderRouter("./src/app");
    await screen.findByRole("button", { name: "Start an empty workout" });
    const mine = count("workouts", true);
    const routines = count("routines", true);
    expect(mine).toBeGreaterThan(100);
    expect(routines).toBeGreaterThan(1);
    expect(count("workouts", false)).toBeGreaterThan(3);

    await act(async () => appRouter.push("/friends"));
    await screen.findByRole("button", { name: "Follow Mira live" });
    await act(async () => appRouter.push("/settings"));
    await screen.findByRole("button", { name: "Sign out" });
    // Devices come from the made-up account, not a server.
    await screen.findByText("Pixel 8");

    await expect(fetch("https://lite.example.test")).rejects.toThrow(
      "Network request failed",
    );

    // Rename a workout and close the app.
    mockSqliteDb
      ?.prepare("UPDATE workouts SET title = ? WHERE owner_id = ?")
      .run("Mine", PREVIEW_USER_ID);
    await cleanup();
    jest.useRealTimers();

    await renderRouter("./src/app");
    await fireEvent.press(
      await screen.findByRole("button", { name: "Start an empty workout" }),
    );
    await screen.findByRole("button", { name: "Add exercise" });
    expect(count("workouts", true)).toBe(mine + 1);
    expect(count("routines", true)).toBe(routines);
    expect(
      mockSqliteDb
        ?.prepare("SELECT count(*) AS n FROM workouts WHERE title = 'Mine'")
        .get()?.n,
    ).toBe(mine);
    expect(consoleErrors).toEqual([]);
  });
});
