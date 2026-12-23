import { useEffect } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
} from "react-native-reanimated";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Box, type Faces } from "./box";
import { BLOCK_INK, HUES, type MuscleGroup } from "./muscles";
import { useStill } from "./reduce-motion";

const TALL = 330;
const DEEP = 14;
/** How far a tower goes on below the ground, so a bouncing one never lifts off it. */
const ROOT = 40;
const LABELS = 58;
const GAP = 8;
/** Narrower than this and a name stops being readable, so the row scrolls. */
const MIN_W = 68;
const MAX_W = 112;
const LOW = 62;

export interface Stand {
  id: string;
  rank: number;
  self: boolean;
  name: string;
  score: number;
  value: string;
  sub: string;
  spoken: string;
}

/** Everyone on the same ground. Taller is ahead, and yours is in ink. */
export function Podium({
  rows,
  group,
}: {
  rows: readonly Stand[];
  group?: MuscleGroup;
}) {
  const styles = useStyles();
  const c = useColors();
  const { width } = useWindowDimensions();
  const top = Math.max(1, ...rows.map((r) => r.score));
  const room = (width - 40 - GAP * (rows.length - 1)) / rows.length;
  const w = Math.round(Math.min(MAX_W, Math.max(MIN_W, room - DEEP)));
  const mine: Faces = { front: c.primary, top: c.muted, side: c.muted };
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      scrollEnabled={room - DEEP < MIN_W}
      style={styles.bleed}
      contentContainerStyle={styles.row}
    >
      {rows.map((r, i) => (
        <Tower
          key={r.id}
          row={r}
          w={w}
          h={Math.max(LOW, (r.score / top) * TALL)}
          faces={r.self ? mine : HUES[group ?? "other"]}
          ink={r.self ? c.onPrimary : BLOCK_INK}
          order={i}
        />
      ))}
    </ScrollView>
  );
}

/** Drawn at full height and slid down into the ground, so only its position animates. */
function Tower({
  row,
  w,
  h,
  faces,
  ink,
  order,
}: {
  row: Stand;
  w: number;
  h: number;
  faces: Faces;
  ink: string;
  order: number;
}) {
  const styles = useStyles();
  const still = useStill();
  const sunk = useSharedValue(still ? TALL - h : TALL);
  useEffect(() => {
    sunk.value = still
      ? TALL - h
      : withDelay(
          order * 45,
          withSpring(TALL - h, { stiffness: 170, damping: 20 }),
        );
  }, [h, still, order, sunk]);
  const rise = useAnimatedStyle(() => ({
    transform: [{ translateY: sunk.value }],
  }));
  return (
    <View
      style={{ width: w + DEEP }}
      accessible
      accessibilityLabel={`Rank ${row.rank}, ${row.name}, ${row.spoken}`}
    >
      <View style={styles.well}>
        <Animated.View style={rise}>
          <View style={styles.labels}>
            <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit>
              {row.value}
            </Text>
            <Text style={styles.sub} numberOfLines={1} adjustsFontSizeToFit>
              {row.sub}
            </Text>
          </View>
          <Box w={w} h={TALL + ROOT} deep={DEEP} faces={faces} />
        </Animated.View>
        <Text style={[styles.rank, { color: ink }]}>{row.rank}</Text>
      </View>
      <Text style={styles.name} numberOfLines={1}>
        {row.name}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  bleed: { marginHorizontal: -20, flexGrow: 0 },
  row: { paddingHorizontal: 20, gap: GAP },
  well: { height: LABELS + DEEP + TALL, overflow: "hidden" },
  labels: { height: LABELS, justifyContent: "flex-end", paddingBottom: 4 },
  value: {
    fontSize: 25,
    lineHeight: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  sub: { fontSize: 17, lineHeight: 20, color: c.muted, fontWeight: "600" },
  rank: {
    position: "absolute",
    left: 8,
    bottom: 6,
    fontSize: 44,
    lineHeight: 46,
    fontWeight: "800",
  },
  name: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: "800",
    borderTopWidth: 4,
    borderTopColor: c.text,
    paddingTop: 4,
  },
}));
