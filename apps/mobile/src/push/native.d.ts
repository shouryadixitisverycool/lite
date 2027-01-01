import type { FirebaseClientConfig } from "@/account/client";

/** The phone side of push notifications. Platforms without them do nothing. */
export const PushNative: {
  /** False where lite has no push: iOS for now, and an Android build without the module. */
  readonly supported: boolean;
  /** Whether the system lets lite show notifications. */
  isAllowed(): boolean;
  /**
   * Asks for the permission. Opens the system's notification settings instead
   * when it won't ask again. Resolves to whether notifications are allowed now.
   */
  ask(): Promise<boolean>;
  /** This phone's push token in the server's Firebase project. Rejects offline. */
  register(config: FirebaseClientConfig, deviceId: string): Promise<string>;
  /** Forgets this session and its token. Never rejects. */
  unregister(deviceId: string): Promise<void>;
  /**
   * Forgets whichever session this phone last registered, and friends' names.
   * For a launch that finds no account. Never rejects.
   */
  forgetSaved(): Promise<void>;
  /** Friends' names by user ID, for alerts that arrive while the app is closed. */
  setFriends(names: Record<string, string>): void;
  /** Takes away the alerts about you, once you've seen the notification list. */
  clearListed(): void;
  /** While the notification list is in front, new alerts about you stay quiet. */
  setListVisible(visible: boolean): void;
  /** The workout on screen, or null. It gets no alerts while it's there. */
  setVisibleWorkout(id: string | null): void;
};
