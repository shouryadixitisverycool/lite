import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  I18nManager,
  PixelRatio,
  ScrollView,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { countLabel } from "@/friends/stats";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { MAX_REPS, REPS_IN_VIEW, repStart } from "./logic";

const GAP = 8;
/** The deck's side padding. The strip scrolls through it, so the next counts peek in at both ends. */
const SIDE = 16;
/** Counts drawn on either side of the ones in view, for a flick. */
const SPARE = 10;

/** Where the strip is. The deck keeps it while the number pad covers the strip. */
export interface StripPlace {
  /** The first count in view. */
  first: number;
  /** The reps when it got there. */
  reps: number | null;
}

/**
 * The rep counts, five in view and the rest a scroll away. A tap picks one and
 * never moves the strip, so no number shifts under a finger. It scrolls by
 * itself only for reps that came from elsewhere and are out of view.
 */
export function RepStrip(props: {
  place: RefObject<StripPlace>;
  reps: number | null;
  onPick(reps: number): Promise<boolean>;
  /** A finger started or stopped pulling the strip. */
  onDrag(down: boolean): void;
}) {
  const styles = useStyles();
  const { place, reps, onPick } = props;
  const still = useReduceMotion() !== false;
  const { width: screen } = useWindowDimensions();
  // Whole pixels, so that every count stops at the same place.
  const step = PixelRatio.roundToNearestPixel(
    (screen - 2 * SIDE - GAP) / REPS_IN_VIEW,
  );
  const total = 2 * SIDE + GAP + MAX_REPS * step;
  const scroller = useRef<ScrollViewInstance>(null);

  // Offsets count from the left, also where the counts run from the right.
  const flip = (x: number) => (I18nManager.isRTL ? total - screen - x : x);
  const offsetOf = (first: number) => flip((first - 1) * step);
  // On its way to `place`, which stays the end of it if the pad opens before then.
  const going = useRef(false);
  const move = (animated: boolean) => {
    going.current = animated;
    scroller.current?.scrollTo({ x: offsetOf(place.current.first), animated });
  };

  const [near, setNear] = useState(() => place.current.first);
  const from = Math.max(1, Math.floor(near) - SPARE);
  const to = Math.min(MAX_REPS, Math.ceil(near) + REPS_IN_VIEW + SPARE);

  // The width it has been laid out for. A scroll from before that wouldn't last.
  const placed = useRef(0);
  // A pull takes the finger from the counts, so it's tracked on its own.
  const hand = useRef({ down: false, dragging: false });
  const touch = (down: boolean) => {
    hand.current.down = down;
    // A touch stops the strip where it is.
    going.current = false;
  };
  // The counts tapped, until each shows up as the reps. Only those leave the
  // strip where it is, also one that just peeks in.
  const taps = useRef<number[]>([]);
  useEffect(() => {
    if (place.current.reps === reps) return;
    const tap = taps.current.indexOf(reps ?? 0);
    taps.current = tap < 0 ? [] : taps.current.slice(tap + 1);
    const { first } = place.current;
    // Nothing moves under a finger, nor when it lifts: you're looking for a count.
    const held = hand.current.down || hand.current.dragging;
    const next = tap < 0 && !held ? repStart(first, reps) : first;
    place.current = { first: next, reps };
    if (next === first) return;
    setNear(next);
    if (placed.current === step) move(!still);
  });

  const pick = async (n: number) => {
    taps.current.push(n);
    if (!(await onPick(n))) taps.current = taps.current.filter((t) => t !== n);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: only for the first frame, a later change would scroll it
  const start = useMemo(() => {
    // The pad can cover the strip in the middle of a flick, between two counts.
    place.current.first = Math.round(place.current.first);
    return { x: offsetOf(place.current.first), y: 0 };
  }, [step]);
  // Each on its own, because Android cuts an interval to whole pixels and drifts.
  const stops = useMemo(
    () =>
      Array.from({ length: MAX_REPS - REPS_IN_VIEW + 1 }, (_, i) => i * step),
    [step],
  );

  return (
    <ScrollView
      // A new width puts every count somewhere else.
      key={step}
      ref={scroller}
      testID="rep-strip"
      horizontal
      showsHorizontalScrollIndicator={false}
      contentOffset={start}
      onContentSizeChange={() => {
        if (placed.current === step) return;
        placed.current = step;
        // The web has no `contentOffset`, and the reps may have changed since.
        move(false);
      }}
      snapToOffsets={stops}
      decelerationRate="fast"
      onTouchStart={() => touch(true)}
      onTouchEnd={() => touch(false)}
      onTouchCancel={() => touch(false)}
      onScrollBeginDrag={() => {
        hand.current.dragging = true;
        going.current = false;
        props.onDrag(true);
      }}
      onScrollEndDrag={() => {
        hand.current.dragging = false;
        props.onDrag(false);
      }}
      onScroll={(e) => {
        if (placed.current !== step) return;
        // Rounded, because phones scroll by whole pixels.
        const first =
          Math.round((flip(e.nativeEvent.contentOffset.x) / step + 1) * 10) /
          10;
        if (Math.abs(first - place.current.first) <= 0.1) going.current = false;
        if (!going.current) place.current = { ...place.current, first };
        if (Math.abs(first - near) >= SPARE / 2) setNear(first);
      }}
      scrollEventThrottle={16}
      style={styles.strip}
    >
      <View style={{ width: total, height: HEIGHT }}>
        {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => (
          <Pressable
            key={n}
            style={[
              styles.rep,
              { width: step - GAP, start: SIDE + GAP + (n - 1) * step },
              n === reps && styles.repOn,
            ]}
            haptic="tick"
            onPress={() => void pick(n)}
            accessibilityRole="button"
            accessibilityState={{ selected: n === reps }}
            accessibilityLabel={countLabel(n, "rep")}
          >
            <Text
              style={[styles.repText, n === reps && styles.repTextOn]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {n}
            </Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

const HEIGHT = 56;

const useStyles = themedStyles((c) => ({
  strip: { marginHorizontal: -SIDE },
  rep: {
    position: "absolute",
    top: 0,
    height: HEIGHT,
    borderRadius: 8,
    backgroundColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
  },
  repOn: { backgroundColor: c.primary },
  repText: { fontSize: 20, fontWeight: "600", color: c.muted },
  repTextOn: { color: c.onPrimary },
}));
