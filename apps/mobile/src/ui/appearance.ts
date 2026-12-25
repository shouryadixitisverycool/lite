import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { applyMode, loadAppearance, saveAppearance } from "./appearance-device";
import { readSystemColors } from "./system-colors";
import {
  type AppearanceChoice,
  parseAppearance,
  type SystemPalettes,
  systemPalettes,
} from "./themes";

/**
 * What the Appearance screen chose, on this phone only. Read when this module
 * loads, before the first frame, so the old theme never flashes.
 */
interface AppearanceState extends AppearanceChoice {
  /** Material You's colours, or null where the system has none. */
  system: SystemPalettes | null;
}

function read(): AppearanceChoice {
  try {
    return parseAppearance(loadAppearance());
  } catch {
    return parseAppearance(null); // Unreadable: the defaults.
  }
}

/** Compared as text, so the same wallpaper keeps the same palettes and the sheets made from them. */
let systemKey = "";
let state: AppearanceState = { ...read(), system: null };
const listeners = new Set<() => void>();

function set(change: Partial<AppearanceState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

function refreshSystem(): void {
  const colors = readSystemColors();
  const key = JSON.stringify(colors);
  if (key === systemKey) return;
  systemKey = key;
  set({ system: systemPalettes(colors) });
}

refreshSystem();
// An app that never changed the mode tells the system nothing.
if (state.mode !== "system") applyMode(state.mode);
let again: ReturnType<typeof setTimeout> | undefined;
AppState.addEventListener("change", (s) => {
  if (s !== "active") return;
  // Android forgets it when it makes the activity again, after a new font size for one.
  if (state.mode !== "system") applyMode(state.mode);
  // A new wallpaper usually shows only at the next start: Android 15 keeps giving a running app the old colours,
  // until something like a switch to dark mode refreshes them. It can hand them out a moment after you're back.
  refreshSystem();
  clearTimeout(again);
  again = setTimeout(refreshSystem, 1500);
});

/** For the root layout's effect. Android can miss the first read, and says nothing when it has the colours. */
export function rereadSystemColors(): (() => void) | undefined {
  if (state.system) return;
  const timer = setTimeout(refreshSystem, 1500);
  return () => clearTimeout(timer);
}

/** Shows the choice at once, then saves it. Throws when it couldn't be saved, and the choice then lasts until a restart. */
export function changeAppearance(change: Partial<AppearanceChoice>): void {
  // First, so the system's half of the switch isn't behind ours.
  if (change.mode && change.mode !== state.mode) applyMode(change.mode);
  set(change);
  const { mode, light, dark, nav } = state;
  saveAppearance(JSON.stringify({ mode, light, dark, nav }));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => state;

export const useAppearance = (): AppearanceState =>
  useSyncExternalStore(subscribe, snapshot, snapshot);
