import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  type LayoutRectangle,
  ScrollView,
  type ScrollViewInstance,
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
/** Room to spare for each label. Android rounds to whole pixels, and cuts a label that's a fraction of one short. */
const SPARE = 1;
const SLIDE_MS = 220;
/** The page's, for a row that scrolls to its edges. */
const MARGIN = 16;

/**
 * One choice out of a few: a rounded track with a pill on the chosen one, which
 * slides when the choice changes. The look follows T3 Code's usage tab.
 *
 * The choices share the width evenly. When a label needs more than its share,
 * each gets what its label needs, and when one row can't hold them they stack.
 * With `scrolls` that row runs from edge to edge of the page and scrolls instead,
 * for names you make up, which can be many and long.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  scrolls = false,
}: {
  options: readonly {
    value: T;
    label: string;
    icon?: IconName;
    /** What a screen reader says for a short label: "Pounds" for lb. */
    spoken?: string;
  }[];
  value: T;
  onChange: (value: T) => void;
  /** What the choice is, for screen readers: "Time range". */
  label: string;
  scrolls?: boolean;
}) {
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const still = useReduceMotion() !== false;

  // A segment can't say how wide its label wants to be: on a phone it only offers the label its own share. So a hidden row with room for all of them does.
  const [track, setTrack] = useState(0);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const nameOf = (o: { label: string }) => `${fontScale} ${o.label}`;
  const fit = useRef<Fit>("even");
  const wants = options.map((o) => widths[nameOf(o)]);
  // Until a new label has been measured, the row stays as it was.
  if (track > 0 && wants.every((w) => w !== undefined))
    fit.current = fitFor(track, wants);
  const over = fit.current === "stacked";
  const stacked = over && !scrolls;
  const boxes = useRef(new Map<T, LayoutRectangle>());

  // The chosen segment draws the pill itself. A second one covers the way there, so it's always in the right place at rest.
  const [shown, setShown] = useState(value);
  const [slide, setSlide] = useState<Slide | null>(null);
  const setOff = useRef(0);
  if (shown !== value) {
    // A second tap picks the pill up from where it is.
    const from = slide
      ? whereIs(slide, setOff.current)
      : boxes.current.get(shown);
    const to = boxes.current.get(value);
    setShown(value);
    setSlide(from && to && !still ? { from, to, at: Date.now() } : null);
  }

  // The choice is in sight, also once the labels have their widths.
  const row = useRef<ScrollViewInstance>(null);
  const seen = useRef("");
  const look = (animated: boolean) => {
    const box = boxes.current.get(value);
    if (!scrolls || !over || !box) return;
    const now = `${value} ${box.x} ${box.width} ${track}`;
    if (seen.current === now) return;
    seen.current = now;
    row.current?.scrollTo({
      x: Math.max(0, box.x + box.width / 2 - track / 2),
      animated,
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: another choice, by a tap or from outside
  useEffect(() => look(!still), [value]);

  const control = (
    <View
      style={[styles.control, stacked && styles.stack, scrolls && styles.inRow]}
      accessibilityRole="tablist"
      accessibilityLabel={label}
      onLayout={
        scrolls ? undefined : (e) => setTrack(e.nativeEvent.layout.width)
      }
    >
      <View style={styles.track} />
      {slide && (
        <SlidingPill
          key={slide.at}
          from={slide.from}
          to={slide.to}
          onStart={() => {
            setOff.current = Date.now();
          }}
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
              const box = e.nativeEvent.layout;
              const old = boxes.current.get(o.value);
              boxes.current.set(o.value, box);
              // The row changed under a moving pill, as when the phone turns. Clearing nothing isn't free: React would replay it over the next slide.
              if (
                slide &&
                old &&
                (old.x !== box.x || old.y !== box.y || old.width !== box.width)
              )
                setSlide(null);
              if (o.value === value) look(false);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.spoken ?? o.label}
            style={[
              styles.segment,
              !stacked && styles[fit.current === "even" ? "even" : "fitted"],
            ]}
          >
            <View style={[styles.fill, on && !slide && styles.pill]}>
              <Label
                option={o}
                on={on}
                lines={stacked ? undefined : 1}
                short={scrolls}
              />
            </View>
          </Pressable>
        );
      })}
      <View
        style={styles.hidden}
        pointerEvents="none"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={styles.roomy}>
          {options.map((o) => (
            <View
              // Two folders can have the same name.
              key={`${o.value} ${nameOf(o)}`}
              testID={`width of ${o.label}`}
              onLayout={(e) => {
                const { width } = e.nativeEvent.layout;
                setWidths((now) =>
                  now[nameOf(o)] === width
                    ? now
                    : { ...now, [nameOf(o)]: width },
                );
              }}
            >
              <Label option={o} on={false} lines={1} short={scrolls} />
            </View>
          ))}
        </View>
      </View>
    </View>
  );
  if (!scrolls) return control;
  return (
    <View
      style={styles.edges}
      onLayout={(e) => setTrack(e.nativeEvent.layout.width - 2 * MARGIN)}
    >
      <ScrollView
        ref={row}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {control}
      </ScrollView>
    </View>
  );
}

type Fit = "even" | "fitted" | "stacked";

function fitFor(track: number, labels: readonly number[]): Fit {
  const room = track - 2 * INSET;
  const each = labels.map((w) => w + 2 * PADDING + SPARE);
  if (each.length * Math.max(...each) <= room) return "even";
  return each.reduce((sum, w) => sum + w, 0) <= room ? "fitted" : "stacked";
}

function Label({
  option,
  on,
  lines,
  short,
}: {
  option: { label: string; icon?: IconName };
  on: boolean;
  lines: number | undefined;
  /** Cuts a very long one off, so others stay in sight. */
  short: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={styles.content}>
      {option.icon && (
        <Icon name={option.icon} size="small" color={on ? "text" : "muted"} />
      )}
      <Text
        style={[styles.label, on && styles.labelOn, short && styles.short]}
        numberOfLines={lines}
      >
        {option.label}
      </Text>
    </View>
  );
}

interface Slide {
  from: LayoutRectangle;
  to: LayoutRectangle;
  /** When it was asked for. It sets off once it has rendered. */
  at: number;
}

const EASE = Easing.out(Easing.cubic);

function whereIs({ from, to }: Slide, setOff: number): LayoutRectangle {
  const way = EASE(Math.min(1, (Date.now() - setOff) / SLIDE_MS));
  const go = (a: number, b: number) => a + (b - a) * way;
  return {
    x: go(from.x, to.x),
    y: go(from.y, to.y),
    width: go(from.width, to.width),
    height: go(from.height, to.height),
  };
}

/** The pill on its way. It runs on the native driver, so a chart redrawing underneath can't hold it up. */
function SlidingPill({
  from,
  to,
  onStart,
  onEnd,
}: Omit<Slide, "at"> & { onStart: () => void; onEnd: () => void }) {
  const styles = useStyles();
  const [way] = useState(() => new Animated.Value(0));
  const end = useRef(onEnd);
  end.current = onEnd;
  const start = useRef(onStart);
  start.current = onStart;
  useEffect(() => {
    const run = Animated.timing(way, {
      toValue: 1,
      duration: SLIDE_MS,
      easing: EASE,
      useNativeDriver: true,
    });
    start.current();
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
  // A ScrollView clips, so there the touch area takes its room and `edges` gives it back.
  inRow: { flexGrow: 1, marginVertical: 0 },
  edges: { marginVertical: -TOUCH },
  row: { flexGrow: 1, paddingHorizontal: MARGIN },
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
  hidden: { position: "absolute", width: 0, height: 0, overflow: "hidden" },
  roomy: {
    position: "absolute",
    flexDirection: "row",
    width: 4000,
    opacity: 0,
  },
  pill: { borderRadius: 17, backgroundColor: pillColor(c, dark) },
  sliding: { position: "absolute" },
  // One weight for both, so a label keeps its width while the pill moves.
  label: { flexShrink: 1, fontSize: 14, fontWeight: "600", color: c.muted },
  short: { maxWidth: 200 },
  labelOn: { color: c.text },
}));
