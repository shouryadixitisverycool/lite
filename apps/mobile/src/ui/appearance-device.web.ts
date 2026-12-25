import type { ThemeMode } from "./themes";

const KEY = "lite:appearance";

export const loadAppearance = (): string | null =>
  window.localStorage.getItem(KEY);

export const saveAppearance = (json: string): void =>
  window.localStorage.setItem(KEY, json);

/** Nothing to tell a browser. `useDocumentColorScheme` sets the page's own. */
export const applyMode = (_mode: ThemeMode): void => {};

export const applyBackground = (_color: string): void => {};
