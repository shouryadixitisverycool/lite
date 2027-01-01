import { View } from "react-native";
import { Pressable } from "./pressable";
import { themedStyles } from "./theme";

/** One line for each page, with the one you're on thicker. A tap goes there. */
export function Ticks({
  items,
  index,
  onPick,
}: {
  items: readonly { key: string; name: string; done?: boolean }[];
  index: number;
  onPick: (index: number) => void;
}) {
  const styles = useStyles();
  if (items.length < 2) return null;
  return (
    <View style={styles.ticks}>
      {items.map((l, i) => (
        <Pressable
          key={l.key}
          style={styles.tickBox}
          hitSlop={{ top: 8, bottom: 8 }}
          onPress={() => onPick(i)}
          accessibilityRole="button"
          accessibilityLabel={`Show ${l.name}, ${i + 1} of ${items.length}${l.done ? ", done" : ""}`}
          accessibilityState={{ selected: i === index }}
        >
          <View
            style={[
              styles.tick,
              l.done && styles.tickDone,
              i === index && styles.tickOn,
            ]}
          />
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  ticks: { flexDirection: "row", paddingHorizontal: 14 },
  tickBox: {
    flex: 1,
    height: 32,
    paddingHorizontal: 2,
    justifyContent: "center",
  },
  tick: { height: 4, borderRadius: 2, backgroundColor: c.secondary },
  tickDone: { backgroundColor: c.accent },
  tickOn: { height: 8, borderRadius: 4, backgroundColor: c.text },
}));
