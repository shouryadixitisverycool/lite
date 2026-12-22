import Storage from "expo-sqlite/kv-store";

// When you last met the friends who reacted to you. Per phone, and harmless to lose.
const KEY = "reactionsSeenAt";
export const reactionsSeenAt = async (): Promise<number> =>
  Number((await Storage.getItem(KEY)) ?? 0) || 0;
export const markReactionsSeen = (ms: number) =>
  Storage.setItem(KEY, String(ms));

// The same, for friends you answered while someone else's hand was still up.
const EACH = "reactionsAnswered";
export const reactionsAnswered = async (): Promise<Map<string, number>> =>
  new Map(
    Object.entries(
      JSON.parse((await Storage.getItem(EACH)) ?? "{}") as Record<
        string,
        number
      >,
    ),
  );
export const markReactionsAnswered = (each: ReadonlyMap<string, number>) =>
  Storage.setItem(EACH, JSON.stringify(Object.fromEntries(each)));
