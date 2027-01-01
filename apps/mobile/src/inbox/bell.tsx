import { useRouter } from "expo-router";
import { useWindowDimensions, View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** More would cover the bell, or reach the edge of a narrow phone. */
const MAX_SCALE = 1.15;

/** The way to your notifications, with how many are new. */
export function Bell({ count }: { count: number }) {
  const styles = useStyles();
  const router = useRouter();
  // By hand: Android stops the letters at a maximum but lets the line grow on.
  const scale = Math.min(MAX_SCALE, useWindowDimensions().fontScale);
  return (
    <Pressable
      onPress={() => router.push("/notifications")}
      accessibilityRole="button"
      accessibilityLabel={
        count > 0 ? `Notifications, ${count} new` : "Notifications"
      }
      style={styles.button}
    >
      <Icon name="notifications" color={count > 0 ? "text" : "muted"} />
      {count > 0 && (
        <View
          testID="bell-count"
          style={[
            styles.badge,
            {
              minWidth: 18 * scale,
              height: 18 * scale,
              borderRadius: 9 * scale,
            },
          ]}
        >
          <Text
            allowFontScaling={false}
            style={[
              styles.count,
              { fontSize: 13 * scale, lineHeight: 16 * scale },
            ]}
          >
            {count > 9 ? "9+" : count}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  button: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    // It grows up and away from the bell.
    bottom: 25,
    left: 22,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.primary,
  },
  count: {
    fontWeight: "600",
    color: c.onPrimary,
  },
}));
