import type { AcceptInviteResponse } from "@lite/core";
import {
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { type ReactNode, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  type ScrollViewInstance,
  Share,
  View,
  type ViewProps,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost, useInviter } from "@/friends/actions";
import { createFriendInvite, createServerInvite } from "@/friends/client";
import { Segmented } from "@/friends/components";
import {
  parseFriendInviteInput,
  signupInviteMessage,
} from "@/friends/invite-link";
import { expiresLabel } from "@/friends/logic";
import { PairStage } from "@/friends/pair-stage";
import { Toggle } from "@/settings/components";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Button } from "@/ui/button";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles, useColors } from "@/ui/theme";

type Friend = AcceptInviteResponse["friend"];

type Created<T> =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; reason: string; message: string }
  | ({ kind: "ready" } & T);

/**
 * The add-friend bottom sheet, opened from Friends, home's first run and
 * Settings, which adds `?who=new` to start on "New to lite". Invite a friend or
 * someone new to the server, or accept an invite. It slides up over the screen
 * it was opened from, like Finish's sheet. Tapping outside, Done, back or
 * dragging it down closes it, but a drag doesn't once an invite is typed or made.
 */
export default function AddFriendSheet() {
  const styles = useStyles();
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // A deep link pushed over the sheet hides it, or the window-level modal would cover that screen.
  const focused = useIsFocused();
  const c = useColors();
  const params = useLocalSearchParams<{ who?: string }>();
  const [who, setWho] = useState<"here" | "new">(
    params.who === "new" ? "new" : "here",
  );
  const [friend, setFriend] = useState<Friend | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const shown = useRef(0);
  const toEnd = () => scroll.current?.scrollToEnd();
  // It's said at the top, under the two of you.
  const meet = (f: Friend) => {
    setFriend(f);
    // The answer can come after you've left, when the keyboard is another screen's.
    if (!scroll.current || !navigation.isFocused()) return;
    Keyboard.dismiss();
    scroll.current.scrollTo({ y: 0 });
    AccessibilityInfo.announceForAccessibility(nowFriends(f));
  };
  const form = useAccept(meet);
  const link = useFriendInvite();
  const [addFriend, setAddFriend] = useState(true);
  // One each way, so a code only shows beside the choice it was made with.
  const friendCode = useServerInvite(true);
  const plainCode = useServerInvite(false);
  const close = () => router.back();
  // A slip would lose it, and the server only makes a few codes a week. Behind the other choice it still counts.
  const made = [link, friendCode, plainCode].some(
    ({ state }) => state.kind === "busy" || state.kind === "ready",
  );
  return (
    <BottomSheet
      visible={focused}
      testID="add-friend-sheet"
      style={styles.sheet}
      avoidsKeyboard
      drags={form.input.trim() === "" && !made}
      onClose={close}
    >
      <View style={styles.sheetHead}>
        <Text role="title" style={styles.grow} accessibilityRole="header">
          Add friend
        </Text>
        <Button label="Done" kind="plain" onPress={close} />
      </View>
      <SheetScroll
        ref={scroll}
        onLayout={(e) => {
          const { height } = e.nativeEvent.layout;
          // The keyboard came up. Its field is at the end, and it would cover the button.
          if (height < shown.current) toEnd();
          shown.current = height;
        }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
        keyboardShouldPersistTaps="handled"
      >
        <PairStage
          them={friend?.userId ?? null}
          met={friend !== null}
          ground={c.surface}
          height={190}
          scrolls
        />
        {friend && <Text style={styles.success}>{nowFriends(friend)}</Text>}
        <View style={styles.who}>
          <Segmented
            label="Who to invite"
            value={who}
            onChange={setWho}
            options={[
              { value: "here", label: "Already on lite" },
              { value: "new", label: "New to lite" },
            ]}
          />
        </View>
        {/* Both stay, so switching keeps a link you already made. */}
        <View style={who === "here" ? null : styles.gone}>
          <FriendInviteCard invite={link} />
        </View>
        <View style={who === "new" ? null : styles.gone}>
          <ServerInviteCard
            invite={addFriend ? friendCode : plainCode}
            addFriend={addFriend}
            onAddFriend={setAddFriend}
          />
        </View>
        <AcceptCard form={form} onGrow={toEnd} />
      </SheetScroll>
    </BottomSheet>
  );
}

const nowFriends = (f: Friend) => `You and ${f.displayName} are now friends`;

/** One part of the sheet. Parts are split by a divider, with no cards. */
function Section({
  first,
  onLayout,
  children,
}: {
  first?: boolean;
  onLayout?: ViewProps["onLayout"];
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View
      style={[styles.section, !first && styles.divider]}
      {...(onLayout && { onLayout })}
    >
      {children}
    </View>
  );
}

/**
 * Something the server makes for you. The sheet holds it like the invite you
 * paste, because Android drops what's in a covered one.
 */
function useCreated<T>(
  make: () => Promise<
    ({ ok: true } & T) | { ok: false; kind: string; message: string }
  >,
) {
  const [state, setState] = useState<Created<T>>({ kind: "idle" });
  const create = () => {
    setState({ kind: "busy" });
    void make().then((r) =>
      setState(
        r.ok
          ? { ...r, kind: "ready" }
          : { kind: "error", reason: r.kind, message: r.message },
      ),
    );
  };
  return { state, create };
}

function useFriendInvite() {
  const app = useAppStore();
  return useCreated(() => createFriendInvite({ session: app.session }));
}

function useServerInvite(addFriend: boolean) {
  const app = useAppStore();
  return useCreated(() =>
    createServerInvite({ session: app.session, addFriend }),
  );
}

function FriendInviteCard({
  invite: { state, create },
}: {
  invite: ReturnType<typeof useFriendInvite>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  return (
    <Section first>
      <Text role="heading">Invite a friend</Text>
      <Text role="small">
        For someone who already has an account on{" "}
        {serverHost(app.session.serverUrl)}. The link works once.
      </Text>
      {state.kind === "ready" ? (
        <>
          <Text style={styles.code} selectable accessibilityLabel="Invite link">
            {state.invite.url}
          </Text>
          <Text role="small">
            {expiresLabel(state.invite.expiresAt, Date.now())}
          </Text>
          <View style={styles.actions}>
            <Button
              label="Share link"
              kind="primary"
              onPress={() =>
                void Share.share({
                  message: `Add me as a friend on lite: ${state.invite.url}`,
                  url: state.invite.url,
                }).catch(() => {})
              }
            />
            <Button label="New link" onPress={create} />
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
    </Section>
  );
}

function ServerInviteCard({
  invite: { state, create },
  addFriend,
  onAddFriend,
}: {
  /** The one made with this `addFriend`. */
  invite: ReturnType<typeof useServerInvite>;
  addFriend: boolean;
  onAddFriend: (on: boolean) => void;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const host = serverHost(app.session.serverUrl);
  // The server made a code anyway, and it can only make a few a week.
  const refused =
    state.kind === "error" && state.reason === "cannot_skip_friend";
  return (
    <Section first>
      <Text role="heading">Invite someone new</Text>
      <Text role="small">
        For someone without an account on {host}. It works once
        {refused
          ? ""
          : addFriend
            ? ", and you'll be friends"
            : ", and you won't be friends"}
        .
      </Text>
      <View style={styles.choice}>
        <Text style={styles.grow}>Add as friend</Text>
        <Toggle
          value={addFriend}
          onValueChange={onAddFriend}
          accessibilityLabel="Add as friend"
        />
      </View>
      {state.kind === "ready" ? (
        <>
          <Text
            role="date"
            style={styles.bigCode}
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
              label="Share invite"
              kind="primary"
              onPress={() =>
                void Share.share({
                  message: signupInviteMessage({
                    serverUrl: app.session.serverUrl,
                    code: state.code,
                    url: state.url,
                    addFriend,
                  }),
                }).catch(() => {})
              }
            />
          </View>
        </>
      ) : (
        !refused && (
          <View style={styles.actions}>
            <Button
              label="Create sign-up invite"
              kind="secondary"
              busy={state.kind === "busy"}
              onPress={create}
            />
          </View>
        )
      )}
      {state.kind === "error" && <ErrorText>{state.message}</ErrorText>}
    </Section>
  );
}

/** The invite you paste. It lives in the sheet, because Android drops what's in a covered one. */
function useAccept(onAccepted: (friend: Friend) => void) {
  const app = useAppStore();
  const [input, setInput] = useState("");
  const latest = useRef("");
  const [busy, setBusy] = useState(false);
  // A ref, not the busy state: two submits in one frame both see busy false.
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const pasted = parseFriendInviteInput(input, app.session.serverUrl);
  const inviter = useInviter(pasted.ok ? pasted.token : null);
  const change = (text: string) => {
    latest.current = text;
    setInput(text);
    setError(null);
  };
  const accept = () => {
    // The keyboard's Go key calls this too, and it ignores the button's busy state.
    if (sending.current) return;
    if (!pasted.ok) return setError(pasted.message);
    sending.current = true;
    setBusy(true);
    setError(null);
    void acceptInvite(app, pasted.token).then((r) => {
      sending.current = false;
      setBusy(false);
      // The answer is about this one, not what you've typed since.
      const same = latest.current === input;
      if (r.ok) {
        if (same) change("");
        onAccepted(r.friend);
      } else if (same) setError(r.message);
    });
  };
  return { input, change, busy, error, inviter, accept };
}

function AcceptCard({
  form: { input, change, busy, error, inviter, accept },
  onGrow,
}: {
  form: ReturnType<typeof useAccept>;
  /** Who it's from, or what went wrong, just took up more room. */
  onGrow: () => void;
}) {
  const styles = useStyles();
  const height = useRef(0);
  const empty = input.trim() === "";
  return (
    <Section
      onLayout={(e) => {
        const now = e.nativeEvent.layout.height;
        if (height.current > 0 && now > height.current) onGrow();
        height.current = now;
      }}
    >
      <Text role="heading">Have an invite?</Text>
      <Text role="small" style={styles.label}>
        Invite link or code
      </Text>
      <TextField
        value={input}
        onChangeText={change}
        accessibilityLabel="Invite link or code"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={accept}
      />
      {inviter && (
        <Text role="small">{inviter.displayName} wants to be friends</Text>
      )}
      <View style={styles.actions}>
        <View style={styles.accept}>
          <Button
            label="Accept invite"
            kind={empty ? "secondary" : "primary"}
            readableOff
            fill
            busy={busy}
            disabled={empty}
            onPress={accept}
          />
        </View>
      </View>
      {error && <ErrorText>{error}</ErrorText>}
    </Section>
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
  grow: { flex: 1, minWidth: 0 },
  // Its parts pad themselves, so the stage is full width and the end scrolls under the system bar.
  sheet: {
    maxHeight: "90%",
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
  },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 4,
    paddingTop: 16,
    paddingBottom: 4,
  },
  section: { paddingHorizontal: 16, paddingVertical: 16, gap: 8 },
  divider: { borderTopWidth: 1, borderColor: c.line },
  label: { marginTop: 4 },
  choice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  // As tall as a primary button, so nothing moves as you start typing.
  accept: { minHeight: 56 },
  code: {
    fontSize: 15,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: c.background,
  },
  bigCode: { textAlign: "center", fontVariant: ["tabular-nums"] },
  error: { color: c.error, fontSize: 14 },
  success: {
    color: c.text,
    fontSize: 15,
    fontWeight: "600",
    textAlign: "center",
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  who: { paddingHorizontal: 16, paddingTop: 12 },
  gone: { display: "none" },
}));
