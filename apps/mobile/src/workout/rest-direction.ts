import type { RestDirection } from "@lite/core";
import Storage from "expo-sqlite/kv-store";

// On this phone only: the profile that syncs has no field for it.
const KEY = "restDirection";

/** The saved direction. Counts down until someone picks otherwise. */
export const loadRestDirection = async (): Promise<RestDirection> =>
  (await Storage.getItem(KEY)) === "up" ? "up" : "down";

export const saveRestDirection = (direction: RestDirection) =>
  Storage.setItem(KEY, direction);
