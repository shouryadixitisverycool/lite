import { type Href, router, usePathname } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Haptic } from "./haptic";
import { Icon, type IconName } from "./icon";
import { Pressable } from "./pressable";
import { TABS, type TabKey, tabForPath } from "./tab-paths";
import { Text, themedStyles } from "./theme";

const ICONS: Record<TabKey, IconName> = {
  workout: "fitness_center",
  routines: "format_list_bulleted",
  friends: "group",
  settings: "tune",
};

/**
 * The bottom bar for the four top-level screens. Rendered once under the root
 * Stack, it reads the path and hides itself on every other screen.
 *
 * Home stays at the bottom of the stack. From home (or the workout above it) a
 * tab is pushed on top, between tabs the current one is replaced, and Workout
 * pops back to home, where the in-progress bar leads back to a running
 * workout. So back on a tab goes to the screen it was opened from.
 */
export function AppTabBar() {
  const pathname = usePathname();
  const active = tabForPath(pathname);
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();

  if (active === null) return null;
  return (
    <View
      style={[styles.bar, { paddingBottom: bottom }]}
      accessibilityRole="tablist"
    >
      {TABS.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected }}
            onPress={() => {
              if (selected) return;
              Haptic.tick();
              const href = tab.path as Href;
              if (tab.key === "workout") router.dismissTo(href);
              else if (active === "workout") router.push(href);
              else router.replace(href);
            }}
            style={styles.tab}
          >
            {/* Android drops a view with no background, then builds it from the new background alone, without the radius. */}
            <View
              collapsable={false}
              style={[styles.pill, selected && styles.pillOn]}
            >
              <Icon
                name={ICONS[tab.key]}
                color={selected ? "onAccent" : "muted"}
              />
            </View>
            <Text
              style={[styles.label, selected && styles.labelOn]}
              numberOfLines={1}
            >
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  bar: {
    flexDirection: "row",
    backgroundColor: c.surface,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  tab: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingTop: 10,
    paddingBottom: 10,
    minHeight: 64,
  },
  pill: {
    width: 56,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  pillOn: { backgroundColor: c.accent },
  label: { fontSize: 13, fontWeight: "500", color: c.muted },
  labelOn: { fontWeight: "700", color: c.text },
}));
