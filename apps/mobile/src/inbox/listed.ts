// Which extra kinds the notification list leaves out. On this phone only.
import type { InboxKind } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { inOrder } from "@/workout/saved-rest";

/** The ones you can turn off. What others do for you always shows. */
export const OPTIONAL_KINDS = [
  "friendPr",
  "yourPr",
  "month",
] as const satisfies readonly InboxKind[];
export type OptionalKind = (typeof OPTIONAL_KINDS)[number];

const KEY = "inbox-left-out";
let leftOut: ReadonlySet<InboxKind> = new Set();
const listeners = new Set<() => void>();
const show = (next: ReadonlySet<InboxKind>) => {
  leftOut = next;
  for (const listener of listeners) listener();
};

/** Call before the list can open, so nothing in it goes away after the first frame. */
export const loadLeftOut = (): Promise<void> =>
  inOrder(async () => {
    const saved: unknown = await Storage.getItem(KEY)
      .then((json) => JSON.parse(json ?? "[]"))
      .catch(() => []);
    show(
      new Set(
        OPTIONAL_KINDS.filter((k) => Array.isArray(saved) && saved.includes(k)),
      ),
    );
  });

export function setListed(kind: OptionalKind, on: boolean): void {
  const next = new Set(leftOut);
  if (on) next.delete(kind);
  else next.add(kind);
  show(next);
  inOrder(() => Storage.setItem(KEY, JSON.stringify([...next]))).catch(
    (e: unknown) => console.warn("Couldn't save the notification list", e),
  );
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

export const useLeftOut = (): ReadonlySet<InboxKind> =>
  useSyncExternalStore(subscribe, () => leftOut);
