// The preview starts fresh on every load, like its database.
let seen = 0;
export const reactionsSeenAt = async (): Promise<number> => seen;
export const markReactionsSeen = async (ms: number) => {
  seen = ms;
};
let each: ReadonlyMap<string, number> = new Map();
export const reactionsAnswered = async () => each;
export const markReactionsAnswered = async (
  next: ReadonlyMap<string, number>,
) => {
  each = next;
};
