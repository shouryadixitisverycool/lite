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
  const hidden =
    state !== null &&
    shows !== "all" &&
    !state.asked &&
    (shows === "asked" || text?.kind !== "act");
  const news = state && `${state.id} ${state.since}`;
  const [old, setOld] = useState<string | null>(null);
  useEffect(() => {
    if (!news || !focused || hidden) return;
    const timer = setTimeout(() => setOld(news), SAY_MS);
    return () => clearTimeout(timer);
  }, [news, focused, hidden]);

  // After a pull to refresh it's said again, as the answer to that.
  const toSay = state && (state.asked ? news : state.id);
  const title = text?.title;
  useEffect(() => {
    if (!focused || hidden || toSay === spoken) return;
    spoken = toSay;
    if (title) AccessibilityInfo.announceForAccessibility(title);
  }, [focused, hidden, toSay, title]);

  if (!state || !text || hidden) return null;
  const fresh = news !== old;
  return { state, text, fresh, words: fresh || text.kind === "act" };
}
