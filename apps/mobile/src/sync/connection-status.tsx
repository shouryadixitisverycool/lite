import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Animated, View } from "react-native";
import { Icon } from "@/ui/icon";
import { useTextScale } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles, useColors } from "@/ui/theme";
import type { TextRole } from "@/ui/type";
import type { ConnectionText } from "./connection-text";

const FADE_MS = 250;
/** Together with the icon, a touch target of 48. */
const SLOP = { top: 15, bottom: 15, left: 12, right: 12 };

/** Comes in softly when `id` changes, in the same place. */
function Fade({ id, children }: { id: string; children: ReactNode }) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const seen = useRef(new Animated.Value(1)).current;
  // Before the new words are drawn, or they'd show for a frame and then fade in.
  useLayoutEffect(() => {
    if (still || !id) return seen.setValue(1);
    seen.setValue(0);
    const run = Animated.timing(seen, {
      toValue: 1,
      duration: FADE_MS,
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [id, still, seen]);
  return (
    <Animated.View style={[styles.fade, { opacity: seen }]}>
      {children}
    </Animated.View>
  );
}

/** The connection's icon, with words on one line or without. A tap says more. Only what needs someone is red. */
export function ConnectionStatus({
  text,
  words,
  role = "small",
  size,
  onPress,
}: {
  text: ConnectionText;
  /** Null leaves the icon. */
  words: string | null;
  role?: TextRole;
  /** How big the words are, where they can't grow all the way with the phone's text size. */
  size?: number;
  onPress: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const scale = useTextScale();
  const color =
    text.kind === "act" ? "error" : role === "small" ? "muted" : "text";
  return (
    // Not by the words, because a count in them may change every second.
    <Fade id={`${text.icon} ${words === null}`}>
      <Pressable
        feedback="dim"
        onPress={onPress}
        hitSlop={SLOP}
        accessibilityRole="button"
        accessibilityLabel={text.title}
        accessibilityHint="Says more"
        style={styles.status}
      >
        <Icon
          name={text.icon}
          size={role === "small" ? "caret" : "small"}
          color={color}
          scale={size ? size / 20 : scale}
        />
        {words && (
          <Text
            role={role}
            numberOfLines={1}
            allowFontScaling={size === undefined}
            style={[
              styles.words,
              { color: c[color] },
              size !== undefined && { fontSize: size },
            ]}
          >
            {words}
          </Text>
        )}
      </Pressable>
    </Fade>
  );
}

/** The first of `tries` that fits whole, or only the icon. What needs someone always keeps its words. */
export function FitStatus({
  text,
  tries,
  onPress,
}: {
  text: ConnectionText;
  tries: { words: string; role: TextRole }[];
  onPress: () => void;
}) {
  const styles = useStyles();
  const [room, setRoom] = useState(0);
  const [need, setNeed] = useState<Record<number, number>>({});
  const measured = room > 0 && tries.every((_, i) => need[i] !== undefined);
  const fits = measured
    ? (tries.find((_, i) => (need[i] ?? 0) <= room) ??
      // With words in it, the line may also get more room.
      (text.kind === "act" ? tries.at(-1) : undefined))
    : tries[0];
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      <Unseen>
        {tries.map((t, i) => (
          <View
            // A count that changes keeps its last width until the new one is in.
            // biome-ignore lint/suspicious/noArrayIndexKey: the place in the list is what it is
            key={i}
            style={styles.own}
            onLayout={(e) => {
              const { width } = e.nativeEvent.layout;
              setNeed((n) => ({ ...n, [i]: width }));
            }}
          >
            <ConnectionStatus text={text} onPress={onPress} {...t} />
          </View>
        ))}
      </Unseen>
      <ConnectionStatus
        text={text}
        onPress={onPress}
        words={fits?.words ?? null}
        role={fits?.role ?? tries[0]?.role ?? "small"}
      />
    </View>
  );
}

/** Lays things out to measure them. Nobody sees or hears them, and they take no room. */
export function Unseen({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <View
      style={styles.unseen}
      pointerEvents="none"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {children}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  fade: { flexShrink: 1, minWidth: 0 },
  status: { flexDirection: "row", alignItems: "center", gap: 5 },
  words: { flexShrink: 1 },
  own: { alignSelf: "flex-start" },
  unseen: { position: "absolute", width: 2000, opacity: 0 },
}));
