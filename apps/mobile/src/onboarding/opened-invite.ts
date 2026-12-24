import { useEffect, useEffectEvent } from "react";
import {
  BROKEN_SIGNUP_MESSAGE,
  type ParsedSignupInvite,
  parseSignupInvite,
} from "@/friends/invite-link";

/**
 * A sign-up link the phone opened, until a screen takes it. It skips the
 * router: the screens aren't there before you sign in, and the router would
 * keep the code in its history and open the link after you've signed up.
 */
let opened: ParsedSignupInvite | null = null;
const listeners = new Set<() => void>();

export const isSignupLink = (path: string) =>
  /^lite:\/\/join(?:[/?#]|$)/i.test(path);

export function openSignupLink(link: string) {
  const invite = parseSignupInvite(link);
  opened =
    invite.kind === "code"
      ? { kind: "wrong", message: BROKEN_SIGNUP_MESSAGE }
      : invite;
  for (const listener of [...listeners]) listener();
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
