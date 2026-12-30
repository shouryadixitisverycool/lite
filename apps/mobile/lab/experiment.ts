/**
 * One folder in `lab/experiments` is one experiment. Its `index.ts` exports this,
 * and each `a.tsx`, `b.tsx`... beside it exports a version as its default component.
 * "Current" is the app's own screen, so nobody writes that one.
 *
 * Node reads `index.ts` as well as Metro, so it may only import types.
 */
export interface Experiment {
  title: string;
  /** The screen the versions stand in for: its file in `src/app`, without `.tsx`. */
  route: string;
  /** The path to open, for a route with a parameter in it. */
  path?: string;
  /** A few words on each version, like `{ A: "Streak first" }`. */
  about?: Record<string, string>;
  /** Switches of its own. The first value is the default. Read one with `useSwitch`. */
  switches?: Record<string, readonly string[]>;
}
