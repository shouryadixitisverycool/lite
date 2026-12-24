import { useEffect, useEffectEvent } from "react";
import { Linking } from "react-native";
import {
  type ParsedSignupInvite,
  parseSignupInvite,
} from "@/friends/invite-link";

/**
 * A sign-up link the phone opened, until a screen takes it. It skips the
 * router: the screens aren't there before you sign in, and the router would
 * keep the code in its history and open the link after you've signed up.
 */
let opened: ParsedSignupInvite | null = null;
let linksOpened = 0;
const listeners = new Set<() => void>();

export const isSignupLink = (path: string) =>
  /^lite:\/\/join(?:[/?#]|$)/i.test(path);

export function openSignupLink(link: string) {
  linksOpened++;
  opened = parseSignupInvite(link);
  for (const listener of [...listeners]) listener();
}

/**
 * Reads the link that started the app, without a time limit. Expo Router stops
 * waiting for it after 150 ms on Android, which a first start can take, and
 * then starts at the root. Call this only then, or one link opens twice. A link
 * opened in the meantime is newer, so it wins.
 */
export async function openLateSignupLink() {
  const before = linksOpened;
  const link = await Linking.getInitialURL().catch(() => null);
  if (link && isSignupLink(link) && linksOpened === before)
    openSignupLink(link);
}

/** Calls `take` once for each sign-up link opened. While `ready` is false the link waits. */
export function useOpenedInvite(
  ready: boolean,
  take: (invite: ParsedSignupInvite) => void,
) {
  const onTake = useEffectEvent(take);
  useEffect(() => {
    if (!ready) return;
    const check = () => {
      const invite = opened;
      if (!invite) return;
      opened = null;
      onTake(invite);
    };
    check();
    listeners.add(check);
    return () => {
      listeners.delete(check);
    };
  }, [ready]);
}
