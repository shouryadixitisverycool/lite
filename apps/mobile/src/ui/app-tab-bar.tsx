import { type Href, router, usePathname } from "expo-router";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Haptic } from "./haptic";
import { TABS, type TabKey, tabForPath } from "./tab-paths";
import { Text, themedStyles, useColors } from "./theme";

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
  const c = useColors();
  const { bottom } = useSafeAreaInsets();

  if (active === null) return null;
  return (
    <View
      style={[styles.bar, { paddingBottom: bottom }]}
      accessibilityRole="tablist"
    >
      {TABS.map((tab) => {
        const selected = tab.key === active;
        const tint = selected ? c.text : c.muted;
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
            style={({ pressed }) => [styles.tab, pressed && styles.pressed]}
          >
            {/* Android drops a view with no background, then builds it from the new background alone, without the radius. */}
            <View
              collapsable={false}
              style={[styles.pill, selected && styles.pillOn]}
            >
              <TabIcon
                tab={tab.key}
                color={tint}
                knockout={selected ? c.secondary : c.surface}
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

/** Small line icons drawn from views, so the bar needs no icon font. */
function TabIcon({
  tab,
  color,
  knockout,
}: {
  tab: TabKey;
  color: string;
  /** The colour behind the icon, for the gap where two shapes overlap. */
  knockout: string;
}) {
  const box = { width: 24, height: 24 } as const;
  const hidden = {
    importantForAccessibility: "no-hide-descendants",
    accessibilityElementsHidden: true,
  } as const;
  if (tab === "workout")
    return (
      <View
        {...hidden}
        style={[box, { flexDirection: "row", alignItems: "center" }]}
      >
        <View style={[bar(color, 3, 10), { marginLeft: 1 }]} />
        <View style={bar(color, 4, 16)} />
        <View style={[bar(color, 6, 2.5), { borderRadius: 0 }]} />
        <View style={bar(color, 4, 16)} />
        <View style={bar(color, 3, 10)} />
      </View>
    );
  if (tab === "routines")
    return (
      <View {...hidden} style={[box, { justifyContent: "center", gap: 4 }]}>
        {[0, 1, 2].map((i) => (
          <View
            key={i}
            style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <View style={dot(color, 4)} />
            <View style={bar(color, i === 2 ? 10 : 15, 2.5)} />
          </View>
        ))}
      </View>
    );
  if (tab === "friends")
    return (
      <View {...hidden} style={box}>
        <View
          style={[dot(color, 8), { position: "absolute", left: 3, top: 3 }]}
        />
        <View
          style={[
            shoulders(color, 13),
            { position: "absolute", left: 0, top: 13 },
          ]}
        />
        <View
          style={[
            dot(color, 7),
            {
              position: "absolute",
              right: 2,
              top: 5,
              borderWidth: 1.5,
              borderColor: knockout,
            },
          ]}
        />
        <View
          style={[
            shoulders(color, 10),
            { position: "absolute", right: 0, top: 14, opacity: 0.75 },
          ]}
        />
      </View>
    );
  return (
    <View {...hidden} style={[box, { justifyContent: "center", gap: 5 }]}>
      {[14, 5, 10].map((x) => (
        <View key={x} style={{ height: 6, justifyContent: "center" }}>
          <View style={bar(color, 20, 2)} />
          <View
            style={[
              dot(color, 6),
              {
                position: "absolute",
                left: x - 3,
                borderWidth: 1.5,
                borderColor: knockout,
              },
            ]}
          />
        </View>
      ))}
    </View>
  );
}

const bar = (color: string, width: number, height: number) => ({
  width,
  height,
  borderRadius: Math.min(width, height) / 2,
  backgroundColor: color,
});
const dot = (color: string, size: number) => ({
  width: size,
  height: size,
  borderRadius: size / 2,
  backgroundColor: color,
});
const shoulders = (color: string, width: number) => ({
  width,
  height: width * 0.55,
  borderTopLeftRadius: width / 2,
  borderTopRightRadius: width / 2,
  backgroundColor: color,
});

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
  pressed: { opacity: 0.6 },
  pill: {
    width: 56,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  pillOn: { backgroundColor: c.secondary },
  label: { fontSize: 13, fontWeight: "500", color: c.muted },
  labelOn: { fontWeight: "700", color: c.text },
}));
