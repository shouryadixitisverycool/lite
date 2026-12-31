import type { InboxItem, WeightUnit } from "@lite/core";
import { useRouter } from "expo-router";
import { memo, useRef } from "react";
import { View } from "react-native";
import { Avatar } from "@/friends/components";
import { agoShort, namesLabel } from "@/friends/logic";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { type InboxLine, inboxLine, shortNames } from "./logic";
import { SwipeAway } from "./swipe-away";

/** One thing that happened, on one or two lines. Swipe it away, or tap it to open what it's about. */
export const InboxRow = memo(function InboxRow({
  item,
  isNew,
  unit,
  nowMs,
  onClear,
}: {
  item: InboxItem;
  isNew: boolean;
  unit: WeightUnit;
  nowMs: number;
  onClear: (item: InboxItem) => void;
}) {
  const styles = useStyles();
  const router = useRouter();
  const large = useLargeText();
  const swiped = useRef(false);
  const line = inboxLine(item, unit, nowMs);
  const all = line.who.map((p) => p.name);
  const names = namesLabel(all);
  const when = agoShort(item.atMs, nowMs);
  const lines = large ? undefined : 2;
  // Beside the words, or under them once large text needs the width.
  const end = (
    <View style={large ? styles.under : styles.end}>
      <Text role="small">{when}</Text>
      {line.emojis.length > 0 && <Text>{line.emojis.join("")}</Text>}
    </View>
  );
  return (
    <SwipeAway
      testID={`clear-${item.key}`}
      swiped={swiped}
      onGone={() => onClear(item)}
    >
      <Pressable
        feedback="dim"
        onPress={() => {
          if (!swiped.current) router.push(line.href);
        }}
        accessibilityRole="button"
        accessibilityLabel={[
          isNew && "New",
          [names, line.what, line.emojis.join(" ")].filter(Boolean).join(" "),
          // Its own full stop would be read twice.
          line.spoken?.replace(/\.$/, ""),
          when,
        ]
          .filter(Boolean)
          .join(". ")}
        accessibilityActions={[{ name: "clear", label: "Clear" }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "clear") onClear(item);
        }}
        style={styles.row}
      >
        <View style={styles.side}>
          {line.who.length > 0 ? (
            <Faces who={line.who} />
          ) : (
            <View style={styles.mark}>
              <Icon
                name={item.kind === "month" ? "schedule" : "fitness_center"}
                size="small"
                color="muted"
              />
            </View>
          )}
        </View>
        <View style={styles.body}>
          <Text numberOfLines={lines}>
            {names !== "" && (
              <Text style={styles.name}>{shortNames(all)} </Text>
            )}
            {line.what}
          </Text>
          {line.detail && (
            <Text role="small" numberOfLines={lines}>
              {line.detail}
            </Text>
          )}
          {large && end}
        </View>
        {!large && end}
      </Pressable>
    </SwipeAway>
  );
});

/** The last two people, the latest in front. */
function Faces({ who }: { who: InboxLine["who"] }) {
  const styles = useStyles();
  const size = who.length > 1 ? 26 : 40;
  return (
    <View style={styles.faces}>
      {who.slice(0, 2).map((p, i) => (
        <View
          key={p.id}
          style={[
            styles.face,
            i > 0 && { marginLeft: -size * 0.2 },
            { zIndex: 2 - i },
          ]}
        >
          <Avatar name={p.name} size={size} />
        </View>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  row: {
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 64,
    backgroundColor: c.background,
  },
  side: { width: 48, alignItems: "flex-start", paddingTop: 2 },
  mark: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontWeight: "600" },
  under: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  end: { alignItems: "flex-end", gap: 4 },
  faces: { flexDirection: "row" },
  // The edge keeps two overlapping squares apart.
  face: {
    borderRadius: 8,
    borderWidth: 2,
    margin: -2,
    borderColor: c.background,
    backgroundColor: c.background,
  },
}));
