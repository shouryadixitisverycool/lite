import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, Animated } from "react-native";
import { glyphs, type IconName } from "@/ui/icon-glyphs";
import { Text } from "@/ui/theme";
import { themeFaults } from "@/ui/theme-check";
import { HeaderStatus } from "./header-status";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));
jest.mock("@/ui/system-colors", () => ({
  readSystemColors: () => require("@/ui/wallpaper-colors").WALLPAPER,
}));

let still = false;
beforeEach(() => {
  still = false;
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockImplementation(async () => still);
});
afterEach(() => {
  jest.restoreAllMocks();
});

const line = (props: Partial<Parameters<typeof HeaderStatus>[0]> = {}) => (
  <HeaderStatus
    elapsedMs={24 * 60_000}
    done={4}
    total={13}
    isPrivate={false}
    {...props}
  />
);
const icon = (name: IconName) =>
  screen.queryByText(String.fromCharCode(glyphs[name]), {
    includeHiddenElements: true,
  });

it("shows the time, the sets and a lock only while private", async () => {
  await render(line());
  expect(screen.getByLabelText("24 minutes, 4 of 13 sets done")).toBeTruthy();
  expect(screen.getByText("24 min")).toBeTruthy();
  expect(screen.getByText("4/13")).toBeTruthy();
  expect(icon("schedule")).toBeTruthy();
  expect(icon("lock")).toBeNull();

  await screen.rerender(line({ isPrivate: true }));
  expect(
    screen.getByLabelText("24 minutes, 4 of 13 sets done, private"),
  ).toBeTruthy();
  expect(icon("lock")).toBeTruthy();
});

it.each([
  [0, "0 min", "0 minutes"],
  [1, "1 min", "1 minute"],
  [59, "59 min", "59 minutes"],
  [60, "1 h 00", "1 hour"],
  [65, "1 h 05", "1 hour 5 minutes"],
])("says %s minutes in both ways", async (minutes, shown, spoken) => {
  await render(line({ elapsedMs: minutes * 60_000, done: 1, total: 1 }));
  expect(screen.getByText(shown)).toBeTruthy();
  expect(screen.getByLabelText(`${spoken}, 1 of 1 set done`)).toBeTruthy();
});

it("has no ring or count without sets", async () => {
  await render(line({ done: 0, total: 0 }));
  expect(screen.getByLabelText("24 minutes, no sets yet")).toBeTruthy();
  expect(screen.queryByText("0/0")).toBeNull();
});

it.each([
  [false, 1],
  [true, 0],
])(
  "with Remove animations %s, a ticked set starts %s turns",
  async (off, turns) => {
    still = off;
    await render(line());
    await act(async () => {}); // The setting arrives.
    const timing = jest.spyOn(Animated, "timing");
    await screen.rerender(line({ done: 5 }));
    expect(timing).toHaveBeenCalledTimes(turns);
  },
);

it("reads in every theme", async () => {
  await render(
    <>
      <Text>Legs</Text>
      {line({ isPrivate: true })}
    </>,
  );
  expect(await themeFaults()).toEqual([]);
});
