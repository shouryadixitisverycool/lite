// How much buzzes your phones, as one of a few levels. The server only knows the
// single choices, so a level is a name for one set of them.
import type { Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import {
  PUSH_CATEGORIES,
  type PushCategory,
  type PushSettings,
} from "../account/client";
import { inOrder } from "../workout/saved-rest";

type Choices = PushSettings["categories"];

export const FRIENDS_TRAINING = [
  "friendStarted",
  "friendFinished",
  "friendPr",
] as const satisfies readonly PushCategory[];
export const ABOUT_YOU = [
  "reaction",
  "comment",
  "answer",
  "joined",
] as const satisfies readonly PushCategory[];

export const LEVELS = ["everything", "you", "nothing"] as const;
/** `mix` is any set of choices that isn't one of the others. */
export type Level = (typeof LEVELS)[number] | "mix";

const wants = (level: Level, k: PushCategory): boolean =>
  level === "everything" ||
  (level === "you" && ABOUT_YOU.some((about) => about === k));

/** The ones this server has. An older one has fewer. */
export const knownTo = (choices: Choices): readonly PushCategory[] =>
  PUSH_CATEGORIES.filter((k) => k in choices);

export const levelOf = (choices: Choices): Level =>
  LEVELS.find((level) =>
    knownTo(choices).every((k) => (choices[k] === true) === wants(level, k)),
  ) ?? "mix";

/**
 * What to send to get to `level`. It's every choice, not only the ones that look
 * different here: another phone may have changed one. A kind your mix has never
 * heard of is left as it is.
 */
export function choicesFor(
  level: Level,
  choices: Choices,
  mix: Choices | null,
): Choices {
  const next: Choices = {};
  for (const k of knownTo(choices)) {
    const on = level === "mix" ? mix?.[k] : wants(level, k);
    if (on !== undefined) next[k] = on;
  }
  return next;
}

// Your last own mix, so trying a level can't lose it. On this phone only.
const KEY = "push-mix";

let ownerId: Uuid | null = null;
let mix: Choices | null = null;
const listeners = new Set<() => void>();
const show = (next: Choices | null) => {
  mix = next;
  for (const listener of listeners) listener();
};

function parse(json: string | null, owner: Uuid): Choices | null {
  try {
    const saved = JSON.parse(json ?? "null");
    if (saved?.ownerId !== owner || typeof saved.mix !== "object") return null;
    const known = PUSH_CATEGORIES.filter(
      (k) => typeof saved.mix?.[k] === "boolean",
    );
    return known.length > 0
      ? Object.fromEntries(known.map((k) => [k, saved.mix[k]]))
      : null;
  } catch {
    return null;
  }
}

/** Call before the choices can open. Another account's mix isn't yours. */
export async function loadMix(owner: Uuid): Promise<void> {
  const json = await inOrder(() => Storage.getItem(KEY)).catch(() => null);
  ownerId = owner;
  show(parse(json, owner));
}

/** Remembers what the server has, if it's a mix. */
export function keepMix(owner: Uuid, choices: Choices): void {
  // A save can end after someone else signed in.
  if (owner !== ownerId || levelOf(choices) !== "mix") return;
  show(choices);
  const json = JSON.stringify({ ownerId, mix: choices });
  void inOrder(() => Storage.setItem(KEY, json)).catch((e: unknown) =>
    console.warn("Couldn't save your mix", e),
  );
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

export const useMix = (): Choices | null =>
  useSyncExternalStore(subscribe, () => mix);
