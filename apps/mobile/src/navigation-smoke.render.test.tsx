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
  createLocalWriter,
  createNodeSqliteDriver,
  type LiveSocket,
  PROTOCOL_VERSION,
  type PullResponse,
  type PushRequest,
  type PushResponse,
  SqliteSyncStore,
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
import { AccessibilityInfo, Alert, Linking, TextInput } from "react-native";
import { redirectSystemPath } from "@/app/+native-intent";
import { confirmAction } from "@/settings/confirm";
import { PALETTES } from "@/ui/palettes";

const mockSecureStore = new Map<string, string>();
const mockKvStore = new Map<string, string>();
const mockRestNotification = {
  show: jest.fn(),
  hide: jest.fn(),
  pendingChange: jest.fn(() => ""),
  acknowledge: jest.fn(),
  setAlerts: jest.fn(),
  exactAlarmsOff: jest.fn(() => false),
  setQuiet: jest.fn(),
  quietSupported: jest.fn(() => false),
};

const mockPaint = jest.fn();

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

jest.mock("@/settings/confirm", () => {
  const actual =
    jest.requireActual<typeof import("@/settings/confirm")>(
      "@/settings/confirm",
    );
  return { ...actual, confirmAction: jest.fn(actual.confirmAction) };
});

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
        : moduleName === "NavigationBar"
          ? { paint: mockPaint }
          : actual.requireOptionalNativeModule(moduleName),
    ),
  };
});

const USER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const DEVICE_ID: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const SERVER_URL = "https://lite.example.test";

interface FakeSocketInstance extends LiveSocket {
  url: string;
  headers: Record<string, string>;
  closed: boolean;
}

function installFakeNetwork() {
  let rev = 0;
  let displayName = "alex";
  const sockets: FakeSocketInstance[] = [];
  const unhandledRequests: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;

  const jsonResponse = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });

  const fetchMock = jest.fn(
    async (input: string, init?: { method?: string; body?: string }) => {
      const url = new URL(input);
      if (url.origin !== SERVER_URL) {
        const message = `Unexpected fetch origin in render test: ${input}`;
        unhandledRequests.push(message);
        throw new Error(message);
      }
      if (url.pathname === "/v1/meta") {
        return jsonResponse(200, {
          version: "test",
          commit: "test",
          protocolVersion: PROTOCOL_VERSION,
          minProtocolVersion: PROTOCOL_VERSION,
        });
      }
      if (url.pathname === "/v1/register" && init?.method === "POST") {
        const body = JSON.parse(init.body ?? "{}") as { username?: string };
        displayName = body.username ?? "alex";
        return jsonResponse(201, {
          user: {
            id: USER_ID,
            username: displayName,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          deviceId: DEVICE_ID,
          token: "test-token",
        });
      }
      if (url.pathname === "/v1/sync/push" && init?.method === "POST") {
        const req = JSON.parse(init.body ?? "{}") as PushRequest;
        rev += 1;
        const res: PushResponse = {
          rev,
          results: req.ops.map((op) => ({ opId: op.opId, status: "applied" })),
        };
        return jsonResponse(200, res);
      }
      if (url.pathname === "/v1/sync/pull") {
        const res: PullResponse = {
          serverTime: new Date().toISOString(),
          owners: [
            {
              userId: USER_ID,
              self: true,
              displayName,
              friendsSince: null,
            },
          ],
          profile: null,
          workouts: [],
          customExercises: [],
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          people: [],
          deleted: [],
          cursor: String(rev),
          hasMore: false,
          reset: false,
        };
        return jsonResponse(200, res);
      }
      const message = `Unhandled fetch in render test: ${init?.method ?? "GET"} ${input}`;
      unhandledRequests.push(message);
      throw new Error(message);
    },
  );

  class FakeWebSocket implements FakeSocketInstance {
    url: string;
    headers: Record<string, string>;
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason?: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;

    constructor(
      url: string,
      _protocols?: null,
      options?: { headers?: Record<string, string> },
    ) {
      this.url = url;
      this.headers = options?.headers ?? {};
      sockets.push(this);
    }

    close(code = 1000, reason = "") {
      if (this.closed) return;
      this.closed = true;
      this.onclose?.({ code, reason });
    }
  }

  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  globalThis.WebSocket =
    FakeWebSocket as unknown as typeof globalThis.WebSocket;

  return {
    fetchMock,
    sockets,
    unhandledRequests,
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
    },
  };
}

describe("navigation render smoke test", () => {
  let consoleErrors: string[] = [];
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error> | null = null;
  let alertSpy: jest.SpiedFunction<typeof Alert.alert> | null = null;
  let getInitialURL: jest.SpiedFunction<typeof Linking.getInitialURL>;
  let network: ReturnType<typeof installFakeNetwork> | null = null;

  beforeEach(() => {
    mockSecureStore.clear();
    mockKvStore.clear();
    mockRestNotification.show.mockClear();
    mockRestNotification.hide.mockClear();
    mockSqliteDb = new DatabaseSync(":memory:");
    network = installFakeNetwork();

    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    getInitialURL = jest
      .spyOn(Linking, "getInitialURL")
      .mockResolvedValue(null);

    consoleErrors = [];
    consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        consoleErrors.push(format(...args));
      });
  });

  afterEach(async () => {
    let errors: string[] = [];
    let unhandledFetches: string[] = [];
    try {
      // Unmount while the in-memory SQLite DB and fake network are still live
      // so SyncLoop.stop() and unmount effects finish cleanly, then flush a
      // microtask turn for any in-flight async reads before closing the DB.
      await cleanup();
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      errors = [...consoleErrors];
      unhandledFetches = [...(network?.unhandledRequests ?? [])];
      consoleErrorSpy?.mockRestore();
      consoleErrorSpy = null;
      alertSpy = null;
      jest.restoreAllMocks();
      network?.restore();
      network = null;
      mockSqliteDb?.close();
      mockSqliteDb = null;
      // renderRouter enables fake timers internally; restore real timers per test.
      jest.useRealTimers();
    }
    if (errors.length > 0) {
      throw new Error(
        `Unexpected console.error during render test:\n${errors.join("\n")}`,
      );
    }
    if (unhandledFetches.length > 0) {
      throw new Error(
        `Unhandled fetch requests during render test:\n${unhandledFetches.join("\n")}`,
      );
    }
  });

  it("asks about unsynced changes with a dialog that works in a browser", async () => {
    const other: Uuid = "0193c8a1-0000-7000-8000-0000000000b9";
    mockKvStore.set(
      "localDataOwner",
      JSON.stringify({ userId: other, serverUrl: SERVER_URL, username: "sam" }),
    );
    if (!mockSqliteDb) throw new Error("no database");
    const store = await SqliteSyncStore.open(
      createNodeSqliteDriver(mockSqliteDb),
    );
    const writer = createLocalWriter({
      ownerId: other,
      generateId: () => "0193c8a1-0000-7000-8000-0000000000c9",
    });
    await store.transaction((tx) =>
      writer.createWorkout(tx, "0193c8a1-0000-7000-8000-0000000000d9", {
        title: "Push",
        startedAt: "2026-06-14T12:00:00.000Z",
      }),
    );
    // As in a browser: Alert.alert does nothing there, and this one answers.
    const confirm = jest.mocked(confirmAction).mockResolvedValueOnce(true);
    await renderRouter("./src/app");
    // Someone signed in here before, so it opens on the sign-in form.
    const start = await screen.findByRole("button", { name: "Get started" });
    await fireEvent.press(start);
    await fireEvent.press(
      await screen.findByRole("button", { name: "Create an account" }),
    );
    for (const [label, text] of [
      ["Invite link or code", "INVITE-1"],
      ["Server URL", SERVER_URL],
      ["Username", "alex"],
      ["Password", "correct-horse-battery"],
    ] as const)
      await fireEvent.changeText(await screen.findByLabelText(label), text);
    await fireEvent.press(
      screen.getByRole("button", { name: "Create account" }),
    );
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith({
        title: "Sign in to a different account?",
        message: "1 change hasn't synced and will be lost.",
        confirm: "Sign in",
        destructive: true,
      }),
    );
    expect(await screen.findByText("About you")).toBeTruthy();
  });

  it("walks first launch -> onboarding -> home -> workout -> friends -> friend workout without render or console errors", async () => {
    const router = await renderRouter("./src/app");
    // Pin the fake clock installed by renderRouter so relative labels stay deterministic.
    jest.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));

    // 1. First launch shows the onboarding splash.
    const getStarted = await screen.findByRole("button", {
      name: "Get started",
    });
    expect(screen.getByText("Log every set.")).toBeTruthy();
    // The path is already a tab's, but there's no tab bar behind Android's buttons yet.
    expect(mockPaint).toHaveBeenLastCalledWith(
      PALETTES.lite.light.background,
      true,
    );
    await fireEvent.press(getStarted);

    // 2. Onboarding account creation form.
    expect(await screen.findByText("Create your account")).toBeTruthy();
    // Only a code on its own needs the server.
    expect(screen.queryByLabelText("Server URL")).toBeNull();
    await fireEvent.changeText(
      screen.getByLabelText("Invite link or code"),
      "INVITE-1",
    );
    // The keyboard's next key goes down the fields. Jest's TextInput has one mock `focus` for all of them.
    const focus = (TextInput as unknown as { prototype: { focus: jest.Mock } })
      .prototype.focus;
    for (const [from, to] of [
      ["Invite link or code", "Server URL"],
      ["Server URL", "Username"],
      ["Username", "Password"],
    ] as const) {
      const field = screen.getByLabelText(from);
      expect(field.props.returnKeyType).toBe("next");
      await fireEvent(field, "submitEditing");
      expect(focus.mock.contexts.at(-1)).toMatchObject({
        props: { accessibilityLabel: to },
      });
    }
    await fireEvent.changeText(screen.getByLabelText("Server URL"), SERVER_URL);
    await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
    await fireEvent.changeText(
      screen.getByLabelText("Password"),
      "correct-horse-battery",
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Create account" }),
    );

    // 3. Profile questions finish onboarding and mount the Stack (path that crashed in #36).
    expect(await screen.findByText("About you")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));

    const startWorkout = await screen.findByRole("button", {
      name: "Start empty workout",
    });
    expect(router.getPathname()).toBe("/");
    expect(screen.getByText("This week")).toBeTruthy();
    expect(screen.getByText("Your workouts show up here")).toBeTruthy();
    // The tab bar shows on home.
    expect(screen.getByRole("tab", { name: "Friends" })).toBeTruthy();

    // 4. Starting a workout opens the workout screen.
    await fireEvent.press(startWorkout);
    expect(await screen.findByText(/ 0 of 0 sets/)).toBeTruthy();
    expect(screen.getByText("Empty workout")).toBeTruthy();
    expect(screen.getByLabelText("Workout title")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Finish" })).toBeTruthy();

    // Exercise adding an exercise, opening the stepper editor, and logging a set.
    await fireEvent.press(screen.getByRole("button", { name: "Add exercise" }));
    await fireEvent.changeText(
      await screen.findByLabelText("Search exercises"),
      "barbell squat",
    );
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "Barbell Squat, Quadriceps, Barbell",
      }),
    );
    expect(await screen.findByText(/ 0 of 1 set/)).toBeTruthy();
    expect(screen.getByText("Barbell Squat")).toBeTruthy();
    // The new set sits in the deck below the list.
    expect(
      screen.getByRole("checkbox", { name: "This set done" }),
    ).toBeTruthy();
    // A new exercise has no last time, so the set can't be ticked until it has reps.
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Add reps first",
        "Enter the reps, then tick the set.",
      ),
    );
    expect(screen.getByText(/ 0 of 1 set/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "8 reps" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Set 1 done" }));
    expect(await screen.findByText(/ 1 of 1 set/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip rest" })).toBeTruthy();
    expect(mockRestNotification.show).toHaveBeenCalled();

    // Friends sits in the workout's ••• sheet.
    await fireEvent.press(
      screen.getByRole("button", { name: "Workout options" }),
    );
    const friendsLink = await screen.findByRole("button", { name: "Friends" });

    // 5. Opening Friends navigates to /friends and renders both empty and populated states.
    await fireEvent.press(friendsLink);
    await waitFor(() => {
      expect(screen.getByText("No friends yet")).toBeTruthy();
    });
    expect(router.getPathname()).toBe("/friends");
    // Without a size of its own, Android's title doesn't grow with the system text size.
    const [header] = screen.container.queryAll(
      (n) =>
        n.type === "RNSScreenStackHeaderConfig" && n.props.title === "Friends",
    );
    expect(header?.props.titleFontSize).toBe(20);

    await fireEvent.press(
      screen.getByRole("button", { name: "Seed fake friends (dev)" }),
    );
    // The fake live socket never opens, so nobody is shown as training right now.
    expect(await screen.findByText("Last seen training")).toBeTruthy();
    expect(screen.getAllByText("Mira").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Jun").length).toBeGreaterThan(0);

    // 6. The training friend's card opens the follow-along screen.
    await fireEvent.press(
      screen.getByRole("button", {
        name: /^Mira, last seen training, Leg day/,
      }),
    );
    await waitFor(() => {
      expect(router.getPathname()).toMatch(/^\/friend-workout\//);
    });
    expect(await screen.findByText("Copy workout")).toBeTruthy();
    expect(screen.getByText("Leg day")).toBeTruthy();
    expect(screen.getByText("90 kg × 5")).toBeTruthy();
    // Only the "Add reps first" alert from step 4.
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  describe("sign-up links", () => {
    const CODE = "7KQ2M-XW9PD-0F3RT-HB8NC";
    const link = (server: string) =>
      `lite://join?server=${encodeURIComponent(server)}&code=${CODE}`;
    const openLink = (path: string, initial = false) =>
      act(async () => {
        expect(redirectSystemPath({ path, initial })).toBe(
          initial ? "/" : null,
        );
      });
    const type = (label: string, text: string) =>
      fireEvent.changeText(screen.getByLabelText(label), text);
    const press = (name: string) =>
      fireEvent.press(screen.getByRole("button", { name }));
    const calls = () =>
      (network?.fetchMock.mock.calls ?? []).map(
        ([url, init]) =>
          [String(url), (init as { body?: string } | undefined)?.body] as const,
      );
    const registered = () =>
      calls().find(([url]) => url.endsWith("/v1/register"));
    const answer = async (button: string) => {
      const buttons = alertSpy?.mock.calls.at(-1)?.[2];
      await act(async () =>
        buttons?.find((b) => b.text === button)?.onPress?.(),
      );
    };
    const signedIn = () =>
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

    it("fills in the invite on first launch, and contacts nobody until you create the account", async () => {
      await openLink(link(SERVER_URL), true);
      await renderRouter("./src/app");
      await fireEvent.press(
        await screen.findByRole("button", { name: "Get started" }),
      );
      expect(await screen.findByText("Joining")).toBeTruthy();
      expect(screen.getByText("lite.example.test")).toBeTruthy();
      expect(screen.queryByLabelText("Server URL")).toBeNull();
      expect(calls()).toEqual([]);

      await type("Username", "alex");
      await type("Password", "correct-horse-battery");
      await press("Create account");
      expect(await screen.findByText("About you")).toBeTruthy();
      expect(registered()?.[0]).toBe(`${SERVER_URL}/v1/register`);
      expect(JSON.parse(registered()?.[1] ?? "{}")).toMatchObject({
        inviteCode: CODE,
        username: "alex",
      });

      // Android hands the same link over again after a restart.
      await openLink(link(SERVER_URL));
      await press("Done");
      await screen.findByRole("button", { name: "Start empty workout" });
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it("takes a pasted message, and Change goes back to typing", async () => {
      mockKvStore.set("splashSeen", "1");
      await renderRouter("./src/app");
      await screen.findByText("Create your account");
      await press("Create account");
      expect(screen.getByText("Paste your invite link or code.")).toBeTruthy();

      await type(
        "Invite link or code",
        `Add me as a friend on lite: ${SERVER_URL}/i/${"a".repeat(43)}`,
      );
      await press("Create account");
      expect(screen.getByText(/That's a friend invite/)).toBeTruthy();

      await type(
        "Invite link or code",
        `Join me on lite. Sign up on ${SERVER_URL} with the invite code ${CODE} and we'll be friends.`,
      );
      expect(screen.getByText("lite.example.test")).toBeTruthy();
      expect(screen.queryByText(/That's a friend invite/)).toBeNull();

      // Signing in still asks for the server.
      await press("I have an account");
      expect(screen.getByLabelText("Server URL")).toBeTruthy();
      expect(screen.queryByText("Joining")).toBeNull();
      await press("Create an account");
      await press("Change invite");
      expect(screen.getByLabelText("Invite link or code").props.value).toBe("");
      expect(calls()).toEqual([]);
    });

    it("asks before a link replaces what you typed, and keeps the rest", async () => {
      mockKvStore.set("splashSeen", "1");
      await renderRouter("./src/app");
      await screen.findByText("Create your account");
      await type("Invite link or code", `${SERVER_URL}/join/${CODE}`);
      await type("Username", "alex");
      await type("Password", "correct-horse-battery");

      await openLink(link(SERVER_URL));
      expect(alertSpy).not.toHaveBeenCalled();

      await openLink(link("https://other.example"));
      expect(alertSpy?.mock.calls.at(-1)?.[0]).toBe(
        "Create an account on other.example?",
      );
      await answer("Not now");
      expect(screen.getByText("lite.example.test")).toBeTruthy();

      await openLink(link("https://other.example"));
      await answer("Use link");
      expect(screen.getByText("other.example")).toBeTruthy();
      expect(screen.getByLabelText("Username").props.value).toBe("alex");
      expect(screen.getByLabelText("Password").props.value).toBe(
        "correct-horse-battery",
      );

      await openLink("lite://join?code=nope");
      expect(screen.getByText(/doesn't look right/)).toBeTruthy();
      expect(screen.getByText("other.example")).toBeTruthy();
    });

    it("lets a link win over the server and username it remembers", async () => {
      mockKvStore.set("splashSeen", "1");
      mockKvStore.set(
        "localDataOwner",
        JSON.stringify({
          userId: USER_ID,
          serverUrl: "https://other.example",
          username: "alex",
        }),
      );
      await renderRouter("./src/app");
      await screen.findByRole("header", { name: "Sign in" });
      const value = (label: string) => screen.getByLabelText(label).props.value;
      expect(value("Server URL")).toBe("https://other.example");
      expect(value("Username")).toBe("alex");

      // A new account starts empty.
      await press("Create an account");
      expect(value("Username")).toBe("");
      await type("Invite link or code", CODE);
      expect(value("Server URL")).toBe("");
      await type("Invite link or code", "");
      await press("I have an account");

      // Nothing was typed, so the link doesn't ask.
      await openLink(link(SERVER_URL));
      expect(alertSpy).not.toHaveBeenCalled();
      expect(await screen.findByText("Create your account")).toBeTruthy();
      expect(screen.getByText("lite.example.test")).toBeTruthy();
      expect(value("Username")).toBe("");
      await type("Username", "robin");
      await type("Password", "correct-horse-battery");
      await press("Create account");
      expect(await screen.findByText("About you")).toBeTruthy();
      expect(registered()?.[0]).toBe(`${SERVER_URL}/v1/register`);
      expect(calls().some(([url]) => url.includes("other.example"))).toBe(
        false,
      );
    });

    it("ignores the link this phone signed up with, and uses the newest of two", async () => {
      mockKvStore.set("splashSeen", "1");
      mockKvStore.set("usedInvite", CODE);
      await openLink(link(SERVER_URL), true);
      await renderRouter("./src/app");
      await screen.findByText("Create your account");
      expect(screen.queryByText("Joining")).toBeNull();
      expect(screen.getByText(/already used this invite/)).toBeTruthy();

      await openLink(`lite://join/${CODE}`);
      expect(screen.getByText(/doesn't look right/)).toBeTruthy();

      const fresh = (server: string) => link(server).replace("7KQ2M", "8KQ2M");
      await type("Password", "correct-horse-battery");
      await openLink(fresh("https://first.example"));
      const first = alertSpy?.mock.calls.at(-1)?.[2];
      await openLink(fresh("https://second.example"));
      // Neither of these takes the question's place.
      const second = alertSpy?.mock.calls.length;
      await openLink(link(SERVER_URL));
      await openLink("lite://join?code=nope");
      expect(alertSpy?.mock.calls.length).toBe(second);
      await answer("Use link");
      await act(async () =>
        first?.find((b) => b.text === "Use link")?.onPress?.(),
      );
      expect(screen.getByText("second.example")).toBeTruthy();
    });

    describe("when the router gave up waiting for the link", () => {
      /** The router starts at the root. The returned function delivers the link. */
      const startLate = async () => {
        let deliver: (url: string | null) => void = () => {};
        getInitialURL.mockReturnValueOnce(
          new Promise<string | null>((resolve) => {
            deliver = resolve;
          }),
        );
        await act(async () => {
          expect(redirectSystemPath({ path: "lite:///", initial: true })).toBe(
            "lite:///",
          );
        });
        return (url: string | null) => act(async () => deliver(url));
      };

      it("still fills in the invite, and not again after signing up", async () => {
        mockKvStore.set("splashSeen", "1");
        const deliver = await startLate();
        await renderRouter("./src/app");
        await screen.findByText("Create your account");
        await type("Username", "alex");
        await deliver(link(SERVER_URL));
        expect(await screen.findByText("Joining")).toBeTruthy();
        expect(alertSpy).not.toHaveBeenCalled();
        expect(calls()).toEqual([]);

        await type("Password", "correct-horse-battery");
        await press("Create account");
        await screen.findByText("About you");
        await press("Done");
        await screen.findByRole("button", { name: "Start empty workout" });
        // Reopened from recents, Android hands over the old link.
        await (await startLate())(link(SERVER_URL));
        expect(alertSpy).not.toHaveBeenCalled();
      });

      it("asks first when you've already typed an invite", async () => {
        mockKvStore.set("splashSeen", "1");
        const deliver = await startLate();
        await renderRouter("./src/app");
        await screen.findByText("Create your account");
        await type("Invite link or code", `https://other.example/join/${CODE}`);
        await deliver(link(SERVER_URL));
        expect(alertSpy?.mock.calls.at(-1)?.[0]).toBe(
          "Create an account on lite.example.test?",
        );
        await answer("Not now");
        expect(screen.getByText("other.example")).toBeTruthy();
      });

      it("doesn't bring back a used link after signing out", async () => {
        mockKvStore.set("splashSeen", "1");
        mockKvStore.set("usedInvite", CODE);
        const deliver = await startLate();
        await renderRouter("./src/app");
        await screen.findByText("Create your account");
        await deliver(link(SERVER_URL));
        expect(screen.getByText(/already used this invite/)).toBeTruthy();
        expect(screen.queryByText("Joining")).toBeNull();
      });

      it("doesn't bring back a link whose code you typed yourself", async () => {
        mockKvStore.set("splashSeen", "1");
        await renderRouter("./src/app");
        await screen.findByText("Create your account");
        await type("Invite link or code", CODE.toLowerCase());
        await type("Server URL", SERVER_URL);
        await type("Username", "alex");
        await type("Password", "correct-horse-battery");
        await press("Create account");
        await screen.findByText("About you");
        await press("Done");
        await screen.findByRole("button", { name: "Start empty workout" });
        await (await startLate())(link(SERVER_URL));
        expect(alertSpy).not.toHaveBeenCalled();
      });

      it("takes one link once, and prefers one opened in the meantime", async () => {
        signedIn();
        await renderRouter("./src/app");
        await screen.findByRole("button", { name: "Start empty workout" });

        // The router had it, so nobody reads it again.
        getInitialURL.mockClear();
        await openLink(link("https://other.example"), true);
        expect(getInitialURL).not.toHaveBeenCalled();
        expect(alertSpy).toHaveBeenCalledTimes(1);

        // Neither does a link opened while the app runs, like the rest timer's.
        redirectSystemPath({ path: "lite://workout", initial: false });
        expect(getInitialURL).not.toHaveBeenCalled();

        const deliver = await startLate();
        const deliverAgain = await startLate();
        await deliver(link("https://other.example"));
        await deliverAgain(link("https://other.example"));
        expect(alertSpy).toHaveBeenCalledTimes(2);

        const late = await startLate();
        await openLink(link("https://newer.example"));
        await late(link("https://other.example"));
        expect(alertSpy).toHaveBeenCalledTimes(3);
        expect(alertSpy?.mock.calls.at(-1)?.[1]).toContain("newer.example");

        // An ordinary start, or a link for another screen.
        await (await startLate())(null);
        await (await startLate())("lite://workout");
        expect(alertSpy).toHaveBeenCalledTimes(3);
      });
    });

    it("only explains itself when you're signed in", async () => {
      signedIn();
      const router = await renderRouter("./src/app");
      await screen.findByRole("button", { name: "Start empty workout" });
      await openLink(link("https://other.example"));
      expect(alertSpy).toHaveBeenCalledWith(
        "You already have an account",
        expect.stringContaining("signed in to lite.example.test as @alex"),
      );
      expect(router.getPathname()).toBe("/");
      expect(mockSecureStore.has("session")).toBe(true);
      expect(calls().some(([url]) => url.includes("other.example"))).toBe(
        false,
      );
    });
  });
});
