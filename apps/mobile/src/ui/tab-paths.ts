// Which paths show the tab bar. Free of React Native so vitest runs it in Node.

export type TabKey = "workout" | "routines" | "friends" | "settings";

export interface Tab {
  key: TabKey;
  label: string;
  path: string;
}

export const TABS: readonly Tab[] = [
  { key: "workout", label: "Workout", path: "/" },
  { key: "routines", label: "Routines", path: "/routines" },
  { key: "friends", label: "Friends", path: "/friends" },
  { key: "settings", label: "Settings", path: "/settings" },
];

/**
 * The tab a path belongs to, or null for a pushed screen (an editor, a
 * friend's profile, a modal), where the bar hides. Only the four top-level
 * paths count, so `/routines/edit` or `/settings/import-hevy` hide it.
 */
export function tabForPath(pathname: string): TabKey | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return TABS.find((t) => t.path === path)?.key ?? null;
}

/** Route names (as the root Stack sees them) of the tab screens. */
const TAB_ROUTE_NAMES = new Set([
  "index",
  "routines/index",
  "friends",
  "settings",
  "settings/index",
]);

export function isTabRoute(name: string): boolean {
  return TAB_ROUTE_NAMES.has(name);
}
