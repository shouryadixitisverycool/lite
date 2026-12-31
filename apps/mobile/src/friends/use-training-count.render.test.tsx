import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import { Alert, Text } from "react-native";
import { useTrainingCount } from "./use-training-count";

const mockOverview = jest.fn<() => Promise<unknown>>();
let mockSynced: (e: { type: string }) => void = () => {};
const mockApp = {
  store: { read: (fn: (db: unknown) => unknown) => fn({}) },
  sync: {
    liveData: { era: () => 1 },
    engine: {
      subscribe: (fn: typeof mockSynced) => {
        mockSynced = fn;
        return () => {};
      },
    },
  },
};
const mockHidden = new Set(["hidden"]);
let mockLive = true;

jest.mock("@lite/core", () => ({ readFriendsOverview: () => mockOverview() }));
jest.mock("@/data/app-store", () => ({ useAppStore: () => mockApp }));
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => () => void) =>
    jest
      .requireActual<typeof import("react")>("react")
      .useEffect(effect, [effect]),
}));
jest.mock("./actions", () => ({ useHiddenFriends: () => mockHidden }));
jest.mock("./use-is-live", () => ({ useIsLive: () => mockLive }));

const friend = (userId: string, kind = "training_now") => ({
  owner: { userId },
  activity: { kind },
});
const Count = () => <Text testID="count">{String(useTrainingCount())}</Text>;
const count = () => screen.getByTestId("count").props.children;
const sync = () => act(async () => mockSynced({ type: "cycle_succeeded" }));

beforeEach(() => {
  mockLive = true;
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockOverview.mockResolvedValue({
    friends: [friend("a"), friend("hidden"), friend("b", "idle")],
  });
});
afterEach(() => {
  jest.restoreAllMocks();
});

it("counts who trains now, without hidden friends", async () => {
  await render(<Count />);
  expect(count()).toBe("1");
});

it("says nothing while it may be out of date", async () => {
  mockLive = false;
  await render(<Count />);
  expect(count()).toBe("null");
});

it("never alerts, and drops the count when a later read fails", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await render(<Count />);
  expect(count()).toBe("1");
  mockOverview.mockRejectedValueOnce(new Error("disk"));
  await sync();
  expect(count()).toBe("null");
  expect(alert).not.toHaveBeenCalled();
  await sync();
  expect(count()).toBe("1");
});
