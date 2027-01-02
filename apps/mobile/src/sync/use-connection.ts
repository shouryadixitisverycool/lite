import { useIsFocused } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { useAppStore } from "@/data/app-store";
import type { ConnectionState } from "./connection";
import { type ConnectionText, connectionText } from "./connection-text";

/** What fixes itself keeps its words this long, and then only its icon. */
export const SAY_MS = 4_000;

/** What a screen reader heard last, so the next screen doesn't say it again. */
let spoken: string | null = null;

const newsOf = (state: ConnectionState | null) =>
  state && `${state.id} ${state.since}`;

/** For a screen that says it in its own way. */
export const connectionHeard = (state: ConnectionState | null) => {
  spoken = newsOf(state);
};

/** Only what this screen has a place for. `act` is what needs someone, and `asked` is the reason a pull to refresh failed. */
export type Shows = "all" | "act" | "asked";

export interface Said {
  state: ConnectionState;
  text: ConnectionText;
  /** Its first seconds on this screen, when the words have the most room. */
  fresh: boolean;
  /** Whether the words show. They stay for what needs someone. */
  words: boolean;
}

/** What to say about the connection on this screen, or null. A screen reader hears each change once. */
export function useConnection(shows: Shows = "all"): Said | null {
  const { connection } = useAppStore().sync;
  const state = useSyncExternalStore(connection.subscribe, connection.get);
  const focused = useIsFocused();
  const text = state && connectionText(state);
  // A pull to refresh is answered on the screen it was made on, until you leave it.
  const askedAt = state?.askedAt ?? null;
  const [elsewhere, setElsewhere] = useState(askedAt);
  if (!focused && elsewhere !== askedAt) setElsewhere(askedAt);
  const asked = askedAt !== null && askedAt !== elsewhere;
  const hidden =
    state !== null &&
    shows !== "all" &&
    !asked &&
    (shows === "asked" || text?.kind !== "act");
  const news = newsOf(state);
  const [old, setOld] = useState<string | null>(null);
  useEffect(() => {
    if (!news || !focused || hidden) return;
    const timer = setTimeout(() => setOld(news), SAY_MS);
    return () => clearTimeout(timer);
  }, [news, focused, hidden]);

  const title = text?.title;
  useEffect(() => {
    if (!focused || hidden || news === spoken) return;
    spoken = news;
    if (title) AccessibilityInfo.announceForAccessibility(title);
  }, [focused, hidden, news, title]);

  if (!state || !text || hidden) return null;
  const fresh = news !== old;
  return { state, text, fresh, words: fresh || text.kind === "act" };
}
