import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { parseInviteParams } from "@/friends/invite-link";
import { Key } from "@/space/key";
import { Blank, Fault, Page } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/**
 * Opens from a friend invite link, `lite://invite?server=<origin>&token=<token>`.
 * Expo Router maps the `invite` host to this route because app.json sets
 * `"scheme": "lite"`. Accepting goes to the friends screen.
 */
export default function InviteScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const params = useLocalSearchParams<{ server?: string; token?: string }>();
  const parsed = useMemo(
    () => parseInviteParams(params, app.session.serverUrl),
    [params, app.session.serverUrl],
  );
  const [busy, setBusy] = useState(false);
  // A ref, not the busy state: two taps in one frame both see busy false.
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // Leaving mid-request must not drag you to friends from wherever you went.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const host = serverHost(app.session.serverUrl);
  const accept = () => {
    if (!parsed.ok || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    void acceptInvite(app, parsed.token).then((r) => {
      sending.current = false;
      if (!mounted.current) return;
      setBusy(false);
      if (!r.ok) return setError(r.message);
      Haptic.success();
      router.dismissTo({
        pathname: "/",
        params: { at: "us", added: r.friend.displayName, n: Date.now() },
      });
    });
  };

  if (!parsed.ok)
    return (
      <Page>
        <Blank glyph="link" alert text={parsed.message}>
          {parsed.reason === "different_server" ? (
            <Text style={styles.host}>You're on {host}</Text>
          ) : null}
        </Blank>
      </Page>
    );
  return (
    <Page
      footer={
        <Key
          glyph="check"
          tone="ink"
          size={72}
          style={{ width: 140 }}
          busy={busy}
          onPress={accept}
          a11y="Accept invite"
        />
      }
    >
      <Blank glyph="person" text="Train together?">
        <Text style={styles.host}>You'll see each other's workouts</Text>
        {error ? <Fault text={error} /> : null}
      </Blank>
    </Page>
  );
}

const useStyles = themedStyles((c) => ({
  host: {
    fontSize: 19,
    color: c.muted,
    fontWeight: "600",
    textAlign: "center",
  },
}));
