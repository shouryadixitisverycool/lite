import type { Achievement } from "@lite/core";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { Plate } from "@/achievements/components";
import { collection, plateOf, tierTitle, toGo } from "@/achievements/logic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The achievement you're closest to, filling up, and what's left for it. */
export function NextPlate({ list }: { list: readonly Achievement[] | null }) {
  const styles = useStyles();
  const router = useRouter();
  const { nextUp } = collection(list ?? []);
  const tier =
    nextUp?.next && nextUp.tiers.find((t) => t.id === nextUp.next?.tierId);
  const title = nextUp && tier ? tierTitle(nextUp, tier) : null;
  const left = title && nextUp ? toGo(nextUp) : null;
  return (
    <Pressable
      feedback="dim"
      style={styles.next}
      onPress={() => router.push("/achievements")}
      accessibilityRole="button"
      accessibilityLabel={
        title
          ? `Achievements. Next, ${[title, left].filter(Boolean).join(", ")}`
          : "Achievements"
      }
    >
      {nextUp && tier ? (
        <Plate
          size={PLATE}
          amount={plateOf(nextUp, tier)}
          look="ahead"
          fraction={nextUp.next?.fraction ?? 0}
        />
      ) : (
        // Holds its place until the read lands, so nothing under it moves.
        <View style={styles.plateRoom} />
      )}
      <View style={styles.nextText}>
        <Text style={styles.left}>{left ?? "Achievements"}</Text>
        {title && <Text role="small">{title}</Text>}
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

const PLATE = 64;

const useStyles = themedStyles(() => ({
  left: { fontWeight: "600" },
  next: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 80 },
  plateRoom: { width: PLATE, height: PLATE },
  nextText: { flexGrow: 1, flexShrink: 1 },
}));
