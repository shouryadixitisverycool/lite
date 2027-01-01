import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MATERIAL_ROLES, type MaterialColors } from "./material-you";

let saved: string | null = null;
let broken = false;
let wallpaper: string | null = null;
let onAppState: (state: string) => void = () => {};
const applyMode = vi.fn();

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      onAppState = listener;
    },
  },
}));
vi.mock("./appearance-device", () => ({
  loadAppearance: () => {
    if (broken) throw new Error("no storage");
    return saved;
  },
  saveAppearance: (json: string) => {
    if (broken) throw new Error("no storage");
    saved = json;
  },
  applyMode: (mode: string) => applyMode(mode),
}));
vi.mock("./system-colors", () => ({
  readSystemColors: () => {
    if (!wallpaper) return null;
    const all = Object.fromEntries(
      MATERIAL_ROLES.map((role) => [role, wallpaper]),
    ) as MaterialColors;
    return { light: all, dark: all };
  },
}));
// The hook's snapshot, without React.
vi.mock("react", () => ({
  useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
}));

/** The app, launched again. */
const launch = async () => {
  vi.resetModules();
  return import("./appearance");
};

beforeEach(() => {
  saved = null;
  broken = false;
  wallpaper = null;
  applyMode.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the appearance", () => {
  it("is Lite in the system's mode, and leaves the system alone", async () => {
    const { useAppearance } = await launch();
    expect(useAppearance()).toEqual({
      mode: "system",
      light: "lite",
      dark: "lite",
      nav: "one-ui",
      system: null,
    });
    expect(applyMode).not.toHaveBeenCalled();
  });

  it("tells the system the chosen mode again when the app comes back, since Android can forget it", async () => {
    const { changeAppearance } = await launch();
    onAppState("active");
    expect(applyMode).not.toHaveBeenCalled();
    changeAppearance({ mode: "light" });
    applyMode.mockClear();
    onAppState("background");
    expect(applyMode).not.toHaveBeenCalled();
    onAppState("active");
    expect(applyMode.mock.calls).toEqual([["light"]]);
  });

  it("has the last choice as soon as the app loads", async () => {
    const first = await launch();
    first.changeAppearance({ dark: "iris" });
    first.changeAppearance({ mode: "dark", nav: "material" });
    expect(applyMode.mock.calls).toEqual([["dark"]]);
    applyMode.mockClear();

    const { useAppearance } = await launch();
    expect(useAppearance()).toMatchObject({
      mode: "dark",
      light: "lite",
      dark: "iris",
      nav: "material",
    });
    expect(applyMode.mock.calls).toEqual([["dark"]]);
  });

  it.each([
    ["nothing", null, "one-ui"],
    [
      "a theme from before there was a choice of bar",
      '{"mode":"dark","light":"grove","dark":"iris"}',
      "one-ui",
    ],
    [
      "Material",
      '{"mode":"system","light":"lite","dark":"lite","nav":"material"}',
      "material",
    ],
    [
      "One UI",
      '{"mode":"system","light":"lite","dark":"lite","nav":"one-ui"}',
      "one-ui",
    ],
  ])(
    "has the right bar from the start with %s saved, and saves nothing itself",
    async (_, before, nav) => {
      saved = before;
      const { useAppearance } = await launch();
      expect(useAppearance().nav).toBe(nav);
      expect(saved).toBe(before);
    },
  );

  it("keeps Material when something else changes later", async () => {
    saved = '{"mode":"system","light":"lite","dark":"lite","nav":"material"}';
    const { changeAppearance } = await launch();
    changeAppearance({ dark: "iris" });
    const { useAppearance } = await launch();
    expect(useAppearance()).toMatchObject({ dark: "iris", nav: "material" });
  });

  it("starts, and still changes, when storage fails", async () => {
    broken = true;
    const { useAppearance, changeAppearance } = await launch();
    expect(useAppearance().light).toBe("lite");
    expect(() => changeAppearance({ light: "grove" })).toThrow("no storage");
    expect(useAppearance().light).toBe("grove");
  });

  it("reads the wallpaper again soon after launch when the first read has nothing", async () => {
    const { useAppearance, rereadSystemColors } = await launch();
    expect(useAppearance().system).toBeNull();
    rereadSystemColors();
    wallpaper = "#335577";
    vi.advanceTimersByTime(2000);
    expect(useAppearance().system).not.toBeNull();
  });

  // The native read is a mock here. On Android 15 the real one keeps the old colours until the app restarts.
  it("takes the wallpaper's new colours once Android hands them out, and keeps the palettes otherwise", async () => {
    wallpaper = "#335577";
    const { useAppearance } = await launch();
    const before = useAppearance().system;
    onAppState("active");
    expect(useAppearance().system).toBe(before);
    wallpaper = "#775533";
    onAppState("background");
    expect(useAppearance().system).toBe(before);
    onAppState("active");
    const next = useAppearance().system;
    expect(next).not.toBe(before);
    // Android can be late with the new colours.
    wallpaper = "#557733";
    vi.advanceTimersByTime(2000);
    expect(useAppearance().system).not.toBe(next);
  });
});
