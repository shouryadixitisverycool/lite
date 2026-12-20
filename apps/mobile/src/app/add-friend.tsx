import { Stack, useRouter } from "expo-router";
import { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Share,
  TextInput,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { createFriendInvite, createServerInvite } from "@/friends/client";
import { Button, Card } from "@/friends/components";
import { parseFriendInviteInput } from "@/friends/invite-link";
import { expiresLabel } from "@/friends/logic";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";

type Created<T> =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; message: string }
  | ({ kind: "ready" } & T);

/** Opened from the friends screen header. Invite a friend, invite someone to the server, or accept an invite. */
export default function AddFriendScreen() {
  const styles = useStyles();
  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
      >
        <Stack.Screen
          options={{ title: "Add friend", headerRight: renderDoneButton }}
        />
        <FriendInviteCard />
        <ServerInviteCard />
        <AcceptCard />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// headerRight gets a render function, so DoneButton's hooks run in its own element (see index.tsx).
const renderDoneButton = () => <DoneButton />;

function DoneButton() {
  const styles = useStyles();
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.back()}
      accessibilityRole="button"
      hitSlop={8}
    >
      <Text style={styles.headerAction}>Done</Text>
    </Pressable>
  );
}

function FriendInviteCard() {
  const styles = useStyles();
  const app = useAppStore();
  const [state, setState] = useState<
    Created<{ url: string; expiresAt: string }>
  >({ kind: "idle" });
  const create = () => {
    setState({ kind: "busy" });
    void createFriendInvite({ session: app.session }).then((r) =>
      setState(
        r.ok
          ? { kind: "ready", url: r.invite.url, expiresAt: r.invite.expiresAt }
          : { kind: "error", message: r.message },
      ),
    );
  };
  return (
    <Card>
      <Text style={styles.title}>Invite a friend</Text>
      <Text style={styles.muted}>
        For someone who already has an account on{" "}
        {serverHost(app.session.serverUrl)}. The link works once.
      </Text>
      {state.kind === "ready" ? (
        <>
          <Text style={styles.code} selectable accessibilityLabel="Invite link">
            {state.url}
          </Text>
          <Text style={styles.muted}>
            {expiresLabel(state.expiresAt, Date.now())}
          </Text>
          <View style={styles.actions}>
            <Button
              label="Share link"
              kind="primary"
              onPress={() =>
                void Share.share({
                  message: `Add me as a friend on lite: ${state.url}`,
                  url: state.url,
                }).catch(() => {})
              }
            />
            <Button label="New link" kind="plain" onPress={create} />
          </View>
        </>
      ) : (
        <View style={styles.actions}>
          <Button
            label="Create invite link"
            kind="secondary"
            busy={state.kind === "busy"}
            onPress={create}
          />
        </View>
      )}
      {state.kind === "error" && <ErrorText>{state.message}</ErrorText>}
    </Card>
  );
}

function ServerInviteCard() {
  const styles = useStyles();
  const app = useAppStore();
  const host = serverHost(app.session.serverUrl);
  const [state, setState] = useState<
    Created<{ code: string; expiresAt: string }>
  >({ kind: "idle" });
  const create = () => {
    setState({ kind: "busy" });
    void createServerInvite({ session: app.session }).then((r) =>
      setState(
        r.ok
          ? { kind: "ready", code: r.code, expiresAt: r.expiresAt }
          : { kind: "error", message: r.message },
      ),
    );
  };
  return (
    <Card>
      <Text style={styles.title}>Invite someone new</Text>
      <Text style={styles.muted}>
        A sign-up code for {host}. Whoever creates an account with it becomes
        your friend automatically.
      </Text>
      {state.kind === "ready" ? (
        <>
          <Text
            style={[styles.code, styles.bigCode]}
            // One line: a code split mid-group is hard to read out or type.
            numberOfLines={1}
            adjustsFontSizeToFit
            selectable
            accessibilityLabel={`Sign-up code ${state.code}`}
          >
            {state.code}
          </Text>
          <Text style={styles.muted}>
            {expiresLabel(state.expiresAt, Date.now())}
          </Text>
          <View style={styles.actions}>
            <Button
              label="Share code"
              kind="primary"
              onPress={() =>
                void Share.share({
                  message: `Join me on lite. Sign up on ${app.session.serverUrl} with the invite code ${state.code} and we'll be friends.`,
                }).catch(() => {})
              }
            />
          </View>
        </>
      ) : (
        <View style={styles.actions}>
          <Button
            label="Create sign-up code"
            kind="secondary"
            busy={state.kind === "busy"}
            onPress={create}
          />
        </View>
      )}
      {state.kind === "error" && <ErrorText>{state.message}</ErrorText>}
    </Card>
  );
}

function AcceptCard() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, not the busy state: two submits in one frame both see busy false.
  const sending = useRef(false);
  const [result, setResult] = useState<
    { ok: true; name: string } | { ok: false; message: string } | null
  >(null);
  const accept = () => {
    // The keyboard's Go key calls this too, and it ignores the button's busy state.
    if (sending.current) return;
    const parsed = parseFriendInviteInput(input, app.session.serverUrl);
    if (!parsed.ok) return setResult({ ok: false, message: parsed.message });
    sending.current = true;
    setBusy(true);
    void acceptInvite(app, parsed.token).then((r) => {
      sending.current = false;
      setBusy(false);
      if (!r.ok) return setResult({ ok: false, message: r.message });
      setInput("");
      setResult({ ok: true, name: r.friend.displayName });
    });
  };
  return (
    <Card>
      <Text style={styles.title}>Have an invite?</Text>
      <Text style={styles.muted}>
        Paste the link or code a friend sent you.
      </Text>
      <TextInput
        style={styles.input}
        value={input}
        onChangeText={(t) => {
          setInput(t);
          if (result && !result.ok) setResult(null);
        }}
        placeholder="Invite link or code"
        placeholderTextColor={c.muted}
        accessibilityLabel="Invite link or code"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={accept}
      />
      <View style={styles.actions}>
        <Button
          label="Accept invite"
          kind="primary"
          busy={busy}
          disabled={input.trim() === ""}
          onPress={accept}
        />
      </View>
      {result?.ok === false && <ErrorText>{result.message}</ErrorText>}
      {result?.ok === true && (
        <Text style={styles.success} accessibilityRole="alert">
          You and {result.name} are now friends
        </Text>
      )}
    </Card>
  );
}

function ErrorText({ children }: { children: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.error} accessibilityRole="alert">
      {children}
    </Text>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, gap: 12, paddingBottom: 32 },
  headerAction: { color: c.primary, fontSize: 17, fontWeight: "600" },
  title: { fontSize: 18, fontWeight: "600" },
  muted: { color: c.muted, fontSize: 14 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  code: {
    fontSize: 15,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: c.background,
  },
  bigCode: {
    fontSize: 20,
    letterSpacing: 1,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.line,
    paddingHorizontal: 12,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: c.text,
    backgroundColor: c.background,
  },
  error: { color: c.error, fontSize: 14 },
  success: { color: c.text, fontSize: 15, fontWeight: "600" },
}));
