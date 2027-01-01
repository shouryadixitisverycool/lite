import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import {
  AccessibilityInfo,
  Keyboard,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AppearanceScreen from "@/app/settings/appearance";
import { AppTabBar } from "@/ui/app-tab-bar";
import { changeAppearance } from "@/ui/appearance";
import { glyphs } from "@/ui/icon-glyphs";
import { PALETTES } from "@/ui/palettes";
import { useListEnd, useTabBottom } from "@/ui/tab-room";
import { useColors } from "@/ui/theme";
import { DEFAULT_APPEARANCE } from "@/ui/themes";
import { WorkoutBarFrame } from "@/workout/workout-bar";

const mockKvStore = new Map<string, string>();
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: {
    getItemSync: (key: string) => mockKvStore.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      mockKvStore.set(key, value);
    },
  },
}));

const mockStart = jest.fn(async () => {});
const mockOpen = jest.fn();
let mockWorkout: object | null = null;
jest.mock("@/workout/use-start-workout", () => ({
  useStartWorkout: () => mockStart,
}));
jest.mock("@/workout/active-workout", () => ({
  useActiveWorkout: () => ({
    workout: mockWorkout,
    routines: null,
    refresh: async () => {},
    rest: null,
    restDirection: "down",
    stopwatch: null,
  }),
  useOpenWorkout: () => mockOpen,
  useStopwatchState: () => null,
}));
jest.mock("@/routines/actions", () => ({
  useRoutineActions: () => ({ busy: null, start: jest.fn() }),
}));
jest.mock("@/data/app-store", () => ({ useBannerShown: () => false }));

const saved = () => JSON.parse(mockKvStore.get("appearance") ?? "null");
const radio = (name: string | RegExp) => screen.getByRole("radio", { name });

beforeEach(async () => {
  jest.restoreAllMocks();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  mockWorkout = null;
  mockStart.mockClear();
  mockOpen.mockClear();
  await act(async () => changeAppearance(DEFAULT_APPEARANCE));
  mockKvStore.clear();
});

function Probe() {
  return <Text>{`background ${useColors().background}`}</Text>;
}

function Tab() {
  return <Text>{`room ${useTabBottom()}`}</Text>;
}

function Pushed() {
  const { paddingBottom } = useListEnd(40);
  return (
    <Text>{`end ${paddingBottom}, inset ${useSafeAreaInsets().bottom}`}</Text>
  );
}

describe("the Appearance screen", () => {
  const open = () =>
    renderRouter(
      {
        index: () => (
          <>
            <AppearanceScreen />
            <Probe />
          </>
        ),
      },
      { initialUrl: "/" },
    );

  it("starts on the system's mode, Lite and the One UI bar, with no Material You here", async () => {
    await open();
    expect(radio("System")).toBeChecked();
    expect(radio("Lite, light theme")).toBeChecked();
    expect(radio("Lite, dark theme")).toBeChecked();
    expect(radio(/^One UI\./)).toBeChecked();
    // The default comes first.
    expect(
      screen
        .getAllByRole("radio", { name: /^(One UI|Material)\./ })
        .map((r) => r.props.accessibilityLabel.split(".")[0]),
    ).toEqual(["One UI", "Material"]);
    expect(screen.queryByText("Material You")).toBeNull();
    // Looking changes nothing.
    expect(saved()).toBeNull();
  });

  it("redraws what's on screen at once, and keeps light and dark apart", async () => {
    await open();
    await fireEvent.press(radio("Dark"));
    screen.getByText(`background ${PALETTES.lite.dark.background}`);
    await fireEvent.press(radio("Iris, dark theme"));
    screen.getByText(`background ${PALETTES.iris.dark.background}`);
    expect(radio("Lite, light theme")).toBeChecked();
    expect(radio("Lite, dark theme")).not.toBeChecked();
    await fireEvent.press(radio("Light"));
    screen.getByText(`background ${PALETTES.lite.light.background}`);
    expect(saved()).toEqual({
      mode: "light",
      light: "lite",
      dark: "iris",
      nav: "one-ui",
    });
  });

  it("sets both modes from a theme's name", async () => {
    await open();
    await fireEvent.press(
      screen.getByRole("button", { name: "Grove, light and dark" }),
    );
    expect(radio("Grove, light theme")).toBeChecked();
    expect(radio("Grove, dark theme")).toBeChecked();
    expect(saved()).toMatchObject({ light: "grove", dark: "grove" });
  });

  it("changes the bottom bar", async () => {
    await open();
    expect(screen.getByText("Names under the icons")).toBeTruthy();
    expect(screen.getByText("Floating icons and a start button")).toBeTruthy();
    // A screen reader hears the longer description.
    radio("Material. A bar along the bottom, with a name under each icon.");
    radio(
      "One UI. A floating bar of icons, with a separate button that starts or resumes a workout.",
    );
    await fireEvent.press(radio(/^Material\./));
    expect(radio(/^Material\./)).toBeChecked();
    expect(saved()).toMatchObject({ nav: "material" });
    await fireEvent.press(radio(/^One UI\./));
    expect(radio(/^One UI\./)).toBeChecked();
    expect(saved()).toMatchObject({ nav: "one-ui" });
  });
});

describe("the two bottom bars", () => {
  const running = () => ({
    id: "w",
    title: "Push A",
    startedAt: new Date().toISOString(),
    openSetIds: new Set<string>(),
  });
  const cardStyle = () =>
    StyleSheet.flatten(screen.getByTestId("workout-bar").props.style);
  const open = (initialUrl = "/") =>
    renderRouter(
      {
        _layout: () => {
          const { Slot } =
            jest.requireActual<typeof import("expo-router")>("expo-router");
          return (
            <View>
              <WorkoutBarFrame>
                <Slot />
              </WorkoutBarFrame>
              <AppTabBar />
            </View>
          );
        },
        index: Tab,
        routines: Tab,
        friends: Tab,
        settings: Tab,
        history: Pushed,
      },
      { initialUrl },
    );
  const TABS = ["Workout", "Routines", "Friends", "Settings"];

  it("docks the Material one, with labels", async () => {
    await act(async () => changeAppearance({ nav: "material" }));
    await open();
    for (const name of TABS) {
      screen.getByRole("tab", { name });
      screen.getByText(name);
    }
    expect(screen.queryByTestId("floating-action")).toBeNull();
    screen.getByText("room 0");
  });

  it("floats the One UI one, with a name for every icon and room under the list", async () => {
    await act(async () => changeAppearance({ nav: "one-ui" }));
    await open();
    for (const name of TABS) screen.getByRole("tab", { name });
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(screen.queryByText("Routines")).toBeNull();
    expect(screen.getByRole("tab", { name: "Workout" })).toBeSelected();
    // 12 above, the 56 of the bar and 8 below, before it's measured.
    screen.getByText("room 76");
    // Then as tall as it is, with the system's own bar.
    await fireEvent(screen.getByTestId("floating-bar"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 88 } },
    });
    screen.getByText("room 100");

    await fireEvent.press(screen.getByRole("tab", { name: "Friends" }));
    expect(screen.getByRole("tab", { name: "Friends" })).toBeSelected();
  });

  it("starts a workout, or goes back to the one that runs", async () => {
    await act(async () => changeAppearance({ nav: "one-ui" }));
    const view = await open();
    await fireEvent.press(
      screen.getByRole("button", { name: "Choose a workout" }),
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Empty workout" }),
    );
    expect(mockStart).toHaveBeenCalledTimes(1);
    await view.unmount();

    mockWorkout = {
      id: "w",
      title: "Push A",
      startedAt: new Date().toISOString(),
      openSetIds: new Set(),
    };
    await open("/friends");
    await fireEvent.press(
      screen.getByRole("button", { name: "Back to workout" }),
    );
    expect(mockOpen).toHaveBeenCalledTimes(1);
    // The in-progress bar floats as a card above the tabs.
    const bar = StyleSheet.flatten(
      screen.getByTestId("workout-bar").props.style,
    );
    expect(bar.borderRadius).toBe(18);
    // The card's 58 and the gap count before anything is measured.
    screen.getByText("room 142");
  });

  it("docks the in-progress bar while the keyboard is up, as Material does", async () => {
    const heard = new Map<string, () => void>();
    const listen = jest
      .spyOn(Keyboard, "addListener")
      .mockImplementation((event, listener) => {
        heard.set(event, listener as () => void);
        return { remove: () => {} } as ReturnType<typeof Keyboard.addListener>;
      });
    await act(async () => changeAppearance({ nav: "one-ui" }));
    mockWorkout = {
      id: "w",
      title: "Push A",
      startedAt: new Date().toISOString(),
      openSetIds: new Set(),
    };
    await open("/settings");
    await act(async () => heard.get("keyboardDidShow")?.());
    expect(screen.queryByTestId("floating-bar")).toBeNull();
    const bar = StyleSheet.flatten(
      screen.getByTestId("workout-bar").props.style,
    );
    expect(bar.borderRadius).toBeUndefined();
    await act(async () => heard.get("keyboardDidHide")?.());
    screen.getByTestId("floating-bar");
    listen.mockRestore();
  });

  it("floats the same card on a screen with no tabs, which ends its list above it", async () => {
    await act(async () => changeAppearance({ nav: "one-ui" }));
    const view = await open("/history");
    // Nothing runs, so nothing covers it.
    screen.getByText("end 40, inset 0");
    await view.unmount();

    mockWorkout = running();
    await open("/history");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(cardStyle().borderRadius).toBe(18);
    // The card's 58 and 8 below, before it's measured.
    screen.getByText("end 106, inset 66");
    await fireEvent(screen.getByTestId("floating-card"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 90 } },
    });
    screen.getByText("end 130, inset 90");
  });

  it("docks the card there too while the keyboard is up", async () => {
    const heard = new Map<string, () => void>();
    const listen = jest
      .spyOn(Keyboard, "addListener")
      .mockImplementation((event, listener) => {
        heard.set(event, listener as () => void);
        return { remove: () => {} } as ReturnType<typeof Keyboard.addListener>;
      });
    await act(async () => changeAppearance({ nav: "one-ui" }));
    mockWorkout = running();
    await open("/history");
    await act(async () => heard.get("keyboardDidShow")?.());
    expect(screen.queryByTestId("floating-card")).toBeNull();
    expect(cardStyle().borderRadius).toBeUndefined();
    screen.getByText("end 40, inset 0");
    await act(async () => heard.get("keyboardDidHide")?.());
    screen.getByTestId("floating-card");
    listen.mockRestore();
  });

  it("docks the Material one on every screen, with no extra room", async () => {
    await act(async () => changeAppearance({ nav: "material" }));
    mockWorkout = running();
    await open("/history");
    expect(screen.queryByTestId("floating-card")).toBeNull();
    expect(cardStyle().borderRadius).toBeUndefined();
    screen.getByText("end 40, inset 0");
  });

  it("has an up arrow, except above the One UI tabs, where the button goes back", async () => {
    const arrow = String.fromCharCode(glyphs.keyboard_arrow_up);
    const arrows = () =>
      JSON.stringify(screen.toJSON()).split(arrow).length - 1;
    mockWorkout = running();
    for (const [nav, path, count] of [
      ["one-ui", "/", 0],
      ["one-ui", "/history", 1],
      ["material", "/", 1],
      ["material", "/history", 1],
    ] as const) {
      await act(async () => changeAppearance({ nav }));
      const view = await open(path);
      expect([nav, path, arrows()]).toEqual([nav, path, count]);
      screen.getByRole("button", { name: /^Workout in progress, Push A/ });
      await view.unmount();
    }
  });
});
