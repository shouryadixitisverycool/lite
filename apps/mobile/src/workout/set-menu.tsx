import { useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useTextScale } from "@/ui/large-text";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { type Beside, Popover } from "@/ui/popover";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { pillColor } from "@/ui/themes";
import type { SetTypeAction } from "./set-type";

interface Action {
  label: string;
  onPress: () => void;
}

/** What a set's menu has in it, for a set of the workout or of a routine. */
export interface SetMenuContent {
  /** "Set 2", or "Add set". */
  title: string;
  /** Shows the title over the types too, where a row holds more than one set: a set and its drops. */
  titled?: boolean;
  /** The exercise's name, for a screen reader. */
  name: string;
  /** With one selected they change the set. With none, each adds a set. */
  types: readonly SetTypeAction[];
  /** One more thing you can do with the set. With `stays` the menu stays open, so you see what it did. */
  more?: (Action & { icon?: "add"; stays?: boolean }) | null;
  /** What that did, in place of the type's line. */
  note?: string | null;
  /** Null for a set that's still to add. */
  remove: Action | null;
}

/**
 * The menu of a set, and the one that adds a set of another type, beside what
 * you tapped. Changing the type leaves it open, so you see what it did.
 */
export function SetMenu({
  spot,
  content,
  onClose,
}: {
  /** From `useBeside`. */
  spot: Beside | null;
  /** Null once its set is gone. */
  content: SetMenuContent | null;
  onClose: () => void;
}) {
  const styles = useStyles();
  const scale = useTextScale();
  // Before the four don't fit in one row, so they never go three and one.
  const twoRows = scale > 1.1;
  // iOS still draws it on its way out.
  const last = useRef(content);
  if (content) last.current = content;
  // Settled as the menu opens. A title that came or went with a new type would
  // move the types from under your finger.
  const opened = useRef<{ spot: Beside; title: boolean } | null>(null);
  const shown = last.current;
  if (!shown) return null;
  const { title, titled, name, types, more, note, remove } = shown;
  const now = types.find((t) => t.selected);
  if (content && spot && opened.current?.spot !== spot)
    opened.current = { spot, title: !now || titled === true };
  /** Closes first, so what it does can ask something. */
  const go = (then: () => void) => () => {
    onClose();
    then();
  };
  return (
    <Popover spot={content && spot} onClose={onClose}>
      {opened.current?.title && (
        <Text role="small" style={styles.title} accessibilityRole="header">
          {title}
        </Text>
      )}
      <View
        style={styles.track}
        {...(now && {
          accessibilityRole: "tablist" as const,
          accessibilityLabel: `${title}, ${name}`,
        })}
      >
        {types.map((t) => (
          <Pressable
            key={t.label}
            haptic={t.haptic ?? "tick"}
            feedback="dim"
            onPress={now ? t.onPress : go(t.onPress)}
            accessibilityRole={now ? "tab" : "button"}
            accessibilityLabel={t.label}
            accessibilityHint={t.hint}
            {...(now && {
              accessibilityState: { selected: t.selected === true },
            })}
            style={[
              styles.type,
              twoRows ? styles.half : { minWidth: 62 * scale },
              t.selected && styles.on,
            ]}
          >
            <View style={styles.mark}>{t.mark}</View>
            <Text style={styles.text} numberOfLines={1}>
              {t.short}
            </Text>
          </Pressable>
        ))}
      </View>
      {now && (
        <View style={styles.hint}>
          {/* Keeps room for the longest one, so a pick never moves the types. */}
          <View
            style={styles.room}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
          >
            <Text role="small">
              {longest([note ?? "", ...types.map((t) => t.hint)])}
            </Text>
          </View>
          <Text
            role="small"
            style={StyleSheet.absoluteFill}
            accessibilityLiveRegion="polite"
          >
            {note ?? now.hint}
          </Text>
        </View>
      )}
      {remove && (
        <View style={styles.foot}>
          {more && (
            <PillButton
              share
              label={more.label}
              icon={more.icon}
              haptic={more.icon ? "none" : "tap"}
              onPress={more.stays ? more.onPress : go(more.onPress)}
            />
          )}
          <RoundButton
            icon="delete"
            label={remove.label}
            onPress={go(remove.onPress)}
          />
        </View>
      )}
    </Popover>
  );
}

const longest = (texts: readonly string[]) =>
  texts.reduce((a, b) => (b.length > a.length ? b : a), "");

const useStyles = themedStyles((c, dark) => ({
  title: { paddingHorizontal: 8, paddingTop: 2 },
  track: {
    flexDirection: "row",
    flexWrap: "wrap",
    padding: 3,
    borderRadius: 16,
    backgroundColor: c.secondary,
  },
  type: {
    flexGrow: 1,
    flexBasis: 0,
    minHeight: 60,
    paddingVertical: 6,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  half: { flexBasis: "45%", minWidth: "45%" },
  on: { backgroundColor: pillColor(c, dark) },
  mark: { minHeight: 24, justifyContent: "center" },
  text: { fontSize: 14, fontWeight: "600" },
  hint: { marginHorizontal: 8, marginBottom: 2 },
  room: { opacity: 0 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
}));
