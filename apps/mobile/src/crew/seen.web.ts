// The preview starts fresh on every load, like its database.
let seen = 0;
export const reactionsSeenAt = async (): Promise<number> => seen;
export const markReactionsSeen = async (ms: number) => {
  seen = ms;
};
