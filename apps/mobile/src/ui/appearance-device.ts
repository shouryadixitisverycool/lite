import Storage from "expo-sqlite/kv-store";
import * as SystemUI from "expo-system-ui";
import { Appearance } from "react-native";
import type { ThemeMode } from "./themes";

const KEY = "appearance";

/** Synchronous, so the first frame already has the right colours. */
export const loadAppearance = (): string | null => Storage.getItemSync(KEY);

export const saveAppearance = (json: string): void =>
  Storage.setItemSync(KEY, json);

/** Alerts, the keyboard and the system bars follow this mode too. */
export const applyMode = (mode: ThemeMode): void =>
  Appearance.setColorScheme(mode === "system" ? "auto" : mode);

/** The window behind the app, which shows for a moment when the screen turns or the keyboard moves. */
export const applyBackground = (color: string): void => {
  SystemUI.setBackgroundColorAsync(color).catch(() => {});
};
