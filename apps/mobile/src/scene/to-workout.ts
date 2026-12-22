/** Where the open workout is: the space, zoomed to the next set. `n` makes each trip new. */
export const toWorkout = () => ({
  pathname: "/" as const,
  params: { at: "set", n: String(Date.now()) },
});
