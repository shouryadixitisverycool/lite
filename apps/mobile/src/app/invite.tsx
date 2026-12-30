import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost, useInviter } from "@/friends/actions";
import { parseInviteParams } from "@/friends/invite-link";
import { PairStage } from "@/friends/pair-stage";
import { glWorks, useGlWorks } from "@/stage/gl-support";
import { Button } from "@/ui/button";
import { ScreenTitle } from "@/ui/screen-title";
import { Text, themedStyles } from "@/ui/theme";

/**
 * Opens from a friend invite link, `lite://invite?server=<origin>&token=<token>`.
 * Expo Router maps the `invite` host to this route because app.json sets
 * `"scheme": "lite"`. Accepting shows the two of you meeting, or goes to the
 * friends screen on a phone without 3D.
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
  const works = useGlWorks();
  // There's more room once you've accepted, but a new size would start the 3D
  // view over in the middle of the high five.
  const [stageHeight, setStageHeight] = useState(0);
  const [met, setMet] = useState<typeof inviter>(null);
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
      // 3D can fail while the answer is on its way.
      if (glWorks()) return setMet(r.friend);
      router.dismissTo({
        pathname: "/friends",
        params: { added: r.friend.userId, addedName: r.friend.displayName },
      });
    });
  };

  return (
    <View style={[styles.screen, { paddingBottom: 16 + insets.bottom }]}>
      <ScreenTitle title="Friend invite" />
      {parsed.ok ? (
        <>
          <View style={styles.top}>
            <View
              testID="invite-stage"
              style={[
                styles.stage,
                works && met && stageHeight > 0 && { height: stageHeight },
              ]}
              onLayout={(e) => {
                if (!met) setStageHeight(e.nativeEvent.layout.height);
              }}
            >
              <PairStage
                them={(met ?? inviter)?.userId ?? null}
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
              onPress={toFriends}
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
  screen: { flex: 1, padding: 16, gap: 8, backgroundColor: c.background },
  // Pushes the buttons to the bottom, in thumb reach like Start workout on home.
  top: { flex: 1, gap: 8 },
  // Edge to edge, so a long shadow runs off the screen.
  stage: { marginHorizontal: -16, marginTop: -16, flexShrink: 1 },
  error: { color: c.error },
}));
