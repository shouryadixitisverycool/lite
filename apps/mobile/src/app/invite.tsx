import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PairStage } from "@/crew/pair-stage";
import { useCrew } from "@/crew/use-crew";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost, useInviter } from "@/friends/actions";
import { parseInviteParams } from "@/friends/invite-link";
import { Button } from "@/ui/button";
import { Text, themedStyles } from "@/ui/theme";

/**
 * Opens from a friend invite link, `lite://invite?server=<origin>&token=<token>`.
 * Expo Router maps the `invite` host to this route because app.json sets
 * `"scheme": "lite"`. Accepting shows the two of you meeting, then Friends.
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
  const inviter = useInviter(parsed.ok ? parsed.token : null);
  const crew = useCrew();
  const [met, setMet] = useState<{
    userId: string;
    displayName: string;
  } | null>(null);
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
  const insets = useSafeAreaInsets();
  // dismissTo pops back to a friends screen already on the stack (or replaces
  // this one), so a link opened over the add-friend modal doesn't leave the
  // modal and a stale friends screen underneath.
  const toFriends = () => router.dismissTo("/friends");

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
      setMet(r.friend);
    });
  };

  const them = met ?? inviter;

  return (
    <View style={[styles.screen, { paddingBottom: 16 + insets.bottom }]}>
      <Stack.Screen options={{ title: "Friend invite" }} />
      {parsed.ok ? (
        <>
          <View style={styles.top}>
            <View style={styles.stage}>
              <PairStage
                crew={crew}
                them={them ? crew.personOf(them.userId) : null}
                there={them !== null}
                met={met !== null}
                height={380}
              />
            </View>
            <Text role="title" accessibilityLiveRegion="polite">
              {met
                ? `You and ${met.displayName} are now friends`
                : inviter
                  ? `${inviter.displayName} wants to be friends`
                  : "Accept friend invite?"}
            </Text>
            {!met && <Text role="small">{host}</Text>}
            {error && (
              <Text style={styles.error} accessibilityRole="alert">
                {error}
              </Text>
            )}
          </View>
          {met ? (
            <Button
              haptic="none"
              label="Go to friends"
              kind="primary"
              onPress={() =>
                router.dismissTo({
                  pathname: "/friends",
                  params: { added: met.userId, addedName: met.displayName },
                })
              }
            />
          ) : (
            <>
              <Button
                label="Accept invite"
                kind="primary"
                busy={busy}
                onPress={accept}
              />
              <Button
                haptic="none"
                label="Not now"
                kind="plain"
                disabled={busy}
                onPress={toFriends}
              />
            </>
          )}
        </>
      ) : (
        <>
          <View style={styles.top}>
            <Text role="title">
              {parsed.reason === "different_server"
                ? "Invite for another server"
                : "This invite link doesn't work"}
            </Text>
            <Text style={styles.error} accessibilityRole="alert">
              {parsed.message}
            </Text>
            {parsed.reason === "different_server" && (
              <Text role="small">
                You're signed in to {host}. Friends need accounts on the same
                server.
              </Text>
            )}
          </View>
          <Button haptic="none" label="Go to friends" onPress={toFriends} />
        </>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  // Edge to edge, so a long shadow runs off the screen.
  stage: { marginHorizontal: -16, alignSelf: "stretch" },
  screen: { flex: 1, padding: 16, gap: 8, backgroundColor: c.background },
  // Pushes the buttons to the bottom, in thumb reach like Start workout on home.
  top: { flex: 1, gap: 8 },
  error: { color: c.error },
}));
