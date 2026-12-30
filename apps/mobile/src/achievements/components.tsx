import type { Achievement } from "@lite/core";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useRef } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { inkOn } from "@/ui/color-math";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { ScreenNavigationBar } from "@/ui/navigation-bar";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  type Amount,
  nameOf,
  nextText,
  plateOf,
  progressText,
  type Reached,
  reachedLabel,
  tierDetail,
  tierTitle,
  topTier,
} from "./logic";

/** The number's size on a plate 100 wide, so "2,800" and "10,100" stay inside the inner ring. */
const numberSize = (text: string): number =>
  text.length <= 2 ? 50 : text.length === 3 ? 42 : text.length <= 5 ? 32 : 27;

/** On a smaller plate the unit would be too small to read. The text beside it has the unit. */
const UNIT_FROM = 90;

/**
 * A weight plate. `reached` is accent, `ahead` is grey and fills up around
 * the rim, and `moment` is the dark one on the accent screen. Screen readers
 * skip it, so what is around it says the name and the progress.
 */
export function Plate({
  amount,
  size,
  look,
  fraction = 0,
}: {
  amount: Amount;
  size: number;
  look: "reached" | "ahead" | "moment";
  fraction?: number;
}) {
  const styles = useStyles();
  const of = (percent: number) => (size * percent) / 100;
  const ahead = look === "ahead";
  const ink = styles[`${look}Ink`];
  const ring = (radius: number, width: number, opacity: number) => ({
    position: "absolute" as const,
    top: of(50 - radius),
    left: of(50 - radius),
    width: of(radius * 2),
    height: of(radius * 2),
    borderRadius: of(radius),
    borderWidth: Math.max(1, of(width)),
    borderColor: ink.color,
    opacity,
  });
  const text = of(numberSize(amount.number));
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.plate,
        styles[look],
        { width: size, height: size, borderRadius: size / 2 },
      ]}
    >
      <View style={ahead ? ring(48.5, 5, 0.16) : ring(46.75, 1.5, 0.3)} />
      <View style={ring(37.75, 1.5, 0.22)} />
      {ahead && fraction > 0 && (
        <Rim size={size} inset={of(1.5)} width={of(5)} fraction={fraction} />
      )}
      <Text
        role="date"
        allowFontScaling={false}
        style={[ink, { fontSize: text, lineHeight: text }]}
      >
        {amount.number}
      </Text>
      {amount.unit && size >= UNIT_FROM && (
        <Text
          role="minimum"
          allowFontScaling={false}
          style={[ink, styles.strong, { fontSize: of(11), lineHeight: of(13) }]}
        >
          {amount.unit}
        </Text>
      )}
    </View>
  );
}

/**
 * The accent part of a rim, clockwise from the top. Each half of the circle is
 * a window, and half a ring turns into view behind it, so this needs no
 * drawing library.
 */
function Rim({
  size,
  inset,
  width,
  fraction,
}: {
  size: number;
  inset: number;
  width: number;
  fraction: number;
}) {
  const styles = useStyles();
  const box = size - inset * 2;
  const half = box / 2;
  const full = { position: "absolute" as const, width: box, height: box };
  const window = (right: boolean) => ({
    position: "absolute" as const,
    overflow: "hidden" as const,
    left: right ? half : 0,
    width: half,
    height: box,
  });
  const side = (right: boolean, turn: number) =>
    turn > 0 && (
      <View style={window(right)}>
        <View
          style={[
            full,
            { left: right ? -half : 0, transform: [{ rotate: `${turn}deg` }] },
          ]}
        >
          {/* The half ring on the other side, which the turn brings round. */}
          <View style={window(!right)}>
            <View
              style={[
                full,
                styles.rim,
                {
                  left: right ? 0 : -half,
                  borderRadius: half,
                  borderWidth: width,
                },
              ]}
            />
          </View>
        </View>
      </View>
    );
  const roundEnd = (turn: number) => (
    <View style={[full, { transform: [{ rotate: `${turn}deg` }] }]}>
      <View
        style={[
          styles.rimEnd,
          {
            left: half - width / 2,
            width,
            height: width,
            borderRadius: width / 2,
          },
        ]}
      />
    </View>
  );
  return (
    <View style={[full, { top: inset, left: inset }]}>
      {side(true, Math.min(fraction, 0.5) * 360)}
      {side(false, Math.max(fraction - 0.5, 0) * 360)}
      {roundEnd(0)}
      {/* Covers the hairline where the two halves meet. */}
      {fraction > 0.5 && roundEnd(180)}
      {roundEnd(fraction * 360)}
    </View>
  );
}

/** Three plates to a row, or two with large text. */
export function PlateGrid({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.grid}>{children}</View>;
}

/** A plate with its name and one line under it, that opens the achievement. */
function Tile({
  plate,
  name,
  line,
  label,
  onPress,
}: {
  plate: ReactNode;
  name: string;
  line: string | null;
  label: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.tile, large && styles.tileLarge]}
    >
      {plate}
      <Text role="small" style={styles.tileName}>
        {name}
      </Text>
      {line && (
        <Text role="minimum" style={styles.centre}>
          {line}
        </Text>
      )}
    </Pressable>
  );
}

/** One achievement in the collection: your highest plate, or a grey one that fills up. */
export function AchievementTile({
  achievement: a,
  onPress,
}: {
  achievement: Achievement;
  onPress: () => void;
}) {
  const top = topTier(a);
  const shown = top ?? a.tiers[0];
  if (!shown) return null;
  const progress = progressText(a);
  return (
    <Tile
      plate={
        <Plate
          size={92}
          amount={plateOf(a, shown)}
          look={top ? "reached" : "ahead"}
          fraction={a.next?.fraction ?? 0}
        />
      }
      name={nameOf(a)}
      line={progress}
      label={[nameOf(a), top && `Reached ${tierTitle(a, top)}`, progress]
        .filter(Boolean)
        .join(". ")}
      onPress={onPress}
    />
  );
}

/** The plates one workout reached, on its summary. */
export function ReachedPlates({
  title,
  reached,
  onOpen,
}: {
  title: string;
  reached: readonly Reached[];
  onOpen: (id: string) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.block}>
      <Text role="heading" accessibilityRole="header">
        {title}
      </Text>
      <PlateGrid>
        {reached.map((r) => {
          const name = tierTitle(r, r.tier);
          const next = nextText(r, r.tier);
          return (
            <Tile
              key={r.id}
              plate={
                <Plate size={92} amount={plateOf(r, r.tier)} look="reached" />
              }
              name={name}
              line={next}
              label={[name, next].filter(Boolean).join(". ")}
              onPress={() => onOpen(r.id)}
            />
          );
        })}
      </PlateGrid>
    </View>
  );
}

const DROP_MS = 420;

/**
 * Right after Finish, once: the plate drops in, lands with one buzz and a ring
 * that spreads out, and the words follow. With "Remove animations" it is in
 * place from the start. The summary isn't mounted under it, so a screen reader
 * finds only this.
 */
export function Moment({
  reached,
  onClose,
}: {
  reached: readonly Reached[];
  onClose: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reduce = useReduceMotion();
  const drop = useRef(new Animated.Value(0)).current;
  const hit = useRef(new Animated.Value(0)).current;
  const words = useRef(new Animated.Value(0)).current;
  const landed = useRef(false);
  const label = reachedLabel(reached);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(label);
  }, [label]);
  useEffect(() => {
    // Null until the system says whether motion is fine.
    if (reduce === null || landed.current) return;
    const land = () => {
      landed.current = true;
      Haptic.phase();
    };
    const inPlace = () => {
      for (const value of [drop, hit, words]) value.setValue(1);
    };
    if (reduce) {
      inPlace();
      return land();
    }
    const run = (
      value: Animated.Value,
      duration: number,
      easing: (t: number) => number,
      delay = 0,
    ) =>
      Animated.timing(value, {
        toValue: 1,
        duration,
        delay,
        easing,
        useNativeDriver: true,
      });
    // Speeds up on the way down, like something heavy.
    const fall = run(drop, DROP_MS, Easing.in(Easing.quad));
    const settle = Animated.parallel([
      run(hit, 450, Easing.out(Easing.cubic)),
      run(words, 350, Easing.out(Easing.cubic), 80),
    ]);
    fall.start(({ finished }) => {
      if (!finished) return;
      land();
      settle.start();
    });
    return () => {
      fall.stop();
      settle.stop();
      // If "Remove animations" goes on halfway, nothing may stay hidden.
      inPlace();
    };
  }, [reduce, drop, hit, words]);

  const [first, ...rest] = reached;
  if (!first) return null;
  const size = Math.min(270, width * 0.7, height * 0.36);
  const detail = [
    tierDetail(first, first.tier, "kg"),
    nextText(first, first.tier),
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <View style={styles.screen}>
      <StatusBar style={inkOn(c.accent) === "#000000" ? "dark" : "light"} />
      <ScreenNavigationBar color={c.accent} />
      <ScrollView
        contentContainerStyle={[
          styles.momentScroll,
          { paddingTop: insets.top + 28 },
        ]}
      >
        <Text role="heading" style={styles.onAccent} accessibilityRole="header">
          Reached today
        </Text>
        <View style={[styles.stage, { width: size, height: size }]}>
          <Animated.View
            style={[
              styles.shock,
              {
                borderRadius: size / 2,
                opacity: hit.interpolate({
                  inputRange: [0, 0.01, 1],
                  outputRange: [0, 0.5, 0],
                }),
                transform: [
                  {
                    scale: hit.interpolate({
                      inputRange: [0, 1],
                      outputRange: [1, 1.5],
                    }),
                  },
                ],
              },
            ]}
          />
          <Animated.View
            style={{
              opacity: reduce === null ? 0 : 1,
              transform: [
                {
                  translateY: drop.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-height * 0.7, 0],
                  }),
                },
                {
                  rotate: drop.interpolate({
                    inputRange: [0, 1],
                    outputRange: ["-70deg", "0deg"],
                  }),
                },
                // It gives a little as it lands.
                {
                  scale: hit.interpolate({
                    inputRange: [0, 0.25, 0.6, 1],
                    outputRange: [1, 0.94, 1.02, 1],
                  }),
                },
              ],
            }}
          >
            <Plate
              size={size}
              amount={plateOf(first, first.tier)}
              look="moment"
            />
          </Animated.View>
        </View>
        <Animated.View
          style={[
            styles.words,
            {
              opacity: words,
              transform: [
                {
                  translateY: words.interpolate({
                    inputRange: [0, 1],
                    outputRange: [16, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <Text style={styles.momentTitle}>{tierTitle(first, first.tier)}</Text>
          {detail !== "" && (
            <Text style={[styles.onAccent, styles.centre]}>{detail}</Text>
          )}
          {rest.length > 0 && (
            <View style={styles.extras}>
              {rest.map((r) => {
                const next = nextText(r, r.tier);
                return (
                  <View key={r.id} style={styles.extra}>
                    <Plate
                      size={64}
                      amount={plateOf(r, r.tier)}
                      look="moment"
                    />
                    <View style={styles.shrink}>
                      <Text role="heading" style={styles.onAccent}>
                        {tierTitle(r, r.tier)}
                      </Text>
                      {next && (
                        <Text role="small" style={styles.onAccent}>
                          {next}
                        </Text>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </Animated.View>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
        <Pressable
          haptic="none"
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="See the workout"
          style={styles.button}
        >
          <Text style={styles.buttonText}>See the workout</Text>
        </Pressable>
      </View>
    </View>
  );
}

// Every use of the accent for achievements is here.
const useStyles = themedStyles((c) => ({
  strong: { fontWeight: "600" },
  centre: { textAlign: "center" },
  shrink: { flexShrink: 1 },
  plate: { alignItems: "center", justifyContent: "center" },
  reached: { backgroundColor: c.accent },
  reachedInk: { color: c.onAccent },
  ahead: { backgroundColor: c.secondary },
  aheadInk: { color: c.text },
  moment: { backgroundColor: c.onAccent },
  momentInk: { color: c.accent },
  rim: { borderColor: c.accent },
  rimEnd: { position: "absolute", top: 0, backgroundColor: c.accent },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 18 },
  tile: { width: "33.33%", alignItems: "center", paddingHorizontal: 4 },
  tileLarge: { width: "50%" },
  tileName: {
    marginTop: 8,
    textAlign: "center",
    fontWeight: "600",
    color: c.text,
  },
  block: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
    borderTopWidth: 1,
    borderColor: c.line,
  },
  screen: { flex: 1, backgroundColor: c.accent },
  onAccent: { color: c.onAccent },
  momentScroll: {
    flexGrow: 1,
    alignItems: "center",
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  stage: { marginTop: 32, marginBottom: 24 },
  shock: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderWidth: 6,
    borderColor: c.onAccent,
  },
  words: { alignSelf: "stretch", alignItems: "center", gap: 8 },
  momentTitle: {
    fontSize: 34,
    lineHeight: 38,
    fontWeight: "600",
    textAlign: "center",
    color: c.onAccent,
  },
  extras: { marginTop: 20, gap: 14, maxWidth: "100%" },
  extra: { flexDirection: "row", alignItems: "center", gap: 14 },
  footer: { paddingHorizontal: 16, paddingTop: 12 },
  button: {
    minHeight: 56,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.onAccent,
  },
  // `onAccent` is near black in some themes and near white in others.
  buttonText: { fontWeight: "600", color: inkOn(c.onAccent) },
}));
