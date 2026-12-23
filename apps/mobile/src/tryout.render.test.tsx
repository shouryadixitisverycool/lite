import { DatabaseSync } from "node:sqlite";
import { expect, it, jest } from "@jest/globals";
import {
  cleanup,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";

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

jest.mock("@/data/preview-bootstrap", () =>
  jest.requireActual("@/data/preview-bootstrap"),
);

type Shown = ReturnType<typeof screen.toJSON> | string;

/** Every text and label on screen. */
const words = (node: Shown): string =>
  node === null || typeof node === "string"
    ? (node ?? "")
    : [
        node.props.accessibilityLabel,
        ...(node.children ?? []).map((n) => words(n as Shown)),
      ].join("\n");

it("opens signed in with made-up data, on the first launch and the next, without a request", async () => {
  mockSqliteDb = new DatabaseSync(":memory:");
  const request = jest.fn();
  const real = {
    WebSocket: globalThis.WebSocket,
    XMLHttpRequest: globalThis.XMLHttpRequest,
  };
  Object.assign(globalThis, { WebSocket: request, XMLHttpRequest: request });
  try {
    // Each open is a new launch on the same database.
    for (const [url, text] of [
      ["/", "Weekly streak: 8 weeks"],
      ["/", "Upper, 3 days ago"],
      ["/routines", "Winter block"],
      ["/friends", "Mira is training now"],
      ["/history", "Upper"],
      ["/leaderboards", "Jun"],
      ["/settings", "demo.invalid"],
    ] as const) {
      await renderRouter("./src/app", { initialUrl: url });
      await waitFor(() => expect(words(screen.toJSON())).toContain(text), {
        timeout: 10_000,
      });
      expect(screen.queryByRole("button", { name: "Get started" })).toBeNull();
      await cleanup();
    }
    expect(
      mockSqliteDb.prepare("SELECT count(*) n FROM routines").get(),
    ).toMatchObject({ n: 3 });
    expect(request).not.toHaveBeenCalled();
  } finally {
    Object.assign(globalThis, real);
  }
});
