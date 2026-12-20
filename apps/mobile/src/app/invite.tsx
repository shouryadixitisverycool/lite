import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost, useInviterName } from "@/friends/actions";
import { Button, Card } from "@/friends/components";
import { parseInviteParams } from "@/friends/invite-link";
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
  const inviter = useInviterName(parsed.ok ? parsed.token : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = serverHost(app.session.serverUrl);
  const toFriends = () => router.replace("/friends");

  const accept = () => {
    if (!parsed.ok) return;
    setBusy(true);
    setError(null);
    void acceptInvite(app, parsed.token).then((r) => {
      setBusy(false);
      if (!r.ok) return setError(r.message);
      router.replace({
        pathname: "/friends",
        params: { added: r.friend.displayName },
      });
    });
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: "Friend invite" }} />
      <Card>
        {parsed.ok ? (
          <>
            <Text style={styles.title}>
              {inviter
                ? `${inviter} invited you to be friends`
                : "Accept friend invite?"}
            </Text>
            <Text style={styles.body}>
              You'll see each other's workouts on {host}, follow along when
              either of you trains, and react to PRs.
            </Text>
            {error && (
              <Text style={styles.error} accessibilityRole="alert">
                {error}
              </Text>
            )}
            <View style={styles.actions}>
              <Button
                label="Accept invite"
                kind="primary"
                busy={busy}
                onPress={accept}
              />
              <Button label="Not now" kind="plain" onPress={toFriends} />
            </View>
          </>
        ) : (
          <>
            <Text style={styles.title}>
              {parsed.reason === "different_server"
                ? "Invite for another server"
                : "This invite link doesn't work"}
            </Text>
            <Text style={styles.error} accessibilityRole="alert">
              {parsed.message}
            </Text>
            {parsed.reason === "different_server" && (
              <Text style={styles.body}>
                You're signed in to {host}. Friends need accounts on the same
                server.
              </Text>
            )}
            <View style={styles.actions}>
              <Button
                label="Go to friends"
                kind="secondary"
                onPress={toFriends}
              />
            </View>
          </>
        )}
      </Card>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12 },
  title: { fontSize: 20, fontWeight: "700" },
  body: { fontSize: 15, color: c.muted },
  error: { color: c.error, fontSize: 15 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
}));
