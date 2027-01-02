import { type ReactNode, useEffect, useRef } from "react";
import { Animated, View } from "react-native";
import { PUSH_CATEGORIES, type PushCategory } from "@/account/client";
import { usePushSettings } from "@/push/hooks";
import {
  ABOUT_YOU,
  choicesFor,
  FRIENDS_TRAINING,
  knownTo,
  LEVELS,
  type Level,
  levelOf,
  useMix,
} from "@/push/levels";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { Note } from "./components";
import { Card, Problem } from "./page";

const CHIP: Record<PushCategory, string> = {
  friendStarted: "Starting",
  friendFinished: "Finishing",
  friendPr: "PRs",
  reaction: "Reactions",
  comment: "Comments",
  answer: "Answers",
  joined: "Accepted invites",
};

/** What a friend does. On its own a screen reader needs the whole sentence. */
const DOES: Record<PushCategory, string> = {
  friendStarted: "starts training",
  friendFinished: "finishes a workout",
  friendPr: "hits a PR",
  reaction: "reacts to you",
  comment: "comments on you",
  answer: "answers you",
  joined: "accepts your invite",
};

const TITLE: Record<Level, string> = {
  everything: "Everything",
  you: "Only about you",
  nothing: "Nothing",
  mix: "Your mix",
};
const MIX = "Turn single things on or off below";

const list = (words: readonly string[], last: string) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
const whenAFriend = (kinds: readonly PushCategory[]) =>
  `When a friend ${list(
    kinds.map((k) => DOES[k]),
    "or",
  )}`;

/** Which alerts your phones get, on a card of its own. */
export function NotificationsSection() {
  const styles = useStyles();
  return (
    <Card>
      <View style={styles.groups}>
        <PushChoices />
      </View>
    </Card>
  );
}

/** How much buzzes in one tap, and every single thing under it. Its groups take the space between them from what they're in. */
export function PushChoices() {
  const styles = useStyles();
  const { state, reload, allow, setCategories } = usePushSettings();
  const mix = useMix();
  if (state.kind === "unavailable")
    return (
      <Note
        text={
          state.reason === "platform"
            ? "Alerts don't work on this phone yet."
            : "This server doesn't send alerts. Whoever runs it can turn them on."
        }
      />
    );
  if (state.kind === "error")
    return (
      <View style={styles.failed}>
        <Note text={state.message} />
        <Button label="Try again" kind="secondary" onPress={reload} />
      </View>
    );
  // Until the server answers, the same things at the same height, with nothing
  // to choose yet, so what's below doesn't move. An older server has fewer kinds.
  const saved = state.kind === "ready" ? state.categories : null;
  const known = saved ? knownTo(saved) : PUSH_CATEGORIES;
  const level = saved && levelOf(saved);

  const pick = (next: Level) => {
    if (saved && next !== level)
      void setCategories(choicesFor(next, saved, mix));
  };
  const says = (of: Level): string => {
    if (of === "nothing") return "Look in the list when you feel like it";
    if (of === "everything") return whenAFriend(known);
    if (of === "you")
      return whenAFriend(known.filter((k) => ABOUT_YOU.some((a) => a === k)));
    const mine = level === "mix" ? saved : mix;
    return mine ? whenAFriend(known.filter((k) => mine[k])) : MIX;
  };
  const chips = (title: string, kinds: readonly PushCategory[]) => (
    <Chips title={title}>
      {kinds
        .filter((k) => known.includes(k))
        .map((k) => (
          <Chip
            key={k}
            toggle
            label={CHIP[k]}
            accessibilityLabel={`A friend ${DOES[k]}`}
            selected={saved?.[k] === true}
            disabled={!saved}
            onPress={() => void setCategories({ [k]: saved?.[k] !== true })}
          />
        ))}
    </Chips>
  );
  return (
    <>
      {!state.allowed && (
        <Problem
          text="Notifications are off on this phone"
          action="Turn on"
          spoken="Turn on notifications"
          disabled={!saved}
          onPress={() => void allow()}
        />
      )}
      <View>
        <Text role="heading" accessibilityRole="header">
          What buzzes your phones
        </Text>
        <View accessibilityRole="radiogroup" style={styles.levels}>
          {/* Your mix is always there, so nothing moves when the saved choices arrive. */}
          {([...LEVELS, "mix"] as const).map((l) => (
            <LevelRow
              key={l}
              title={TITLE[l]}
              // One line whatever the mix, so the chips stay put as you tap them.
              subtitle={l === "mix" ? MIX : null}
              says={says(l)}
              chosen={l === level}
              disabled={!saved || (l === "mix" && level !== "mix" && !mix)}
              busy={!saved}
              onPress={() => pick(l)}
            />
          ))}
        </View>
      </View>
      {chips("Friends training", FRIENDS_TRAINING)}
      {chips("About you", ABOUT_YOU)}
    </>
  );
}

/** Chips about one thing, under its name. */
export function Chips({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.group}>
      <Text style={styles.name} accessibilityRole="header">
        {title}
      </Text>
      <View style={styles.chips}>{children}</View>
    </View>
  );
}

/** A level in big type, in ink with a check when it's the one. */
function LevelRow({
  title,
  subtitle,
  says,
  chosen,
  disabled,
  busy,
  onPress,
}: {
  title: string;
  subtitle: string | null;
  /** What it does, for a screen reader. The chips show it to everyone else. */
  says: string;
  chosen: boolean;
  disabled: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const on = useRef(new Animated.Value(chosen ? 1 : 0)).current;
  useEffect(() => {
    if (still) on.setValue(chosen ? 1 : 0);
    else
      Animated.timing(on, {
        toValue: chosen ? 1 : 0,
        duration: 180,
        useNativeDriver: true,
      }).start();
  }, [chosen, still, on]);
  return (
    <Pressable
      feedback="dim"
      haptic="tick"
      disabled={disabled}
      onPress={onPress}
      // Without a state yet it isn't one, because Android reads that as off.
      accessibilityRole={busy ? undefined : "radio"}
      accessibilityLabel={title}
      accessibilityHint={says}
      accessibilityState={
        busy ? { busy, disabled } : { checked: chosen, disabled }
      }
      style={styles.level}
    >
      <View style={styles.grow}>
        <Text
          role="date"
          style={[!chosen && styles.quiet, disabled && !busy && styles.off]}
        >
          {title}
        </Text>
        {subtitle && <Text role="small">{subtitle}</Text>}
      </View>
      <Animated.View
        style={[styles.mark, { opacity: on, transform: [{ scale: on }] }]}
      >
        <Icon name="check" color="onPrimary" />
      </Animated.View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  groups: { gap: 24 },
  failed: { gap: 12 },
  // Out to the sides of the sheet or the card, which both have 16.
  levels: { marginTop: 4, marginHorizontal: -16 },
  level: {
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 2,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  off: { opacity: 0.45 },
  grow: { flex: 1, minWidth: 0 },
  quiet: { color: c.muted },
  mark: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.primary,
  },
  group: { gap: 8 },
  name: { fontWeight: "600" },
  // Each can be tapped 6 past its edge.
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
}));
