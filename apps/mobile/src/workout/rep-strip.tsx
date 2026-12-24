import { type RefObject, useEffect, useMemo, useRef } from "react";
import { FlatList, useWindowDimensions } from "react-native";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { MAX_REPS, REPS_IN_VIEW, repStart } from "./logic";

const COUNTS = Array.from({ length: MAX_REPS }, (_, i) => i + 1);
const GAP = 8;
/** The deck's side padding. The strip scrolls through it, so the next counts peek in at both ends. */
const SIDE = 16;

/**
 * The rep counts, five in view and the rest a scroll away. A tap picks one and
 * never moves the strip, so no number shifts under a finger. It scrolls by
 * itself only for reps that came from elsewhere and are out of view.
 */
export function RepStrip(props: {
  /** The first count in view. The deck keeps it while the strip is gone. */
  at: RefObject<number>;
  reps: number | null;
  onPick(reps: number): Promise<boolean>;
}) {
  const styles = useStyles();
  const { at, reps, onPick } = props;
  const still = useReduceMotion() !== false;
  const { width: screen } = useWindowDimensions();
  const width =
    (screen - 2 * (SIDE + GAP) - (REPS_IN_VIEW - 1) * GAP) / REPS_IN_VIEW;
  const step = width + GAP;
  const list = useRef<FlatList<number>>(null);
  // Where the list starts, so its first frame is already right. A later change would scroll it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reps` moves the strip in the effect below
  const start = useMemo(() => {
    const index = Math.round(repStart(at.current, reps)) - 1;
    return { index, offset: { x: index * step, y: 0 } };
  }, [step]);
  // A count that only peeks in can be tapped too, and stays where it is.
  const tapped = useRef<number | null>(null);

  // The width it has been laid out for. A scroll from before that wouldn't last.
  const placed = useRef(0);

  const follow = () => {
    const next = repStart(at.current, reps);
    if (placed.current !== step || next === at.current) return;
    at.current = next;
    list.current?.scrollToOffset({
      offset: (next - 1) * step,
      animated: !still,
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new reps move the strip
  useEffect(() => {
    const own = reps === tapped.current;
    tapped.current = null;
    if (!own) follow();
  }, [reps]);

  const pick = async (n: number) => {
    if (n !== reps) tapped.current = n;
    if (!(await onPick(n))) tapped.current = null;
  };

  return (
    <FlatList
      // A new width puts every count somewhere else.
      key={step}
      ref={list}
      testID="rep-strip"
      horizontal
      showsHorizontalScrollIndicator={false}
      data={COUNTS}
      extraData={reps}
      keyExtractor={String}
      initialNumToRender={REPS_IN_VIEW + 2}
      initialScrollIndex={start.index}
      contentOffset={start.offset}
      // Without the side padding, so that scrolling to a count leaves the padding before it.
      getItemLayout={(_, index) => ({
        length: step,
        offset: index * step,
        index,
      })}
      onContentSizeChange={() => {
        // The web has no `contentOffset`.
        if (placed.current !== step)
          list.current?.scrollToOffset({
            offset: start.offset.x,
            animated: false,
          });
        placed.current = step;
        follow();
      }}
      snapToInterval={step}
      onScroll={(e) => {
        // Rounded, because phones scroll by whole pixels.
        const first = e.nativeEvent.contentOffset.x / step + 1;
        at.current = Math.round(first * 10) / 10;
      }}
      scrollEventThrottle={16}
      style={styles.strip}
      contentContainerStyle={styles.content}
      renderItem={({ item: n }) => (
        <Pressable
          style={[styles.rep, { width }, n === reps && styles.repOn]}
          haptic="tick"
          onPress={() => void pick(n)}
          accessibilityRole="button"
          accessibilityState={{ selected: n === reps }}
          accessibilityLabel={`${n} reps`}
        >
          <Text
            style={[styles.repText, n === reps && styles.repTextOn]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {n}
          </Text>
        </Pressable>
      )}
    />
  );
}

const useStyles = themedStyles((c) => ({
  strip: { marginHorizontal: -SIDE },
  // The extra gap at both ends lines the first count up like any other.
  content: { paddingLeft: SIDE + GAP, paddingRight: SIDE },
  // Not a `gap`, which would also go around the list's spacers for counts it hasn't drawn.
  rep: {
    marginRight: GAP,
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
  },
  repOn: { backgroundColor: c.primary },
  repText: { fontSize: 20, fontWeight: "600", color: c.muted },
  repTextOn: { color: c.onPrimary },
}));
