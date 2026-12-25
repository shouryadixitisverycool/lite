import type { Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { inOrder } from "../workout/saved-rest";

// On this phone only. A closed offer never comes back, and the exercise's own button stays.
const key = (ownerId: Uuid, exerciseId: Uuid) =>
  `old-help-closed:${ownerId}:${exerciseId}`;

export const isOldHelpClosed = (
  ownerId: Uuid,
  exerciseId: Uuid,
): Promise<boolean> =>
  inOrder(
    async () => (await Storage.getItem(key(ownerId, exerciseId))) !== null,
  )
    // Unreadable: no offer, so it can't nag.
    .catch(() => true);

export const closeOldHelp = (ownerId: Uuid, exerciseId: Uuid): Promise<void> =>
  inOrder(() => Storage.setItem(key(ownerId, exerciseId), "1"));
