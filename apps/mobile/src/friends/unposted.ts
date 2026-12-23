import type { Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { inOrder } from "../workout/saved-rest";

/** A comment of yours the server refused. Core has already deleted its copy, so this is the only one. */
export interface UnpostedComment {
  id: Uuid;
  workoutId: Uuid;
  text: string;
}

// On this phone only, until you dismiss it.
const KEY = "unposted-comments";

let ownerId: Uuid | null = null;
let items: readonly UnpostedComment[] = [];
const listeners = new Set<() => void>();

function show(next: readonly UnpostedComment[]) {
  items = next;
  for (const listener of listeners) listener();
}

function save(next: readonly UnpostedComment[]): void {
  show(next);
  const json = JSON.stringify({ ownerId, items: next });
  void inOrder(() =>
    next.length > 0 ? Storage.setItem(KEY, json) : Storage.removeItem(KEY),
  ).catch(() => {});
}

/** Call before sync starts, so a comment refused in the first cycle joins the saved ones. Another account's are dropped. */
export async function loadUnposted(owner: Uuid): Promise<void> {
  const json = await inOrder(() => Storage.getItem(KEY)).catch(() => null);
  let saved: { ownerId?: unknown; items?: unknown } | null = null;
  try {
    saved = JSON.parse(json ?? "null");
  } catch {}
  ownerId = owner;
  if (saved?.ownerId === owner && Array.isArray(saved.items)) show(saved.items);
  else if (json === null) show([]);
  else save([]);
}

export const keepUnposted = (comment: UnpostedComment): void =>
  save([...items, comment]);

export const dismissUnposted = (id: Uuid): void =>
  save(items.filter((c) => c.id !== id));

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Your refused comments, oldest first. */
export const useUnposted = (): readonly UnpostedComment[] =>
  useSyncExternalStore(subscribe, () => items);
