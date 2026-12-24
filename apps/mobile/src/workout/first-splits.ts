import type { Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { inOrder } from "./saved-rest";

// The exercises a first split turned to ×2, so joining their last split set brings back ×1. On this
// phone only, and only for the open workout. Saved, because you can leave the workout in between.
const KEY = "firstSplits";

interface FirstSplits {
  workoutId: Uuid;
  entryIds: Uuid[];
}

async function read(workoutId: Uuid): Promise<Uuid[]> {
  try {
    const saved: Partial<FirstSplits> | null = JSON.parse(
      (await Storage.getItem(KEY)) ?? "null",
    );
    return saved?.workoutId === workoutId && Array.isArray(saved.entryIds)
      ? saved.entryIds
      : [];
  } catch {
    return []; // Unreadable: the exercise stays at ×2, which its header shows.
  }
}

export const wasFirstSplit = (
  workoutId: Uuid,
  entryId: Uuid,
): Promise<boolean> =>
  inOrder(async () => (await read(workoutId)).includes(entryId));

/** Remembers that a first split turned the exercise to ×2, or forgets it once you pick a count yourself. */
export const saveFirstSplit = (
  workoutId: Uuid,
  entryId: Uuid,
  turned: boolean,
): Promise<void> =>
  inOrder(async () => {
    const before = await read(workoutId);
    if (before.includes(entryId) === turned) return;
    const entryIds = turned
      ? [...before, entryId]
      : before.filter((id) => id !== entryId);
    await Storage.setItem(KEY, JSON.stringify({ workoutId, entryIds }));
  });
