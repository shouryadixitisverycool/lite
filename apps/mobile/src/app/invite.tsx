import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { parseInviteParams } from "@/friends/invite-link";
import { Fault, Pad, Screen } from "@/iron/kit";
import { tagNode } from "@/iron/tag-hero";
import { useStage } from "@/iron/use-stage";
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
      Haptic.bell();
      router.dismissTo({
        pathname: "/friends",
        params: { added: r.friend.displayName },
      });
    });
  };

  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const tag = Math.min(width - 56, 340);
  const hero = height * 0.5;
  const nodes = useMemo(
    () => [
      tagNode({ x: width / 2, y: top + 52 + hero * 0.5, width: tag, turn: 0 }),
    ],
    [width, top, tag, hero],
  );
  useStage(nodes);

  return (
    <Screen onBack={toFriends}>
      <View style={[styles.hero, { height: hero }]}>
        <Text
          style={[styles.stamped, { width: tag * 0.86 }]}
          numberOfLines={2}
          adjustsFontSizeToFit
          accessibilityRole="header"
        >
          {parsed.ok
            ? host
            : parsed.reason === "different_server"
              ? "Another server"
              : "Broken link"}
        </Text>
      </View>
      <View style={styles.body}>
        {parsed.ok ? (
          <Text style={styles.title}>Be friends?</Text>
        ) : (
          // The tag already says it. This is the whole sentence, for screen readers.
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLabel={parsed.message}
          />
        )}
        {error && <Fault>{error}</Fault>}
      </View>
      <View style={styles.flex} />
      <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
        <Pad
          style={parsed.ok ? undefined : styles.flex}
          tall
          glyph="close"
          accessibilityLabel="Not now"
          disabled={busy}
          onPress={toFriends}
        />
        {parsed.ok && (
          <Pad
            style={styles.flex}
            kind="iron"
            tall
            glyph="check"
            accessibilityLabel="Accept invite"
            busy={busy}
            onPress={accept}
          />
        )}
      </View>
    </Screen>
  );
}

const useStyles = themedStyles(() => ({
  flex: { flex: 1 },
  // The tag hangs here, on the stage behind.
  hero: { alignItems: "center", justifyContent: "center" },
  // White in both themes: it's stamped into blue enamel.
  stamped: {
    color: "#F1EFEA",
    fontSize: 36,
    lineHeight: 40,
    fontWeight: "800",
    textAlign: "center",
  },
  body: { paddingHorizontal: 20, gap: 14 },
  title: { fontSize: 44, lineHeight: 48, fontWeight: "800" },
  bar: { flexDirection: "row", gap: 10, paddingHorizontal: 14 },
}));
