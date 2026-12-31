import {
  addComment,
  deleteComment,
  MAX_COMMENT_LENGTH,
  MAX_COMMENTS_PER_PERSON_PER_WORKOUT,
  type Uuid,
  type WorkoutCommentView,
  type WorkoutSocialView,
} from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Clipboard,
  type HostInstance,
  Keyboard,
  type ScrollViewInstance,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { ScreenNavigationBar } from "@/ui/navigation-bar";
import { Pressable } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { ActionSheet } from "@/workout/components";
import { Avatar } from "./components";
import { agoShort } from "./logic";
import { dismissUnposted, type UnpostedComment, useUnposted } from "./unposted";

/** From here on the comment box counts the characters. */
const COUNT_FROM = MAX_COMMENT_LENGTH - 50;

function copyText(text: string) {
  // shortcut: React Native's own clipboard is deprecated, move to expo-clipboard when an upgrade drops it.
  Clipboard.setString(text);
  Haptic.confirm();
}

/**
 * Brings the comment you just posted to the top of the list, or as near as the
 * list scrolls. Put `scroll` on the ScrollView and pass the rest to `Comments`
 * and `CommentBar`.
 */
export function useRevealPosted() {
  const scroll = useRef<ScrollViewInstance>(null);
  const posted = useRef<Uuid | null>(null);
  const onPost = useCallback((id: Uuid) => {
    posted.current = id;
  }, []);
  const onRow = useCallback((id: Uuid, row: HostInstance | null) => {
    const content = scroll.current?.getInnerViewRef();
    if (id !== posted.current || !row || !content) return;
    posted.current = null;
    row.measureLayout(content, (_x, y) =>
      scroll.current?.scrollTo({ y: Math.max(0, y - 16) }),
    );
  }, []);
  return { scroll, onPost, onRow };
}

/** The comments under a workout's sets, yours or a friend's. Tapping one offers to copy it, and to delete it where you may. */
export function Comments({
  social,
  nowMs,
  onChanged,
  onRow,
}: {
  social: WorkoutSocialView;
  /** Server time, like the comments' own. */
  nowMs: number;
  onChanged: () => unknown;
  /** Each comment, once it has its place. */
  onRow: (id: Uuid, row: HostInstance | null) => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const app = useAppStore();
  const [picked, setPicked] = useState<WorkoutCommentView | null>(null);
  const rows = useRef(new Map<Uuid, HostInstance | null>());
  const unposted = useUnposted().filter(
    (c) => c.workoutId === social.workoutId,
  );
  const { comments } = social;
  if (comments.length === 0 && unposted.length === 0) return null;
  const nameOf = (c: WorkoutCommentView) =>
    c.isSelf ? "You" : c.displayName?.trim() || "Someone";
  const remove = (id: Uuid) =>
    void writeLocal(app, (tx) => deleteComment(tx, app.writer, id)).then(
      onChanged,
      (e: unknown) => notifyFailure("Couldn't delete comment", e),
    );
  return (
    <View>
      <Text role="heading" accessibilityRole="header">
        Comments
      </Text>
      {comments.map((c) => {
        const name = nameOf(c);
        const when = c.createdAt
          ? agoShort(Date.parse(c.createdAt), nowMs)
          : "Sending";
        return (
          <Pressable
            key={c.id}
            ref={(row) => {
              rows.current.set(c.id, row);
            }}
            onLayout={() => onRow(c.id, rows.current.get(c.id) ?? null)}
            haptic="tap"
            feedback="dim"
            onPress={() => setPicked(c)}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${when}: ${c.text}`}
            accessibilityHint={
              c.canDelete ? "Copies or deletes it" : "Copies it"
            }
            style={styles.row}
          >
            <Avatar name={name} size={36} highlight={c.isSelf} />
            <View style={styles.body}>
              <View style={[styles.head, large && styles.headLarge]}>
                <Text
                  style={[
                    styles.name,
                    large ? styles.nameLarge : styles.nameEven,
                  ]}
                  numberOfLines={large ? undefined : 1}
                >
                  {name}
                </Text>
                <Text role="small">{when}</Text>
              </View>
              <Text>{c.text}</Text>
            </View>
          </Pressable>
        );
      })}
      <UnpostedComments items={unposted} />
      {social.isPrivate && comments.length > 0 && (
        <Text role="small" style={styles.closed}>
          No new comments while it's private.
        </Text>
      )}
      <ActionSheet
        visible={picked !== null}
        title={picked ? nameOf(picked) : ""}
        subtitle={picked?.text ?? null}
        actions={[
          { label: "Copy text", onPress: () => copyText(picked?.text ?? "") },
          ...(picked?.canDelete
            ? [
                {
                  label: "Delete comment",
                  danger: true,
                  onPress: () => remove(picked.id),
                },
              ]
            : []),
        ]}
        onClose={() => setPicked(null)}
      />
    </View>
  );
}

/** Comments that came back, with a way to keep the text. */
export function UnpostedComments({
  items,
}: {
  items: readonly UnpostedComment[];
}) {
  const styles = useStyles();
  return items.map((c) => (
    <View key={c.id} style={styles.row}>
      <Avatar name="You" size={36} highlight />
      <View style={styles.body}>
        <View style={styles.head}>
          <Text style={[styles.name, styles.nameEven]}>You</Text>
          <Text role="small" style={styles.error}>
            Not posted
          </Text>
        </View>
        <Text>{c.text}</Text>
        <View style={styles.actions}>
          <Button
            haptic="none"
            label="Copy text"
            onPress={() => copyText(c.text)}
          />
          <Button
            label="Dismiss"
            kind="plain"
            onPress={() => dismissUnposted(c.id)}
          />
        </View>
      </View>
    </View>
  ));
}

/** False on a private workout, and once you've written all the comments the server takes. */
export const canComment = (social: WorkoutSocialView | null): boolean =>
  social !== null &&
  !social.isPrivate &&
  social.comments.filter((c) => c.isSelf).length <
    MAX_COMMENTS_PER_PERSON_PER_WORKOUT;

/** The comment box at the bottom of a workout. Nothing where you can't comment. */
export function CommentBar({
  social,
  onChanged,
  onPost,
}: {
  social: WorkoutSocialView;
  onChanged: () => unknown;
  /** The comment about to be saved. */
  onPost: (id: Uuid) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  // Not the field's focus: Android's back button hides the keyboard and leaves the field focused.
  const [keyboardUp, setKeyboardUp] = useState(false);
  useEffect(() => {
    const subs = [
      Keyboard.addListener("keyboardDidShow", () => setKeyboardUp(true)),
      Keyboard.addListener("keyboardDidHide", () => setKeyboardUp(false)),
    ];
    return () => {
      for (const sub of subs) sub.remove();
    };
  }, []);
  const sending = useRef(false);
  if (!canComment(social)) return null;
  // As core counts them, so an emoji is one.
  const length = Array.from(text.trim()).length;
  const tooLong = length > MAX_COMMENT_LENGTH;
  const ready = length > 0 && !tooLong;
  const send = () => {
    if (sending.current) return;
    sending.current = true;
    const id = app.newId();
    onPost(id);
    void writeLocal(app, (tx) =>
      addComment(tx, app.writer, {
        workoutId: social.workoutId,
        text,
        id,
      }),
    )
      .then(
        () => {
          Haptic.confirm();
          // Anything typed since stays.
          setText((now) => (now === text ? "" : now));
          return onChanged();
        },
        (e: unknown) => notifyFailure("Couldn't post comment", e),
      )
      .finally(() => {
        sending.current = false;
      });
  };
  return (
    // With the keyboard up there's no home indicator to clear.
    <View
      style={[
        styles.bar,
        { paddingBottom: 10 + (keyboardUp ? 0 : insets.bottom) },
      ]}
    >
      <ScreenNavigationBar color={c.surface} />
      {length >= COUNT_FROM && (
        <Text
          role="small"
          style={[styles.count, tooLong && styles.error]}
          accessibilityLiveRegion="polite"
        >
          {length} of {MAX_COMMENT_LENGTH}
        </Text>
      )}
      <View style={styles.barRow}>
        <View style={styles.flex}>
          <TextField
            multiline
            value={text}
            onChangeText={setText}
            placeholder="Add a comment"
            accessibilityLabel="Add a comment"
            invalid={tooLong}
          />
        </View>
        <Pressable
          haptic="none"
          onPress={send}
          disabled={!ready}
          accessibilityRole="button"
          accessibilityLabel="Post comment"
          accessibilityState={{ disabled: !ready }}
          style={[styles.send, ready && styles.sendReady]}
        >
          <Icon name="arrow_upward" color={ready ? "onPrimary" : "faint"} />
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", gap: 12, paddingVertical: 10 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  head: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  headLarge: { flexWrap: "wrap", rowGap: 0 },
  name: { fontWeight: "600" },
  nameEven: { flex: 1 },
  nameLarge: { flexGrow: 1, flexShrink: 1 },
  error: { color: c.error },
  actions: { flexDirection: "row", gap: 8, marginTop: 8 },
  closed: { paddingTop: 6 },
  bar: {
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: 1,
    borderColor: c.line,
    backgroundColor: c.surface,
  },
  barRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  count: { textAlign: "right" },
  send: {
    width: 56,
    height: 56,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  // `ink`: posting is a control, not training.
  sendReady: { backgroundColor: c.text },
}));
