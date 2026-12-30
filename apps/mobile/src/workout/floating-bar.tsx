import { type ReactNode, useEffect, useState } from "react";
import { Keyboard, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openTab, TAB_ICONS } from "@/ui/app-tab-bar";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { SwapIcon } from "@/ui/swap-icon";
import { TABS, type TabKey } from "@/ui/tab-paths";
import { themedStyles } from "@/ui/theme";
import { useStartButton } from "./start-button";

/** From the bar to the system's own bar, or to the edge of the screen. */
export const BELOW = 8;
/** Between the last row of a list and the bar. */
export const ABOVE = 12;
const HEIGHT = 56;
export const GAP = 8;
const PILL_MAX = 360;

/** As wide as the pill and its button, for the in-progress card above them. */
export const FLOATING_MAX = PILL_MAX + 12 + HEIGHT;

/** The in-progress card, with its border. */
const CARD = 58;

/** What the card alone covers before it's measured, on a screen with no tabs. */
export const cardRoom = (inset: number) => CARD + BELOW + inset;

/** The room a screen keeps for the bar before it's measured, with the in-progress card or without. */
export const floatingRoom = (inset: number, card: boolean) =>
  ABOVE + (card ? CARD + GAP : 0) + HEIGHT + BELOW + inset;

/** Where the in-progress card floats on a screen with no tabs: at the bottom, as wide as it is above them. */
export function FloatingCard({
  bottomInset,
  onRoom,
  children,
}: {
  bottomInset: number;
  /** Told how much of the screen it covers. */
  onRoom: (room: number) => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.over,
        {
          paddingBottom: BELOW + bottomInset,
          paddingLeft: 16 + insets.left,
          paddingRight: 16 + insets.right,
        },
      ]}
      pointerEvents="box-none"
      testID="floating-card"
      onLayout={(e) => onRoom(e.nativeEvent.layout.height)}
    >
      {children}
    </View>
  );
}

/**
 * The One UI bar: the four tabs as icons on a pill that floats over the
 * screen, and the start button beside it (`useStartButton`). The in-progress bar floats above it, passed as `children`.
 */
export function FloatingBar({
  active,
  bottomInset,
  onRoom,
  children,
}: {
  active: TabKey;
  bottomInset: number;
  /** Told how much of the screen it all covers. */
  onRoom: (room: number) => void;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const start = useStartButton();
  return (
    <View
      style={[
        styles.over,
        {
          paddingBottom: BELOW + bottomInset,
          paddingLeft: 16 + insets.left,
          paddingRight: 16 + insets.right,
        },
      ]}
      pointerEvents="box-none"
      testID="floating-bar"
      onLayout={(e) => onRoom(ABOVE + e.nativeEvent.layout.height)}
    >
      {children}
      <View style={styles.row} pointerEvents="box-none">
        <View style={styles.pill} accessibilityRole="tablist">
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
                {/* Not collapsable, so the selected one keeps its radius (see AppTabBar). */}
                <View
                  collapsable={false}
                  style={[styles.spot, selected && styles.spotOn]}
                >
                  <Icon
                    name={TAB_ICONS[tab.key]}
                    color={selected ? "text" : "muted"}
                  />
                </View>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          haptic={start.haptic}
          // Until the first read lands it isn't known what it does.
          disabled={start.icon === null}
          accessibilityRole="button"
          accessibilityLabel={start.spoken}
          accessibilityActions={
            start.longPressLabel
              ? [{ name: "longpress", label: start.longPressLabel }]
              : undefined
          }
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === "longpress") start.onLongPress?.();
          }}
          onPress={start.onPress}
          onLongPress={start.onLongPress}
          onPressIn={start.onPressIn}
          onPressOut={start.onPressOut}
          testID="floating-action"
          style={styles.action}
        >
          <SwapIcon name={start.icon} color="onAccent" />
        </Pressable>
      </View>
      {start.sheet}
    </View>
  );
}

export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    // iOS says so before the keyboard moves. Android says so only after.
    const when = Platform.OS === "ios" ? "Will" : "Did";
    const subs = [
      Keyboard.addListener(`keyboard${when}Show`, () => setUp(true)),
      Keyboard.addListener(`keyboard${when}Hide`, () => setUp(false)),
    ];
    return () => {
      for (const sub of subs) sub.remove();
    };
  }, []);
  return up;
}

const useStyles = themedStyles((c, dark) => {
  const lift = {
    boxShadow: `0 4px 16px rgba(0,0,0,${dark ? 0.5 : 0.16})`,
  };
  return {
    over: { position: "absolute", left: 0, right: 0, bottom: 0, gap: GAP },
    row: { flexDirection: "row", justifyContent: "center", gap: 12 },
    pill: {
      flex: 1,
      maxWidth: PILL_MAX,
      height: HEIGHT,
      flexDirection: "row",
      paddingHorizontal: 6,
      borderRadius: HEIGHT / 2,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.surface,
      ...lift,
    },
    tab: { flex: 1, alignItems: "center", justifyContent: "center" },
    spot: {
      alignSelf: "stretch",
      height: 42,
      borderRadius: 21,
      alignItems: "center",
      justifyContent: "center",
    },
    spotOn: { backgroundColor: c.secondary },
    action: {
      width: HEIGHT,
      height: HEIGHT,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.accent,
      ...lift,
    },
  };
});
