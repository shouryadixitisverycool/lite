/**
 * One folder in `lab/experiments` is one experiment. Its `index.ts` exports this,
 * and each `a.tsx`, `b.tsx`... beside it exports a version as its default component.
 * "Current" is the app's own screen, so nobody writes that one.
 *
 * A folder with only an `index.ts` shows a change you made to the screen itself. The lab puts it next to how the
 * screen was before, as "Before" and "After".
 *
 * Node reads `index.ts` as well as Metro, so it may only import types.
 */
export interface Experiment {
  /** What the user is looking at, like "Home". */
  title: string;
  /** What's new in it, in a few plain words. The lab shows this instead of a branch name. */
  whatsNew?: string;
  /** For a pick the user made without the lab's button, like in a chat. It leaves the list, as other picks do. */
  picked?: true;
  /** The screen the versions stand in for: its file in `src/app`, without `.tsx`. */
  route: string;
  /** The path to open, for a route with a parameter in it. */
  path?: string;
  /** For a change: the branch or commit to compare with. The default is `origin/main`. */
  before?: string;
  /**
   * For a menu: the spoken label of the button that opens it, or how it starts. Give a list to press one after
   * another. The lab presses them on "Current", "Before" and "After".
   */
  opens?: string | readonly string[];
  /** Press them on the versions too, for ones that don't open their menu themselves. */
  opensAll?: boolean;
  /** A few words on each version, like `{ A: "Streak first" }`. */
  about?: Record<string, string>;
  /** Switches of its own. The first value is the default. Read one with `useSwitch`. */
  switches?: Record<string, readonly string[]>;
}
