import type { LocalDataOwner } from "@/data/account-switch";
import type { Session } from "./client";

const PREFIX = "lite:";
const SESSION_KEY = "session";
const SPLASH_SEEN_KEY = "splashSeen";
const PROFILE_PENDING_KEY = "profilePending";
const LOCAL_DATA_OWNER_KEY = "localDataOwner";
const USED_INVITE_KEY = "usedInvite";

// Tracks writes and removals (as null) in this page session so reads stay
// consistent even if localStorage allows reads but throws on writes/removals.
const memory = new Map<string, string | null>();

function readItem(key: string): string | null {
  if (memory.has(key)) return memory.get(key) ?? null;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(PREFIX + key);
    }
  } catch {
    // Private browsing or blocked storage falls back to memory.
  }
  return null;
}

function writeItem(key: string, value: string): void {
  memory.set(key, value);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(PREFIX + key, value);
    }
  } catch {
    // Keep the in-memory copy when localStorage is unavailable or full.
  }
}

function removeItem(key: string): void {
  memory.set(key, null);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(PREFIX + key);
    }
  } catch {
    // Ignore storage errors on cleanup.
  }
}

export async function loadSession(): Promise<Session | null> {
  try {
    const json = readItem(SESSION_KEY);
    return json ? (JSON.parse(json) as Session) : null;
  } catch {
    return null;
  }
}

export async function saveSession(session: Session): Promise<void> {
  writeItem(SESSION_KEY, JSON.stringify(session));
}

export async function clearSession(): Promise<void> {
  removeItem(SESSION_KEY);
}

export async function splashSeen(): Promise<boolean> {
  return readItem(SPLASH_SEEN_KEY) === "1";
}

export async function markSplashSeen(): Promise<void> {
  writeItem(SPLASH_SEEN_KEY, "1");
}

export async function profilePendingFor(): Promise<string | null> {
  return readItem(PROFILE_PENDING_KEY);
}

export async function markProfilePending(userId: string): Promise<void> {
  writeItem(PROFILE_PENDING_KEY, userId);
}

export async function clearProfilePending(): Promise<void> {
  removeItem(PROFILE_PENDING_KEY);
}

export async function localDataOwner(): Promise<LocalDataOwner | null> {
  const json = readItem(LOCAL_DATA_OWNER_KEY);
  try {
    return json ? (JSON.parse(json) as LocalDataOwner) : null;
  } catch {
    return null;
  }
}

export async function setLocalDataOwner(owner: LocalDataOwner): Promise<void> {
  writeItem(LOCAL_DATA_OWNER_KEY, JSON.stringify(owner));
}

export async function usedInvite(): Promise<string | null> {
  return readItem(USED_INVITE_KEY);
}

export async function markInviteUsed(code: string): Promise<void> {
  writeItem(USED_INVITE_KEY, code);
}
