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
/** The kinds there were at your last change, so a later one is new. */
let seen: readonly string[] = [];
/** A mix from a tap the server hasn't answered yet. */
let tried: Choices | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

type Saved = { mix: Choices; seen: readonly string[] };

function parse(json: string | null, owner: Uuid): Saved | null {
  try {
    const saved = JSON.parse(json ?? "null");
    if (saved?.ownerId !== owner || typeof saved.mix !== "object") return null;
    const known = PUSH_CATEGORIES.filter(
      (k) => typeof saved.mix?.[k] === "boolean",
    );
    if (known.length === 0) return null;
    return {
      mix: Object.fromEntries(known.map((k) => [k, saved.mix[k]])),
      seen: Array.isArray(saved.seen) ? saved.seen : known,
    };
  } catch {
    return null;
  }
}

/** Call before the choices can open. Another account's mix isn't yours. */
export async function loadMix(owner: Uuid): Promise<void> {
  const json = await inOrder(() => Storage.getItem(KEY)).catch(() => null);
  ownerId = owner;
  const saved = parse(json, owner);
  mix = saved?.mix ?? null;
  seen = saved?.seen ?? [];
  tried = null;
  tell();
}

/** Has your mix ready from the tap on. Call what it returns once the server answered. */
export function tryMix(owner: Uuid, choices: Choices): () => void {
  if (owner !== ownerId || levelOf(choices) !== "mix") return () => {};
  tried = choices;
  tell();
  return () => {
    // A later tap may have made another one.
    if (tried !== choices) return;
    tried = null;
    tell();
  };
}

/**
 * Remembers what the server had when you opened the choices. New kinds start on,
 * so a level can look like a mix after an update. That one mustn't replace yours.
 * A new one that's off was somebody's choice.
 */
export function foundMix(owner: Uuid, choices: Choices): void {
  const isNew = (k: PushCategory) => mix !== null && !seen.includes(k);
  const known = knownTo(choices);
  const before = Object.fromEntries(
    known.filter((k) => !isNew(k)).map((k) => [k, choices[k]]),
  );
  if (levelOf(before) === "mix" || known.some((k) => isNew(k) && !choices[k]))
    keepMix(owner, choices);
}

/** Remembers what the server has after your change, if it's a mix. */
export function keepMix(owner: Uuid, choices: Choices): void {
  // A save can end after someone else signed in.
  if (owner !== ownerId) return;
  const known = knownTo(choices);
  if (levelOf(choices) === "mix") {
    mix = Object.fromEntries(known.map((k) => [k, choices[k]]));
    tell();
  }
  // Without a mix of your own there's nothing to keep, and another account's stays.
  if (!mix) return;
  seen = known;
  const json = JSON.stringify({ ownerId, mix, seen });
  void inOrder(() => Storage.setItem(KEY, json)).catch((e: unknown) =>
    console.warn("Couldn't save your mix", e),
  );
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

export const useMix = (): Choices | null =>
  useSyncExternalStore(subscribe, () => tried ?? mix);
