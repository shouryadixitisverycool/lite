import { useSyncExternalStore } from "react";
import type { PressHaptic } from "./pressable";

export interface ConfirmOptions {
  /** What will happen, as a question: "Sign out?" */
  title: string;
  /** One short line, only for a consequence the title doesn't say. */
  message?: string;
  /** The button that goes ahead, like "Revoke". */
  confirm: string;
  destructive?: boolean;
  /** `none` when what it does plays its own. */
  haptic?: PressHaptic;
}

export interface Question extends ConfirmOptions {
  id: number;
  answer(yes: boolean): void;
}

let current: Question | null = null;
let asked = 0;
let hosts = 0;
const listeners = new Set<() => void>();

function show(question: Question | null) {
  current = question;
  for (const listener of [...listeners]) listener();
}

/**
 * Asks before doing something hard to undo, in lite's own sheet (`ConfirmHost`).
 * Resolves true only for the button that goes ahead. It's a no when another
 * question is already up, so a second tap can't stack one, and when no screen
 * is there to ask on.
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (current || hosts === 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    const question: Question = {
      ...options,
      id: ++asked,
      // Only the first answer counts.
      answer(yes) {
        if (current !== question) return;
        show(null);
        resolve(yes);
      },
    };
    show(question);
  });
}

/** Says no to the open question, when what it was about has gone or a newer one replaces it. */
export const dropQuestion = () => current?.answer(false);

/** Something can show questions from now on, until the returned function runs. */
export function addQuestionHost(): () => void {
  hosts++;
  return () => {
    hosts--;
    dropQuestion();
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useQuestion = () =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
