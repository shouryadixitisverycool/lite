import { useRouter } from "expo-router";
import { useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Share,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { createFriendInvite, createServerInvite } from "@/friends/client";
import { parseFriendInviteInput } from "@/friends/invite-link";
import { expiresLabel } from "@/friends/logic";
import { Detents, Fault, Field, Pad, Screen } from "@/iron/kit";
import { tagNode } from "@/iron/tag-hero";
import { useStage } from "@/iron/use-stage";
import { useMounted } from "@/settings/hooks";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

type Mode = "friend" | "server" | "have";
type Made =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; message: string }
  | { kind: "ready"; text: string; expiresAt: string };

/** The least room the tag gets. */
const HERO = 268;

/**
 * An invite is a tag for the friend's key ring. Stamp a link for someone on
 * this server, stamp a sign-up code for someone new, or read in one you got.
 */
export default function AddFriendScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>("friend");
  const [made, setMade] = useState<{ friend: Made; server: Made }>({
    friend: { kind: "idle" },
    server: { kind: "idle" },
  });
  const [turn, setTurn] = useState(0);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, not the busy state: two submits in one frame both see busy false.
  const sending = useRef(false);
  const mounted = useMounted();
  const [fault, setFault] = useState<string | null>(null);
  const host = serverHost(app.session.serverUrl);
  const tag = Math.min(width - 56, 340);
  const hero = Math.max(HERO, height * 0.5);
  const nodes = useMemo(
    () => [
      tagNode({
        x: width / 2,
        y: top + 52 + hero * 0.46,
        width: tag,
        turn: turn + (mode === "have" ? 0.5 : 0),
      }),
    ],
    [width, top, tag, turn, mode, hero],
  );
  useStage(nodes);

  const now = mode === "have" ? null : made[mode];
  const stamp = async () => {
    if (mode === "have" || made[mode].kind === "busy") return;
    const kind = mode;
    const put = (m: Made) => setMade((s) => ({ ...s, [kind]: m }));
    put({ kind: "busy" });
    const done = (text: string, expiresAt: string) => {
      put({ kind: "ready", text, expiresAt });
      setTurn((t) => t + 1);
      Haptic.plateOn(0.6);
    };
    if (kind === "friend") {
      const r = await createFriendInvite({ session: app.session });
      if (r.ok) done(r.invite.url, r.invite.expiresAt);
      else put({ kind: "error", message: r.message });
    } else {
      const r = await createServerInvite({ session: app.session });
      if (r.ok) done(r.code, r.expiresAt);
      else put({ kind: "error", message: r.message });
    }
  };
  const share = () => {
    if (now?.kind !== "ready") return;
    void Share.share(
      mode === "friend"
        ? { message: `Add me as a friend on lite: ${now.text}`, url: now.text }
        : {
            message: `Join me on lite. Sign up on ${app.session.serverUrl} with the invite code ${now.text} and we'll be friends.`,
          },
    ).catch(() => {});
  };
  const accept = () => {
    // The keyboard's Go key calls this too, and it ignores the pad's busy state.
    if (sending.current) return;
    const parsed = parseFriendInviteInput(input, app.session.serverUrl);
    if (!parsed.ok) return setFault(parsed.message);
    sending.current = true;
    setBusy(true);
    void acceptInvite(app, parsed.token).then((r) => {
      sending.current = false;
      // They went somewhere else while it was sending. Leave them there.
      if (!mounted.current) return;
      setBusy(false);
      if (!r.ok) return setFault(r.message);
      setInput("");
      Haptic.bell();
      router.dismissTo({
        pathname: "/friends",
        params: { added: r.friend.displayName },
      });
    });
  };

  return (
    <Screen title="Add friend" onBack="auto">
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={[styles.hero, { height: hero }]}>
          {now && (
            <View style={[styles.face, { width: tag * 0.86 }]}>
              <Text
                style={styles.stamped}
                selectable={now.kind === "ready" && mode === "server"}
                numberOfLines={1}
                adjustsFontSizeToFit
                accessibilityLabel={
                  now.kind === "ready" && mode === "server"
                    ? `Sign-up code ${now.text}`
                    : host
                }
              >
                {now.kind === "ready" && mode === "server" ? now.text : host}
              </Text>
              {now.kind === "ready" && mode === "friend" && (
                // The whole link, so a long press can copy it.
                <Text
                  style={styles.link}
                  selectable
                  numberOfLines={3}
                  accessibilityLabel="Invite link"
                >
                  {now.text}
                </Text>
              )}
              <Text style={styles.expires}>
                {now.kind === "ready"
                  ? expiresLabel(now.expiresAt, Date.now())
                  : mode === "friend"
                    ? "They have an account"
                    : "They're new here"}
              </Text>
            </View>
          )}
        </View>
        <View style={styles.flex} />
        <View style={styles.body}>
          <Detents
            label="Invite"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setFault(null);
            }}
            options={[
              { value: "friend", label: "Invite a friend", glyph: "link" },
              { value: "server", label: "Invite someone new", glyph: "plus" },
              { value: "have", label: "Have an invite?", glyph: "inbox" },
            ]}
          />
          {mode === "have" ? (
            <>
              <Field
                label="Invite link or code"
                value={input}
                invalid={fault !== null}
                onChangeText={(t) => {
                  setInput(t);
                  setFault(null);
                }}
                onClear={() => setInput("")}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={accept}
              />
              {fault && <Fault>{fault}</Fault>}
            </>
          ) : (
            now?.kind === "error" && <Fault>{now.message}</Fault>
          )}
        </View>
        <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
          {mode === "have" ? (
            <Pad
              style={styles.flex}
              kind="iron"
              tall
              glyph="check"
              accessibilityLabel="Accept invite"
              busy={busy}
              disabled={input.trim() === ""}
              onPress={accept}
            />
          ) : now?.kind === "ready" ? (
            <>
              <Pad
                tall
                glyph="sync"
                accessibilityLabel={mode === "friend" ? "New link" : "New code"}
                onPress={() => void stamp()}
              />
              <Pad
                style={styles.flex}
                kind="iron"
                tall
                glyph="share"
                accessibilityLabel={
                  mode === "friend" ? "Share link" : "Share code"
                }
                onPress={share}
              />
            </>
          ) : (
            <Pad
              style={styles.flex}
              kind="iron"
              tall
              label="Stamp"
              accessibilityLabel={
                mode === "friend" ? "Create invite link" : "Create sign-up code"
              }
              busy={now?.kind === "busy"}
              onPress={() => void stamp()}
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const useStyles = themedStyles(() => ({
  flex: { flex: 1 },
  // The tag hangs here, on the stage behind. The words sit on its face.
  hero: { flexShrink: 1, alignItems: "center", justifyContent: "center" },
  face: { alignItems: "center", gap: 4, paddingBottom: 14 },
  // White in both themes: it's stamped into blue enamel.
  stamped: {
    color: "#F1EFEA",
    fontSize: 34,
    lineHeight: 38,
    fontWeight: "800",
    textAlign: "center",
  },
  link: {
    color: "#F1EFEA",
    fontSize: 16,
    lineHeight: 18,
    textAlign: "center",
  },
  expires: { color: "#DCE4F0", fontSize: 18 },
  body: { paddingHorizontal: 20, gap: 14 },
  bar: { flexDirection: "row", gap: 10, paddingHorizontal: 14, paddingTop: 14 },
}));
