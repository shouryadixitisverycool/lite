// Pure number pad logic, kept free of React Native so vitest runs it in Node.

/** The number pad's text. `fresh` is true until the first key press after opening. */
export type PadState = { draft: string; fresh: boolean };

/** One key on the number pad. The first digit or point replaces the old value; delete edits it. */
export function padPress({ draft, fresh }: PadState, key: string): PadState {
  if (key === "⌫") return { draft: draft.slice(0, -1), fresh: false };
  const base = fresh ? "" : draft;
  if ((key === "." && base.includes(".")) || base.length >= 7)
    return { draft, fresh };
  return { draft: base + key, fresh: false };
}
