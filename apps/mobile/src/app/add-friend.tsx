import { Stack, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, ScrollView, Share, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { createFriendInvite, createServerInvite } from "@/friends/client";
import { parseFriendInviteInput } from "@/friends/invite-link";
import { expiresLabel } from "@/friends/logic";
import { Button } from "@/ui/button";
import { TextField } from "@/ui/text-field";
import { fonts, Text, themedStyles } from "@/ui/theme";

type Created<T> =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; message: string }
  | ({ kind: "ready" } & T);

/** Opened from the friends screen header, as a modal laid out like the spec's sheet: three sections with dividers, no cards. Invite a friend, invite someone to the server, or accept an invite. */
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
        <FriendInvite />
        <Accept />
        <ServerInvite />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// headerRight gets a render function, so DoneButton's hooks run in its own element (see index.tsx).
const renderDoneButton = () => <DoneButton />;

function DoneButton() {
  const router = useRouter();
  return <Button label="Done" kind="plain" onPress={() => router.back()} />;
}

function FriendInvite() {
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
    <View style={styles.section}>
      <Text role="heading">Invite a friend</Text>
      <Text role="small">
        For someone with an account on {serverHost(app.session.serverUrl)}. The
        link works once.
      </Text>
      {state.kind === "ready" ? (
        <>
          <Text style={styles.code} selectable accessibilityLabel="Invite link">
            {state.url}
          </Text>
          <Text role="small">{expiresLabel(state.expiresAt, Date.now())}</Text>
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
    </View>
  );
}

function ServerInvite() {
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
    <View style={styles.section}>
      <Text role="heading">Invite someone new</Text>
      <Text role="small">
        A sign-up code for {host}. Whoever signs up with it becomes your friend.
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
          <Text role="small">{expiresLabel(state.expiresAt, Date.now())}</Text>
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
    </View>
  );
}

function Accept() {
  const styles = useStyles();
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
    <View style={styles.section}>
      <Text role="heading">Have an invite?</Text>
      <Text role="small">Invite link or code</Text>
      <TextField
        value={input}
        onChangeText={(t) => {
          setInput(t);
          if (result && !result.ok) setResult(null);
        }}
        placeholder="Paste what your friend sent"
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
    </View>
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
  flex: { flex: 1, backgroundColor: c.surface },
  screen: { paddingBottom: 32 },
  section: {
    padding: 16,
    paddingTop: 20,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  code: {
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: c.secondary,
  },
  bigCode: {
    fontFamily: fonts.condensed,
    fontSize: 30,
    textAlign: "center",
  },
  error: { color: c.error },
  success: { fontWeight: "600" },
}));
