import { type Boost, readBoosts } from "@lite/core";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { boostNames, boostText } from "./boosts";

/** Long enough for Home to draw, and for a run of syncs to end in one read. */
const READ_AFTER_MS = 500;

/** A non-breaking space. A plain one has no height on the web. */
const EMPTY = "\u00a0";

/**
 * One true line about your training, read after Home has drawn because it goes
 * through your whole history. It always takes up its one line, so nothing
 * under it moves when the words arrive. Large text wraps instead of being cut.
 * One about an achievement opens it.
 * `readKey` is new each time Home reads.
 */
export function BoostLine({ readKey }: { readKey: unknown }) {
  const styles = useStyles();
  const large = useLargeText();
  const router = useRouter();
  const { store, ownerId, weightUnit } = useAppStore();
  const removedIds = useHiddenFriends();
  const [boost, setBoost] = useState<Boost>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: readKey only says when to read again
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      store
        .read((db) => readBoosts(db, { ownerId, nowMs: Date.now(), limit: 1 }))
        .then(
          ([first]) => current && setBoost(first),
          // Home is fine without it, and an old line may no longer be true.
          () => current && setBoost(undefined),
        );
    }, READ_AFTER_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [store, ownerId, readKey]);
  const text =
    boost && !boostNames(boost, removedIds)
      ? boostText(boost, weightUnit)
      : null;
  const line = (
    <Text
      role="small"
      style={styles.line}
      numberOfLines={large ? undefined : 1}
      // Names are what makes it long. This keeps both ends of the sentence.
      ellipsizeMode="middle"
      adjustsFontSizeToFit={!large}
      minimumFontScale={0.85}
      accessible={text !== null}
    >
      {text ?? EMPTY}
    </Text>
  );
  if (!text || boost?.kind !== "milestone_near") return line;
  const { achievementId } = boost;
  return (
    <Pressable
      feedback="dim"
      // The line is 17 tall, and nothing right around it can be tapped.
      hitSlop={14}
      onPress={() =>
        router.push({
          pathname: "/achievements/[id]",
          params: { id: achievementId },
        })
      }
      accessibilityRole="button"
      accessibilityLabel={text}
      accessibilityHint="Shows this achievement"
      style={styles.link}
    >
      {line}
      <View style={styles.arrow}>
        <Icon name="chevron_right" size="small" color="muted" />
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  line: { flexShrink: 1, color: c.text, fontWeight: "600" },
  link: { flexDirection: "row", alignItems: "center", gap: 2 },
  // Taller than the text, and the row must not grow when it appears.
  arrow: { marginVertical: -4 },
}));
