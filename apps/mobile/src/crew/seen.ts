import Storage from "expo-sqlite/kv-store";

// When you last met the friends who reacted to you. Per phone, and harmless to lose.
const KEY = "reactionsSeenAt";
export const reactionsSeenAt = async (): Promise<number> =>
  Number((await Storage.getItem(KEY)) ?? 0) || 0;
export const markReactionsSeen = (ms: number) =>
  Storage.setItem(KEY, String(ms));
