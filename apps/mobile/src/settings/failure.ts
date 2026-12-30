import { notify } from "./confirm";

/** For a write in one store transaction, which rolls back when it fails. */
export const NOTHING_CHANGED = "Nothing changed. Try again.";

/** For a read that runs again each time its screen opens or comes back. */
export const COME_BACK = "Leave this screen and come back to try again.";

/** For a setting that's already in use but wasn't saved. */
export const UNSAVED_SETTING = "It may switch back when you restart lite.";

/**
 * Says what failed. The raw error goes to the log, never on the screen. Handle
 * errors with a known reason before this. Leave `message` out when the title
 * says enough, and keep names and workout data out of `title`, which is logged.
 */
export function notifyFailure(title: string, e: unknown, message?: string) {
  console.warn(title, e);
  notify(title, message);
}
