// Whether the number in the deck is help or added weight. It follows the stored weight's sign,
// and what you picked holds while there's no weight to go by.
import { useState } from "react";
import { Haptic } from "@/ui/haptic";
import { helpFrom, isAssisted, signed } from "./help";

export interface Help {
  /** The number is help. */
  on: boolean;
  /** Switches it, and saves `shownG` the other way round. Null while a number is typed, which saves it later. */
  flip(shownG: number | null): void;
  /** Back to what's stored, after a typed number was dropped. */
  reset(): void;
}

/** Null for an exercise nothing can help with. */
export function useHelp(o: {
  /** The set or side in the deck. */
  id: string | null;
  kind: string | null;
  /** Stored, or its hint. */
  grams: number | null;
  /** Saves the other sign. False if it couldn't. */
  save(grams: number): Promise<boolean>;
}): Help | null {
  const { id, grams } = o;
  const start = (before: boolean) => ({
    id,
    grams,
    on: helpFrom(grams, before),
    saving: false,
  });
  const [state, setState] = useState(() => start(true));
  let now = state;
  if (state.id !== id) now = start(true);
  // Plates that were still moving save first, with the old sign. That one doesn't count.
  else if (state.grams !== grams)
    now = state.saving ? { ...state, grams } : start(state.on);
  if (now !== state) setState(now);
  if (!isAssisted(o.kind)) return null;
  const reset = () =>
    setState((s) =>
      s.id === id ? { ...s, on: helpFrom(s.grams, s.on), saving: false } : s,
    );
  return {
    on: now.on,
    reset,
    flip: (shownG) => {
      if (now.saving) return;
      Haptic.tick();
      const on = !now.on;
      const size = Math.abs(shownG ?? 0);
      setState({ ...now, on, saving: size > 0 });
      if (size === 0) return;
      void o
        .save(signed(size, on))
        .then((saved) =>
          saved
            ? setState((s) => (s.id === id ? { ...s, saving: false } : s))
            : reset(),
        );
    },
  };
}
