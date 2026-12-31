// The exercises of a workout open and close like drawers. The list takes its
// final shape as a slide starts, and transforms play the way there: the rows
// under an exercise slide off its sets or back over them. So the slide runs
// without layout, and ends with nothing left to put in place.
import type { Uuid } from "@lite/core";
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  type LayoutChangeEvent,
  View,
  type ViewInstance,
} from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { sizeOf } from "@/ui/size-of";
import { themedStyles } from "@/ui/theme";

interface Part {
  /** 0 closed, 1 open. */
  at: Animated.Value;
  closed: number;
  open: number;
}

interface Slide {
  /** The one that opens. Null when the last open one closes. */
  to: Uuid | null;
  parts: ReadonlyMap<Uuid, Part>;
  /** How tall the list is once the slide is over, without the room for the deck at its end. */
  listHeight: number;
  /** Until then it stays at least this tall, so it can't jump to its new end. */
  hold: number;
}

interface Heads {
  closed: ViewInstance | null;
  open: ViewInstance | null;
}

type Shift = Animated.AnimatedNode | null;

export interface Drawers {
  /** Whose sets take up room in the list. */
  flow: Uuid | null;
  slide: Slide | null;
  /** Closed and open are both there: while it slides, and just before, to measure them. */
  both(id: Uuid): boolean;
  shiftOf(id: Uuid): Shift;
  /** How far everything under the last exercise is from its place. */
  endShift: Shift;
  place(id: Uuid, which: keyof Heads, view: ViewInstance | null): void;
}

const heightChange = (part: Part, open: boolean) =>
  open ? part.open - part.closed : part.closed - part.open;

/** How far an exercise's lower edge is from where the list has it. */
const edgeOf = (part: Part, open: boolean) => {
  const height = open ? part.open : part.closed;
  return part.at.interpolate({
    inputRange: [0, 1],
    outputRange: [part.closed - height, part.open - height],
  });
};

export function useEntryDrawers({
  openId,
  gone,
  ids,
  listHeight,
  onSlide,
}: {
  /** The exercise to have open. Null for none. */
  openId: Uuid | null;
  /** The list isn't on the screen, as in Zen. A slide can't go on without it, so it's over. */
  gone: boolean;
  ids: readonly Uuid[];
  /** How tall the list is now, without the room for the deck at its end, and that room. */
  listHeight(): { all: number; body: number; room: number };
  /** A slide starts, and this is how tall the list will be without that room. Null once it's over. */
  onSlide(listHeight: number | null): void;
}): Drawers {
  const still = useReduceMotion() !== false || gone;
  const [flow, setFlow] = useState(openId);
  const [slide, setSlide] = useState<Slide | null>(null);
  const heads = useRef(new Map<Uuid, Heads>());
  const latest = useRef({ openId, listHeight, onSlide });
  latest.current = { openId, listHeight, onSlide };
  if (still && (flow !== openId || slide)) {
    setFlow(openId);
    setSlide(null);
  }

  useLayoutEffect(() => {
    if (still || flow === openId) return;
    let stopped = false;
    const begin = (reached: ReadonlyMap<Uuid, number>) => {
      if (stopped) return;
      const parts = new Map<Uuid, Part>();
      for (const id of new Set([...reached.keys(), flow, openId])) {
        if (id === null) continue;
        const views = heads.current.get(id);
        const closed = sizeOf(views?.closed)?.height;
        const open = sizeOf(views?.open)?.height;
        // Deleted, or in a place that can't measure.
        if (!closed || !open) continue;
        const now = reached.get(id);
        const at =
          slide?.parts.get(id)?.at ?? new Animated.Value(id === flow ? 1 : 0);
        if (now !== undefined) at.setValue(now);
        parts.set(id, { at, closed, open });
      }
      setFlow(openId);
      if (parts.size === 0) return setSlide(null);
      const { all, body, room } = latest.current.listHeight();
      let next = slide?.listHeight ?? body;
      for (const [id, part] of parts) {
        if (id === flow) next += heightChange(part, false);
        if (id === openId) next += heightChange(part, true);
      }
      setSlide({
        to: openId,
        parts,
        listHeight: next,
        hold: Math.max(all, next + room),
      });
    };
    // Halfway through another slide, this one goes on from where that one is.
    const reached = new Map<Uuid, number>();
    if (!slide) begin(reached);
    else
      for (const [id, { at }] of slide.parts)
        at.stopAnimation((value) => {
          reached.set(id, value);
          if (reached.size < slide.parts.size) return;
          // Tapped back before the answer came: the slide that was there goes on.
          if (!stopped) begin(reached);
          else if (latest.current.openId === slide.to)
            setSlide((now) => (now === slide ? { ...now } : now));
        });
    return () => {
      stopped = true;
    };
  }, [still, flow, openId, slide]);

  useLayoutEffect(() => {
    latest.current.onSlide(slide?.listHeight ?? null);
    if (!slide) return;
    Animated.parallel(
      [...slide.parts].map(([id, { at }]) =>
        Animated.spring(at, {
          toValue: id === slide.to ? 1 : 0,
          bounciness: 0,
          restDisplacementThreshold: 0.001,
          restSpeedThreshold: 0.02,
          useNativeDriver: true,
        }),
      ),
    ).start(({ finished }) => {
      if (finished) setSlide((now) => (now === slide ? null : now));
    });
  }, [slide]);

  const order = ids.join();
  const shifts = useMemo(() => {
    const of = new Map<Uuid, Shift>();
    let sum: Shift = null;
    for (const id of order.split(",")) {
      of.set(id, sum);
      const part = slide?.parts.get(id);
      if (!part) continue;
      const edge = edgeOf(part, id === slide?.to);
      sum = sum ? Animated.add(sum, edge) : edge;
    }
    return { of, end: sum };
  }, [slide, order]);

  const measuring = !still && flow !== openId;
  return {
    flow,
    slide,
    both: (id) =>
      slide?.parts.has(id) === true ||
      (measuring && (id === flow || id === openId)),
    shiftOf: (id) => shifts.of.get(id) ?? null,
    endShift: shifts.end,
    place: useCallback((id, which, view) => {
      const views = heads.current.get(id) ?? { closed: null, open: null };
      views[which] = view;
      heads.current.set(id, views);
    }, []),
  };
}

const moved = (shift: Shift) =>
  shift && { transform: [{ translateY: shift as Animated.Value }] };

/** One exercise: its closed line, or its sets, or both while one turns into the other. */
export function EntryDrawer({
  drawers,
  id,
  closed,
  open,
  onToggle,
  onLayout,
}: {
  drawers: Drawers;
  id: Uuid;
  closed(): ReactNode;
  /** `head` is how much of its name and menu to show. */
  open(
    head: Animated.AnimatedInterpolation<number> | null,
    /** Takes how tall that line is, for the chevron's place. */
    onHead: (height: number) => void,
  ): ReactNode;
  onToggle(): void;
  onLayout(e: LayoutChangeEvent): void;
}) {
  const styles = useStyles();
  const { slide, place } = drawers;
  const both = drawers.both(id);
  const isOpen = drawers.flow === id;
  const part = slide?.parts.get(id);
  const [head, setHead] = useState(HEAD_TOP + TOUCH);
  /** In the middle of the name's line, and of the whole closed one. */
  const openTop = (HEAD_TOP + head - TOUCH) / 2;
  const fades = useMemo(
    () =>
      part && {
        closed: part.at.interpolate({
          inputRange: [0, 0.6],
          outputRange: [1, 0],
          extrapolate: "clamp",
        }),
        open: part.at.interpolate({
          inputRange: [0.3, 1],
          outputRange: [0, 1],
          extrapolate: "clamp",
        }),
        turn: part.at.interpolate({
          inputRange: [0, 1],
          outputRange: ["0deg", "180deg"],
        }),
        // From where it stands after the slide. A view keeps the last place an animation
        // gave it, so that has to be 0.
        shift: part.at.interpolate({
          inputRange: [0, 1],
          outputRange: isOpen
            ? [(part.closed - 1 - TOUCH) / 2 - openTop, 0]
            : [0, openTop - (part.closed - 1 - TOUCH) / 2],
        }),
      },
    [part, openTop, isOpen],
  );
  const edge = useMemo(() => part && edgeOf(part, isOpen), [part, isOpen]);
  const closedRef = useCallback(
    (view: ViewInstance | null) => place(id, "closed", view),
    [place, id],
  );
  const openRef = useCallback(
    (view: ViewInstance | null) => place(id, "open", view),
    [place, id],
  );
  /** The one on its way out keeps its place on the screen and none in the list. */
  const away = (leaves: boolean) =>
    leaves
      ? ({
          pointerEvents: "none",
          accessibilityElementsHidden: true,
          importantForAccessibility: "no-hide-descendants",
        } as const)
      : {};
  return (
    <Animated.View
      collapsable={false}
      onLayout={onLayout}
      style={[slide && styles.covers, moved(drawers.shiftOf(id))]}
    >
      {(isOpen || both) && (
        <Animated.View
          key="open"
          ref={openRef}
          collapsable={false}
          {...away(!isOpen)}
          style={[
            !isOpen && styles.away,
            // It reaches past its place in the list, over the sets that slide out above it.
            !isOpen && (part ? styles.covers : styles.unseen),
          ]}
        >
          {open(fades?.open ?? null, setHead)}
        </Animated.View>
      )}
      {(!isOpen || both) && (
        <Animated.View
          key="closed"
          ref={closedRef}
          collapsable={false}
          {...away(isOpen)}
          style={[
            isOpen && styles.away,
            // It can be taller than the open one's name, and then a set would show under it.
            part && styles.covers,
            fades ? { opacity: fades.closed } : isOpen && styles.unseen,
          ]}
        >
          {closed()}
        </Animated.View>
      )}
      <Animated.View
        pointerEvents="none"
        style={[styles.line, moved(edge ?? null)]}
      />
      {/* A finger can use it too. A screen reader has the name, which says whether it's open. */}
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.chevronPlace,
          // `bottom: undefined` wouldn't undo a bottom on the web.
          isOpen ? { top: openTop } : styles.chevronClosed,
          { transform: [{ translateY: fades?.shift ?? 0 }] },
        ]}
      >
        <Pressable
          haptic="none"
          onPress={onToggle}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          testID={`drawer-${id}`}
          style={styles.chevron}
        >
          <Animated.View
            style={{
              transform: [
                { rotate: fades?.turn ?? (isOpen ? "180deg" : "0deg") },
              ],
            }}
          >
            <Icon name="keyboard_arrow_down" size="small" color="faint" />
          </Animated.View>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}

/** Goes after the last exercise. While that one closes, this slides over its sets. */
export function DrawersEnd({ drawers }: { drawers: Drawers }) {
  const styles = useStyles();
  const { slide, endShift } = drawers;
  if (!slide) return null;
  const tallest = Math.max(...[...slide.parts.values()].map((p) => p.open));
  return (
    <Animated.View
      pointerEvents="none"
      collapsable={false}
      style={[styles.end, moved(endShift)]}
    >
      <View style={[styles.away, styles.covers, { height: tallest }]} />
    </Animated.View>
  );
}

/** How much room the chevron takes at the right of an exercise's name. */
export const CHEVRON = 36;
/** The room above an open exercise's name. */
export const HEAD_TOP = 8;
const TOUCH = 48;

const useStyles = themedStyles((c) => ({
  covers: { backgroundColor: c.background },
  away: { position: "absolute", top: 0, left: 0, right: 0 },
  unseen: { opacity: 0 },
  line: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    backgroundColor: c.line,
  },
  end: { height: 0 },
  chevronPlace: { position: "absolute", right: 4, justifyContent: "center" },
  chevronClosed: { top: 0, bottom: 1 },
  chevron: {
    width: CHEVRON,
    height: TOUCH,
    alignItems: "center",
    justifyContent: "center",
  },
}));
