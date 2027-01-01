import {
  type IncomingActivity,
  type IncomingActivityItem,
  markActivitySeen,
  type WeightUnit,
} from "@lite/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Button } from "@/ui/button";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { useHiddenFriends } from "./actions";
import { Avatar, SectionTitle } from "./components";
import { activityDetail, agoShort } from "./logic";

const SHOWN = 3;

/**
 * Reactions and comments other people left on your workouts, newest first
 * (docs/UI.md, "On your workouts"). A dot marks new ones. With `marksSeen`,
 * leaving the screen clears the dots once every new one was on the list.
 */
export function OnYourWorkouts({
  activity,
  unit,
  nowMs,
  marksSeen = false,
}: {
  activity: IncomingActivity;
  unit: WeightUnit;
  /** Server time, like the items' own. */
  nowMs: number;
  marksSeen?: boolean;
}) {
  const app = useAppStore();
  const router = useRouter();
  const removedIds = useHiddenFriends();
  const [all, setAll] = useState(false);
  const items = activity.items.filter((i) => !removedIds.has(i.authorId));
  const shown = all ? items : items.slice(0, SHOWN);

  const unread = items.filter((i) => i.unread).length;
  const seenMs =
    marksSeen && unread > 0 && unread <= shown.length
      ? activity.newestMs
      : null;
  const latestSeen = useRef(seenMs);
  useEffect(() => {
    latestSeen.current = seenMs;
  }, [seenMs]);
  useFocusEffect(
    useCallback(
      () => () => {
        const upTo = latestSeen.current;
        if (upTo === null) return;
        // The dots stay if it fails, and the next visit tries again.
        void app.store
          .transaction((tx) => markActivitySeen(tx, app.writer, upTo))
          .catch(() => {});
      },
      [app.store, app.writer],
    ),
  );

  if (items.length === 0) return null;
  return (
    <View>
      <SectionTitle title="On your workouts" />
      {shown.map((item, i) => (
        <Row
          key={item.id}
          item={item}
          unit={unit}
          nowMs={nowMs}
          divider={i > 0}
          onPress={() =>
            router.push({
              pathname: "/history/[id]",
              params: { id: item.workoutId },
            })
          }
        />
      ))}
      {items.length > SHOWN && (
        <Button
          kind="plain"
          label={all ? "Show fewer" : `Show all ${items.length}`}
          onPress={() => setAll((a) => !a)}
        />
      )}
    </View>
  );
}

function Row({
  item,
  unit,
  nowMs,
  divider,
  onPress,
}: {
  item: IncomingActivityItem;
  unit: WeightUnit;
  nowMs: number;
  divider: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const name = item.displayName?.trim() || "Someone";
  const did =
    item.kind === "comment"
      ? `commented: ${item.text}`
      : `reacted ${item.emoji}`;
  const detail = activityDetail(item, unit, nowMs);
  const when = agoShort(Date.parse(item.at), nowMs);
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${item.unread ? "New. " : ""}${name} ${did}. ${when ? `${when}. ` : ""}${detail}`}
      accessibilityHint="Opens the workout"
      style={[styles.row, divider && styles.divider]}
    >
      <Avatar name={name} size={36} />
      <View style={styles.body}>
        <Text>
          <Text style={styles.name}>{name}</Text> {did}
        </Text>
        <Text role="small">{detail}</Text>
      </View>
      <View style={styles.side}>
        <Text role="small">{when}</Text>
        {item.unread && <View style={styles.dot} />}
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  row: { flexDirection: "row", gap: 12, paddingVertical: 10 },
  divider: { borderTopWidth: 1, borderColor: c.line },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontWeight: "600" },
  side: { alignItems: "flex-end", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 8, backgroundColor: c.text },
}));
