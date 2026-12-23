import { type Href, router, usePathname } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { useReduceMotion } from "@/friends/components";
import { Haptic } from "@/ui/haptic";
import { TABS, type TabKey, tabForPath } from "@/ui/tab-paths";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { REST_NAMES, setSession, useRest, useSession } from "@/workout/session";
import { Glyph, type GlyphName } from "./glyph";
import { bare, heft } from "./load";
import { BarSide } from "./pegs";
import { usePan } from "./use-pan";

const GLYPHS: Record<TabKey, GlyphName> = {
  workout: "bar",
  routines: "rack",
  friends: "people",
  settings: "locker",
};

/**
 * Home stays mounted at the bottom of the stack. From home a tab is pushed on
 * top, between tabs the current one is replaced, and home pops back. So the
 * stack is at most home plus one tab, and back on a tab goes home.
 */
function go(from: TabKey, to: TabKey, path: string) {
  const href = path as Href;
  if (to === "workout") router.dismissTo(href);
  else if (from === "workout") router.push(href);
  else router.replace(href);
}

/** The four places in the gym, on a bar across the bottom. Slide the collar along it, or tap a place. */
function Rail() {
  const active = tabForPath(usePathname());
  const styles = useStyles();
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const reduce = useReduceMotion() !== false;
  const [width, setWidth] = useState(0);
  const step = width / TABS.length;
  const at = Math.max(
    0,
    TABS.findIndex((t) => t.key === active),
  );
  const x = useRef(new Animated.Value(0)).current;
  const over = useRef(at);
  const from = useRef(0);
  const settle = (i: number) => {
    if (reduce) return x.setValue(i * step);
    Animated.spring(x, {
      toValue: i * step,
      stiffness: 380,
      damping: 28,
      mass: 1,
      useNativeDriver: true,
    }).start();
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves when the place or the width changes
  useEffect(() => {
    over.current = at;
    settleRef.current(at);
  }, [at, width]);
  const stopAt = (px: number) =>
    Math.min(TABS.length - 1, Math.max(0, Math.round(px / step)));
  const pan = usePan({
    axis: "x",
    onStart: () => {
      from.current = at * step;
      x.stopAnimation();
    },
    onMove: ({ dx }) => {
      const px = Math.min(
        (TABS.length - 1) * step,
        Math.max(0, from.current + dx),
      );
      x.setValue(px);
      const i = stopAt(px);
      if (i === over.current) return;
      over.current = i;
      Haptic.click();
    },
    onEnd: ({ dx }, cancelled) => {
      const i = cancelled ? at : stopAt(from.current + dx);
      settle(i);
      const tab = TABS[i];
      if (tab && active && tab.key !== active) go(active, tab.key, tab.path);
    },
  });
  if (active === null) return null;
  return (
    <View
      style={[styles.rail, { paddingBottom: bottom }]}
      accessibilityRole="tablist"
    >
      <View
        {...pan}
        style={styles.track}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      >
        <View style={styles.steel} pointerEvents="none" />
        {width > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.collar,
              { left: step / 2 - 34, transform: [{ translateX: x }] },
            ]}
          >
            <View style={styles.lever} />
          </Animated.View>
        )}
        {TABS.map((tab) => {
          const on = tab.key === active;
          return (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityLabel={tab.label}
              accessibilityState={{ selected: on }}
              onPress={() => {
                if (on) return;
                Haptic.click();
                go(active, tab.key, tab.path);
              }}
              style={styles.place}
            >
              <Glyph
                name={GLYPHS[tab.key]}
                size={28}
                color={on ? c.onPrimary : c.text}
              />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** The workout you stepped away from, still loaded. Tap it or pull it up to get back under it. */
function Parked() {
  const { running, rest } = useSession();
  const path = usePathname();
  const tab = tabForPath(path);
  const styles = useStyles();
  const app = useAppStore();
  const { bottom } = useSafeAreaInsets();
  const state = useRest(rest);
  const y = useRef(new Animated.Value(0)).current;
  const back = () => {
    Haptic.lift(heft(running?.grams ?? 0));
    setSession({ parked: false });
    if (tab !== "workout") router.dismissTo("/");
  };
  const pan = usePan({
    axis: "y",
    onMove: ({ dy }) => y.setValue(Math.min(0, Math.max(-60, dy))),
    onEnd: ({ dy }, cancelled) => {
      y.setValue(0);
      if (!cancelled && dy < -28) back();
    },
  });
  // On home it's the bar in the rack, so the rail doesn't say it twice.
  if (!running || tab === "workout") return null;
  // An empty workout has nothing to count yet.
  const left = running.total > 0 ? `${running.done}/${running.total}` : "";
  const ready = state !== null && state.phase !== "resting";
  return (
    <Animated.View {...pan} style={{ transform: [{ translateY: y }] }}>
      <Pressable
        onPress={back}
        accessibilityRole="button"
        accessibilityLabel={`Back to your workout. ${running.exercise}${left ? `, ${left} sets` : ""}${state ? `, ${REST_NAMES[state.phase]} ${state.label}` : ""}`}
        style={({ pressed }) => [
          styles.parked,
          tab === null && { paddingBottom: 10 + bottom },
          pressed && styles.sunk,
        ]}
      >
        <View style={styles.tab} />
        <BarSide
          grams={running.grams}
          unit={app.weightUnit}
          height={40}
          width={104}
        />
        <View style={styles.flex}>
          <Text style={styles.name} numberOfLines={1}>
            {running.exercise}
          </Text>
          {running.total > 0 && (
            <Text style={styles.load}>
              {bare(running.grams, app.weightUnit)} × {running.reps}
            </Text>
          )}
        </View>
        <Text style={[styles.time, ready && styles.ready]}>
          {state?.label ?? left}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

export function Nav() {
  const path = usePathname();
  const { running, parked } = useSession();
  // Under the bar there's only the bar.
  if (running && !parked && tabForPath(path) === "workout") return null;
  return (
    <>
      <Parked />
      <Rail />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  rail: { paddingHorizontal: 14 },
  track: { height: 76, flexDirection: "row", alignItems: "center" },
  steel: {
    position: "absolute",
    left: -14,
    right: -14,
    height: 16,
    backgroundColor: c.well,
  },
  collar: {
    position: "absolute",
    width: 68,
    height: 52,
    borderRadius: 9,
    alignItems: "center",
    backgroundColor: c.primary,
  },
  lever: {
    position: "absolute",
    top: -7,
    width: 18,
    height: 9,
    borderRadius: 3,
    backgroundColor: c.primary,
  },
  place: {
    flex: 1,
    height: 76,
    alignItems: "center",
    justifyContent: "center",
  },
  parked: {
    minHeight: 68,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: c.primary,
  },
  sunk: { opacity: 0.85 },
  tab: {
    position: "absolute",
    top: 5,
    left: "50%",
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.muted,
  },
  name: { fontSize: 17, color: c.onPrimary },
  load: { fontSize: 22, fontWeight: "800", color: c.onPrimary },
  time: { fontSize: 38, fontWeight: "800", color: c.onPrimary },
  /** Rest is up: the digits flip over. */
  ready: {
    color: c.primary,
    backgroundColor: c.onPrimary,
    borderRadius: 8,
    paddingHorizontal: 10,
    overflow: "hidden",
  },
}));
