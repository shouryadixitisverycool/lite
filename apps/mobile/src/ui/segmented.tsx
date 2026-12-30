import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  type LayoutRectangle,
  useWindowDimensions,
  View,
} from "react-native";
import { Icon, type IconName } from "./icon";
import { Pressable } from "./pressable";
import { useReduceMotion } from "./reduce-motion";
import { Text, themedStyles } from "./theme";
import { pillColor } from "./themes";

/** Between the track's edge and the pill, as in T3 Code. */
const INSET = 3;
/** The track is 40 tall in a 48 touch area. */
const TOUCH = 4;
/** On each side of a label. */
const PADDING = 6;
const SLIDE_MS = 220;

/**
 * One choice out of a few: a rounded track with a pill on the chosen one, which
 * slides when the choice changes. The look follows T3 Code's usage tab.
 *
 * The choices share the width evenly. When a label needs more than its share,
 * each gets what its label needs, and when one row can't hold them they stack.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (value: T) => void;
  /** What the choice is, for screen readers: "Time range". */
  label: string;
}) {
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const still = useReduceMotion() !== false;

  // Labels never shrink in a row, so they say how wide it has to be. Stacked ones can wrap, so what they said last is kept, for these words at this size.
  const words = `${fontScale} ${options.map((o) => o.label).join("\n")}`;
  const [track, setTrack] = useState(0);
  const [needs, setNeeds] = useState({ words: "", even: 0, fitted: 0 });
  const tooWide = (width: number) =>
    track > 0 && needs.words === words && width > track + 0.5;
  const stacked = tooWide(needs.fitted);
  const fitted = tooWide(needs.even);
  const labels = useRef({ words: "", widths: new Map<T, number>() });
  const measure = (key: T, width: number) => {
    if (stacked) return;
    if (labels.current.words !== words)
      labels.current = { words, widths: new Map() };
    const { widths } = labels.current;
    widths.set(key, width);
    if (widths.size < options.length) return;
    const each = [...widths.values()].map((w) => w + 2 * PADDING);
    setNeeds({
      words,
      even: 2 * INSET + each.length * Math.max(...each),
      fitted: 2 * INSET + each.reduce((sum, w) => sum + w, 0),
    });
  };
  const boxes = useRef(new Map<T, LayoutRectangle>());

  // The chosen segment draws the pill itself. A second one covers the way there, so it's always in the right place at rest.
  const [shown, setShown] = useState(value);
  const [slide, setSlide] = useState<Slide | null>(null);
  if (shown !== value) {
    const from = boxes.current.get(shown);
    const to = boxes.current.get(value);
    setShown(value);
    setSlide(from && to && !still ? { from, to } : null);
  }

  return (
    <View
      style={[styles.control, stacked && styles.stack]}
      accessibilityRole="tablist"
      accessibilityLabel={label}
      onLayout={(e) => setTrack(e.nativeEvent.layout.width)}
    >
      <View style={styles.track} />
      {slide && (
        <SlidingPill
          key={`${slide.from.x} ${slide.from.y} ${slide.to.x} ${slide.to.y}`}
          {...slide}
          onEnd={() => setSlide((now) => (now === slide ? null : now))}
        />
      )}
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            haptic="tick"
            feedback="dim"
            key={o.value}
            onPress={() => onChange(o.value)}
            onLayout={(e) => {
              boxes.current.set(o.value, e.nativeEvent.layout);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            style={[
              styles.segment,
              !stacked && (fitted ? styles.fitted : styles.even),
            ]}
          >
            <View style={[styles.fill, on && !slide && styles.pill]}>
              <View
                style={[styles.content, !stacked && styles.whole]}
                onLayout={(e) => measure(o.value, e.nativeEvent.layout.width)}
              >
                {o.icon && (
                  <Icon
                    name={o.icon}
                    size="small"
                    color={on ? "text" : "muted"}
                  />
                )}
                <Text
                  style={[styles.label, on && styles.labelOn]}
                  numberOfLines={stacked ? undefined : 1}
                >
                  {o.label}
                </Text>
              </View>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

interface Slide {
  from: LayoutRectangle;
  to: LayoutRectangle;
}

/** The pill on its way. It runs on the native driver, so a chart redrawing underneath can't hold it up. */
function SlidingPill({ from, to, onEnd }: Slide & { onEnd: () => void }) {
  const styles = useStyles();
  const [way] = useState(() => new Animated.Value(0));
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const run = Animated.timing(way, {
      toValue: 1,
      duration: SLIDE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    run.start(({ finished }) => finished && end.current());
    return () => run.stop();
  }, [way]);
  const go = (start: number, stop: number) =>
    way.interpolate({ inputRange: [0, 1], outputRange: [start, stop] });
  return (
    <Animated.View
      testID="sliding-pill"
      style={[
        styles.pill,
        styles.sliding,
        {
          left: to.x,
          top: to.y + TOUCH + INSET,
          width: to.width,
          height: to.height - 2 * (TOUCH + INSET),
          transform: [
            // From centre to centre, because it scales around its own.
            { translateX: go(from.x - to.x + (from.width - to.width) / 2, 0) },
            {
              translateY: go(from.y - to.y + (from.height - to.height) / 2, 0),
            },
            { scaleX: go(from.width / to.width, 1) },
          ],
        },
      ]}
    />
  );
}

const useStyles = themedStyles((c, dark) => ({
  // The touch area reaches past the track without taking room. Leave 8 or more between two of these.
  control: {
    flexDirection: "row",
    marginVertical: -TOUCH,
    paddingHorizontal: INSET,
  },
  stack: { flexDirection: "column" },
  track: {
    position: "absolute",
    left: 0,
    right: 0,
    top: TOUCH,
    bottom: TOUCH,
    borderRadius: 20,
    backgroundColor: c.secondary,
  },
  segment: { minHeight: 48, paddingVertical: TOUCH + INSET },
  even: { flex: 1 },
  fitted: { flexGrow: 1, flexShrink: 0 },
  fill: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: PADDING,
    borderRadius: 17,
  },
  content: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: 6,
  },
  whole: { flexShrink: 0 },
  pill: { borderRadius: 17, backgroundColor: pillColor(c, dark) },
  sliding: { position: "absolute" },
  // One weight for both, so a label keeps its width while the pill moves.
  label: { flexShrink: 1, fontSize: 14, fontWeight: "600", color: c.muted },
  labelOn: { color: c.text },
}));
