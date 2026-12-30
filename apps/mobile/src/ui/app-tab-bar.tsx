import { type Href, router, usePathname } from "expo-router";
import { useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "./appearance";
import { Haptic } from "./haptic";
import { Icon, type IconName } from "./icon";
import { NavigationBar } from "./navigation-bar";
import { Pressable } from "./pressable";
import { TABS, type Tab, type TabKey, tabForPath } from "./tab-paths";
import { Text, themedStyles, useColors } from "./theme";

export const TAB_ICONS: Record<TabKey, IconName> = {
  workout: "fitness_center",
  routines: "format_list_bulleted",
  friends: "group",
  settings: "tune",
};

/** "Routines" in bold at the normal text size, with a little room. */
const LONGEST_LABEL = 60;

/**
 * Goes to a tab from the `active` one. Home stays at the bottom of the stack. From home (or the workout above it) a
 * tab is pushed on top, between tabs the current one is replaced, and Workout
 * pops back to home, where the in-progress bar leads back to a running
 * workout. So back on a tab goes to the screen it was opened from.
 */
export function openTab(tab: Tab, active: TabKey): void {
  if (tab.key === active) return;
  Haptic.tick();
  const href = tab.path as Href;
  if (tab.key === "workout") router.dismissTo(href);
  else if (active === "workout") router.push(href);
  else router.replace(href);
}

/**
 * The bottom bar for the four top-level screens. Rendered once under the root
 * Stack, it reads the path and hides itself on every other screen. With the
 * One UI choice, `FloatingBar` takes its place.
 */
export function AppTabBar() {
  const pathname = usePathname();
  const active = tabForPath(pathname);
  const styles = useStyles();
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const { nav } = useAppearance();
  const { width } = useWindowDimensions();
  // One word can't wrap, so all four stop growing where the longest fills its tab.
  const biggest = Math.max(1, width / TABS.length / LONGEST_LABEL);

  if (active === null || nav === "one-ui") return null;
  return (
    <View
      style={[styles.bar, { paddingBottom: bottom }]}
      accessibilityRole="tablist"
    >
      <NavigationBar color={c.surface} layer="tab bar" />
      {TABS.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected }}
            onPress={() => openTab(tab, active)}
            style={styles.tab}
          >
            {/* Android drops a view with no background, then builds it from the new background alone, without the radius. */}
            <View
              collapsable={false}
              style={[styles.pill, selected && styles.pillOn]}
            >
              <Icon
                name={TAB_ICONS[tab.key]}
                color={selected ? "onAccent" : "muted"}
              />
            </View>
            <Text
              style={[styles.label, selected && styles.labelOn]}
              numberOfLines={1}
              maxFontSizeMultiplier={biggest}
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
