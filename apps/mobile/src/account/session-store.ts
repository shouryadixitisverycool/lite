import { getItemAsync, setItemAsync } from "expo-secure-store";
import Storage from "expo-sqlite/kv-store";
import type { Session } from "./client";

// The whole session sits in the keystore, token included, so nothing about it is in plain storage.
const SESSION_KEY = "session";
const SPLASH_SEEN_KEY = "splashSeen";
const PROFILE_PENDING_KEY = "profilePending";

/** The saved session, or null. A keystore that can't decrypt it (say, after a backup restore) means signing in again. */
export async function loadSession(): Promise<Session | null> {
  try {
    const json = await getItemAsync(SESSION_KEY);
    return json ? (JSON.parse(json) as Session) : null;
  } catch {
    return null;
  }
}

export const saveSession = (session: Session) =>
  setItemAsync(SESSION_KEY, JSON.stringify(session));

export const splashSeen = async () =>
  (await Storage.getItem(SPLASH_SEEN_KEY)) === "1";

export const markSplashSeen = () => Storage.setItem(SPLASH_SEEN_KEY, "1");

/**
 * The user id of a new account whose "About you" answers aren't saved yet, or
 * null. Set before the session is saved, so a launch with both resumes there.
 */
export const profilePendingFor = () => Storage.getItem(PROFILE_PENDING_KEY);

export const markProfilePending = (userId: string) =>
  Storage.setItem(PROFILE_PENDING_KEY, userId);

export const clearProfilePending = () =>
  Storage.removeItem(PROFILE_PENDING_KEY);
