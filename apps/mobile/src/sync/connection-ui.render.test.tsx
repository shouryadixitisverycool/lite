import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { router, Stack } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { AccessibilityInfo, Dimensions, Linking, Text } from "react-native";
import { AccountRow } from "@/settings/account-row";
import { WorkoutStatus } from "@/workout/workout-status";
import type { ConnectionId, ConnectionState } from "./connection";
import { logSafe, useConnectionStatus } from "./connection-sheet";
import { FitStatus } from "./connection-status";
import { RELEASES_URL } from "./connection-text";
import { ConnectionTitle } from "./connection-title";
import type { Shows } from "./use-connection";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));

let mockState: ConnectionState | null = null;
let mockSyncedAt: number | null = null;
const mockListeners = new Set<() => void>();
const mockRefresh = jest.fn(async () => {});
const mockEngine = {
  getState: () => ({ status: "idle", lastSyncAt: null }),
  subscribe: () => () => {},
};
const mockApp = {
  session: { user: { username: "sam" } },
  sync: {
    engine: mockEngine,
    refresh: mockRefresh,
    connection: {
      get: () => mockState,
      subscribe(listener: () => void) {
        mockListeners.add(listener);
        return () => mockListeners.delete(listener);
      },
      syncedAt: () => mockSyncedAt,
    },
  },
};
jest.mock("@/data/app-store", () => ({ useAppStore: () => mockApp }));

const say = async (
  id: ConnectionId | null,
  more: Partial<ConnectionState> = {},
) => {
  mockState = id && {
    id,
    network: true,
    waiting: 0,
    refused: id === "rejected" ? 2 : 0,
    since: performance.now(),
    askedAt: null,
    ...more,
  };
  await act(() => {
    for (const listener of mockListeners) listener();
  });
};
const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const show = (ui: React.ReactNode, other: React.ReactNode = null) =>
  renderRouter({
    index: () => ui,
    other: () => other,
    "settings/account": () => <Text>The account page</Text>,
  });

let heard: jest.SpiedFunction<
  typeof AccessibilityInfo.announceForAccessibility
>;
beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2027, 0, 2, 17, 40) });
  heard = jest
    .spyOn(AccessibilityInfo, "announceForAccessibility")
    .mockImplementation(() => {});
  heard.mockClear();
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
  });
});
afterEach(async () => {
  // What a screen reader heard last carries over between screens, so start over.
  await say(null);
  mockSyncedAt = null;
  mockRefresh.mockClear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function Line({ shows }: { shows?: Shows }) {
  const { said, open, sheet } = useConnectionStatus(logSafe, shows);
  return (
    <>
      {said && (
        <FitStatus
          text={said.text}
          tries={said.words ? [{ words: said.text.title, role: "small" }] : []}
          onPress={open}
        />
      )}
      {sheet}
    </>
  );
}

it("fades what fixes itself to an icon after 4 seconds, and keeps the words that need someone", async () => {
  await show(<Line />);
  await say("silent");
  expect(screen.getByText("Your server isn't answering")).toBeTruthy();
  await wait(3_900);
  expect(screen.getByText("Your server isn't answering")).toBeTruthy();
  await wait(200);
  expect(screen.queryByText("Your server isn't answering")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Your server isn't answering" }),
  ).toBeTruthy();

  await say("refused");
  await wait(60_000);
  expect(screen.getByText("Your server refused to sync")).toBeTruthy();
});

it("tells a screen reader each change once, and the same one again only after a pull to refresh", async () => {
  await show(<Line />, <Line />);
  await say("connecting");
  await say("silent");
  await say("silent", { network: false });
  await wait(10_000);
  expect(heard.mock.calls.flat()).toEqual([
    "Connecting",
    "Your server isn't answering",
  ]);
  await act(() => router.push("/other"));
  await wait(1_000);
  expect(heard).toHaveBeenCalledTimes(2);
  await say("silent", { askedAt: performance.now() });
  expect(heard).toHaveBeenCalledTimes(3);
  expect(heard).toHaveBeenLastCalledWith("Your server isn't answering");
});

it("shows a page only what it has a place for", async () => {
  await show(<Line shows="act" />, <Line shows="asked" />);
  await say("silent");
  expect(screen.queryByRole("button")).toBeNull();
  expect(heard).not.toHaveBeenCalled();
  await say("silent", { askedAt: performance.now() });
  expect(screen.getByText("Your server isn't answering")).toBeTruthy();
  await say("appold");
  expect(screen.getByText("Update lite to sync")).toBeTruthy();
});

it("answers a pull to refresh only on the page it was made on, also with a surer reason", async () => {
  await show(<Line />, <Line shows="asked" />);
  const first = { askedAt: performance.now() };
  await say("silent", first);
  await act(() => router.push("/other"));
  await wait(1_000);
  expect(screen.queryByText("Your server isn't answering")).toBeNull();

  const second = { askedAt: performance.now() };
  await say("silent", second);
  expect(screen.getByText("Your server isn't answering")).toBeTruthy();
  await press("Your server isn't answering");
  await say("notfound", second);
  expect(screen.getByText(/^Its address doesn't lead anywhere/)).toBeTruthy();
});

it("announces the same trouble again when it ended on a screen without it", async () => {
  await show(<Line />, <Text>A past workout</Text>);
  await say("offline");
  await act(() => router.push("/other"));
  await wait(1_000);
  await say(null);
  await wait(1_000);
  await say("offline");
  expect(heard).toHaveBeenCalledTimes(1);
  await act(() => router.back());
  await wait(1_000);
  expect(heard).toHaveBeenCalledTimes(2);
});

it("keeps red words on a line too short for them", async () => {
  await show(<Line />);
  await say("refused");
  await layOut(100, 190);
  expect(screen.getByText("Your server refused to sync")).toBeTruthy();
  await say("silent");
  await layOut(100, 190);
  expect(screen.queryByText("Your server isn't answering")).toBeNull();
});

it("opens a sheet that follows the connection and closes when it's over", async () => {
  mockSyncedAt = new Date(2027, 0, 2, 17, 32).getTime();
  await show(<Line />);
  await say("silent");
  await press("Your server isn't answering");
  expect(
    screen.getByText(/^This phone has a connection\. If you/),
  ).toBeTruthy();
  expect(
    screen.getByText(
      "Everything you log stays on this phone until it syncs. Last synced at 17:32.",
    ),
  ).toBeTruthy();
  await say("error");
  expect(screen.getByText(/^An error came back/)).toBeTruthy();
  await press("Try again");
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  await wait(1_000);
  expect(screen.queryByText(/^An error came back/)).toBeNull();

  await press("Your server has a problem");
  expect(screen.getByText(/^An error came back/)).toBeTruthy();
  await say(null);
  await wait(1_000);
  expect(screen.queryByText(/^An error came back/)).toBeNull();
});

it("names an older day, and nothing before the first sync", async () => {
  await show(<Line />);
  await say("offline");
  await press("You're offline");
  expect(
    screen.getByText("Everything you log stays on this phone until it syncs."),
  ).toBeTruthy();
  mockSyncedAt = new Date(2026, 11, 30, 17, 32).getTime();
  await say("silent");
  expect(screen.getByText(/Last synced on 30 Dec 2026\.$/)).toBeTruthy();
});

it("doesn't say your sets are safe when the phone can't save them", async () => {
  await show(<Line />);
  await say("full");
  await press("This phone is full");
  expect(screen.getByText(/sets you log now may be lost/)).toBeTruthy();
  expect(screen.queryByText(/stays on this phone/)).toBeNull();
});

it("opens the newest version and the refused changes", async () => {
  const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  await show(<Line />);
  await say("appold");
  await press("Update lite to sync");
  await press("Get the update");
  expect(openURL).toHaveBeenCalledWith(RELEASES_URL);
  await wait(1_000);

  await say("rejected");
  await press("Your server refused 2 changes");
  await press("See the changes");
  expect(await screen.findByText("The account page")).toBeTruthy();
});

/** Lays out the views that measure, from the outside in. */
const layOut = async (...widths: number[]) => {
  const views = screen.container.queryAll(
    (n) =>
      typeof n.props.onLayout === "function" && n.props.testID !== "elsewhere",
  );
  for (const [i, width] of widths.entries()) {
    const view = views[views.length - widths.length + i];
    if (!view) throw new Error("no view to lay out");
    await fireEvent(view, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } },
    });
  }
};

const workout = (
  <WorkoutStatus
    elapsedMs={24 * 60_000}
    done={4}
    total={13}
    isPrivate={false}
  />
);

it("gives the workout's line to the sentence, then back to the time and the sets", async () => {
  await show(workout);
  await say("silent");
  // The line, then the time alone, two words, the icon, the sentence, and the time with the sets.
  await layOut(200, 60, 80, 16, 190, 110);
  expect(screen.getByText("Your server isn't answering")).toBeTruthy();
  expect(screen.queryByText("24 min")).toBeNull();
  await wait(4_100);
  expect(screen.getByText("24 min")).toBeTruthy();
  expect(screen.getByText("4/13")).toBeTruthy();
  expect(screen.queryByText("No answer")).toBeNull();
});

it("keeps the workout's sentence while a new count or reason is measured", async () => {
  await show(workout);
  await say("waiting", { waiting: 1 });
  expect(screen.getByText("24 min")).toBeTruthy();
  await layOut(200, 60, 80, 16, 190, 110);
  const only = (title: string) => {
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByText("24 min")).toBeNull();
  };
  only("Sending 1 change");
  await say("waiting", { waiting: 2 });
  only("Sending 2 changes");
  await say("silent");
  only("Sending 2 changes");
  await layOut(200, 60, 80, 16, 190, 110);
  only("Your server isn't answering");
  await say(null);
  expect(screen.getByText("24 min")).toBeTruthy();
});

it("drops the count of sets, then the time, where two words need the room", async () => {
  await show(workout);
  await say("refused");
  await layOut(200, 60, 80, 16, 190, 110);
  await wait(4_100);
  expect(screen.getByText("Refused")).toBeTruthy();
  expect(screen.getByText("4/13")).toBeTruthy();
  await layOut(160, 60, 80, 16, 190, 110);
  expect(screen.queryByText("4/13")).toBeNull();
  expect(screen.getByText("24 min")).toBeTruthy();
  await layOut(140, 60, 80, 16, 190, 110);
  expect(screen.queryByText("24 min")).toBeNull();
  expect(screen.getByText("Refused")).toBeTruthy();
});

it("uses two words at once where the sentence doesn't fit", async () => {
  await show(workout);
  await say("silent");
  await layOut(180, 60, 70, 16, 190, 110);
  expect(screen.queryByText("Your server isn't answering")).toBeNull();
  expect(screen.getByText("No answer")).toBeTruthy();
});

it("puts the words in a page's title, and then an icon beside the title", async () => {
  await renderRouter({
    _layout: () => <Stack />,
    index: () => <ConnectionTitle title="Friends" safe={logSafe} />,
  });
  const title = () =>
    screen.container
      .queryAll((n) => n.type === "RNSScreenStackHeaderConfig")
      .at(-1)?.props.title;
  expect(title()).toBe("Friends");
  await say("offline");
  expect(screen.getByText("Offline")).toBeTruthy();
  await wait(4_100);
  expect(screen.queryByText("Offline")).toBeNull();
  expect(screen.getByRole("button", { name: "You're offline" })).toBeTruthy();
  expect(title()).toBe("Friends");
});

it("says it under your name in Settings, and still opens the account", async () => {
  mockSyncedAt = new Date(2027, 0, 2, 17, 32).getTime();
  await show(<AccountRow name="Sam" diag={undefined} />);
  await say("silent");
  expect(screen.getByText("Your server isn't answering")).toBeTruthy();
  await wait(4_100);
  expect(screen.getByText("Last synced at 17:32")).toBeTruthy();
  await press("Account, Sam");
  expect(await screen.findByText("The account page")).toBeTruthy();
});
