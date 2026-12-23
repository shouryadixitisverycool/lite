import { type Boost, readBoosts } from "@lite/core";
import { useEffect, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { Text, themedStyles } from "@/ui/theme";
import { boostNames, boostText } from "./boosts";

/** Long enough for Home to draw, and for a run of syncs to end in one read. */
const READ_AFTER_MS = 500;

/** A non-breaking space. A plain one has no height on the web. */
const EMPTY = "\u00a0";

/**
 * One true line about your training, read after Home has drawn because it goes
 * through your whole history. It always takes up its one line, so nothing
 * under it moves when the words arrive. `readKey` is new each time Home reads.
 */
export function BoostLine({ readKey }: { readKey: unknown }) {
  const styles = useStyles();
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
  return (
    <Text
      role="small"
      style={styles.line}
      numberOfLines={1}
      // Names are what makes it long. This keeps both ends of the sentence.
      ellipsizeMode="middle"
      adjustsFontSizeToFit
      minimumFontScale={0.85}
      accessible={text !== null}
    >
      {text ?? EMPTY}
    </Text>
  );
}

const useStyles = themedStyles((c) => ({
  line: { color: c.text, fontWeight: "600" },
}));
