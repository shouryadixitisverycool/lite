import { useRouter } from "expo-router";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The way to your notifications, with how many are new. */
export function Bell({ count }: { count: number }) {
  const styles = useStyles();
  const router = useRouter();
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
        <View style={styles.badge}>
          <Text style={styles.count} maxFontSizeMultiplier={1.3}>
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
    top: 5,
    right: 3,
    minWidth: 18,
    minHeight: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.primary,
  },
  count: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
    color: c.onPrimary,
  },
}));
