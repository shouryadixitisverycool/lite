import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import Storage from "expo-sqlite/kv-store";
import type { LocalDataOwner } from "@/data/account-switch";
import type { Session } from "./client";

// The whole session sits in the keystore, token included, so nothing about it is in plain storage.
const SESSION_KEY = "session";
const SPLASH_SEEN_KEY = "splashSeen";
const PROFILE_PENDING_KEY = "profilePending";
const LOCAL_DATA_OWNER_KEY = "localDataOwner";
const USED_INVITE_KEY = "usedInvite";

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

/** Forgets the token after the server rejected it. lite.db and its outbox stay. */
export const clearSession = () => deleteItemAsync(SESSION_KEY);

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

/** Whose rows lite.db holds, or null before anyone signed in on this install. */
export async function localDataOwner(): Promise<LocalDataOwner | null> {
  const json = await Storage.getItem(LOCAL_DATA_OWNER_KEY);
  try {
    return json ? (JSON.parse(json) as LocalDataOwner) : null;
  } catch {
    return null;
  }
}

export const setLocalDataOwner = (owner: LocalDataOwner) =>
  Storage.setItem(LOCAL_DATA_OWNER_KEY, JSON.stringify(owner));

/**
 * The sign-up code this phone last made an account with. Android can hand the
 * app its old link again when it restarts, and that one needs no answer.
 */
export const usedInvite = () => Storage.getItem(USED_INVITE_KEY);

export const markInviteUsed = (code: string) =>
  Storage.setItem(USED_INVITE_KEY, code);
