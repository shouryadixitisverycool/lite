// A list you reorder by dragging. The held row follows the finger and the others make room.
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  type ScrollView,
  View,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { clampScroll, edgeScrollSpeed } from "@/routines/drag";
import { SheetScroll } from "@/ui/bottom-sheet";
import { Haptic } from "@/ui/haptic";
import { useReduceMotion } from "@/ui/reduce-motion";
import { themedStyles } from "@/ui/theme";
import { keepOrder, orderAt, topsOf } from "./order-logic";

type ViewNode = ComponentRef<typeof View>;
const HOLD_MS = 250;

/** Scrolls while a finger is near an edge, and says how far it has come. */
interface Edges {
  start: (onScroll: (by: number) => void) => void;
  finger: (absoluteY: number) => void;
  stop: () => void;
  show: (node: ViewNode | null) => void;
}
const EdgesContext = createContext<Edges>({
  start: () => {},
  finger: () => {},
  stop: () => {},
  show: () => {},
});

/** The `SheetScroll` around a `Sortable`. */
export function SortableScroll({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const frame = useRef<ViewNode>(null);
  const content = useRef<ViewNode>(null);
  const edges = useMemo<Edges>(() => {
    let raf: number | null = null;
    /** Goes up with every start and stop, so a measure that answers late starts nothing. */
    let turn = 0;
    let at = 0;
    /** The frame and the content as they are when a row is picked up. Only this scrolls from then on. */
    const measure = (
      then: (m: { y: number; height: number; at: number; all: number }) => void,
    ) =>
      frame.current?.measureInWindow((_x, y, _w, height) =>
        content.current?.measureInWindow((_cx, cy, _cw, all) =>
          then({ y, height, at: y - cy, all }),
        ),
      );
    const stop = () => {
      turn += 1;
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
    };
    let y: number | null = null;
    return {
      start: (onScroll) => {
        stop();
        y = null;
        const mine = turn;
        measure((m) => {
          if (turn !== mine) return;
          at = m.at;
          let before = 0;
          const tick = (now: number) => {
            const dt = before ? Math.min(now - before, 100) : 0;
            before = now;
            const speed = y === null ? 0 : edgeScrollSpeed(y - m.y, m.height);
            const next = clampScroll(at + (speed * dt) / 1000, m.all, m.height);
            if (next !== at) {
              at = next;
              scroll.current?.scrollTo({ y: at, animated: false });
              onScroll(at - m.at);
            }
            raf = requestAnimationFrame(tick);
          };
          raf = requestAnimationFrame(tick);
        });
      },
      finger: (absoluteY) => {
        y = absoluteY;
      },
      stop,
      show: (node) =>
        node?.measureInWindow((_x, top, _w, height) =>
          measure((m) => {
            const middle = top - m.y + m.at + height / 2;
            const to = clampScroll(middle - m.height / 2, m.all, m.height);
            if (to > 0) scroll.current?.scrollTo({ y: to, animated: false });
          }),
        ),
    };
  }, []);
  useEffect(() => edges.stop, [edges]);
  return (
    <EdgesContext value={edges}>
      <View ref={frame} collapsable={false} style={styles.frame}>
        <SheetScroll ref={scroll} style={styles.scroll}>
          <View ref={content} collapsable={false}>
            {children}
          </View>
        </SheetScroll>
      </View>
    </EdgesContext>
  );
}

/** Scrolls a row into the middle once, when the list opens. */
export function useShown(on: boolean): RefObject<ViewNode | null> {
  const ref = useRef<ViewNode>(null);
  const { show } = useContext(EdgesContext);
  useEffect(() => {
    if (!on) return;
    // The sheet has to know its height first.
    const timer = setTimeout(() => show(ref.current), 50);
    return () => clearTimeout(timer);
  }, [on, show]);
  return ref;
}

/** What a row does with its drag. */
export interface Row {
  /** Around the `Grip`, which picks the row up at once. */
  handle: (children: ReactNode) => ReactNode;
  /** Around what picks the row up when you hold it. Not around another `Sortable`, whose rows have their own. */
  hold: (children: ReactNode) => ReactNode;
  /** From 0, and it changes while you drag. */
  index: number;
  count: number;
  held: boolean;
  /** For a screen reader, which can't drag. Spread on the row's `accessible` view. */
  actions: {
    accessibilityActions: { name: string; label: string }[];
    onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => void;
  };
}

export function Sortable({
  keys,
  gap,
  corner,
  onOrder,
  children,
}: {
  keys: readonly string[];
  gap: number;
  /** Of the shadow under the held one. */
  corner: number;
  /** After you let go. */
  onOrder: (keys: string[]) => void;
  children: (key: string, row: Row) => ReactNode;
}) {
  const reduce = useReduceMotion() !== false;
  // The rows stay where they were laid out and only move by a transform, so nothing jumps when you let go.
  const [laid, setLaid] = useState(() => [...keys]);
  const [order, setOrder] = useState(() => [...keys]);
  const [held, setHeld] = useState<string | null>(null);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const now = useRef({ order, heights, held });
  now.current = { order, heights, held };

  // Another phone can add, remove or move one while this is open.
  const given = keys.join();
  const [last, setLast] = useState(given);
  // The held one can go too, and then no finger tells us it's over.
  if (held !== null && !keys.includes(held)) setHeld(null);
  else if (last !== given && held === null) {
    setLast(given);
    setOrder([...keys]);
    setLaid(keepOrder(laid, keys));
  }

  const place = (next: string[]) => {
    if (next.join() === now.current.order.join()) return false;
    now.current.order = next;
    setOrder(next);
    return true;
  };
  const measured = useCallback((key: string, height: number) => {
    setHeights((h) =>
      h.get(key) === height ? h : new Map(h).set(key, height),
    );
  }, []);
  const home = topsOf(laid, heights, gap);
  const tops = topsOf(order, heights, gap);

  return (
    <View style={{ gap }}>
      {laid.map((key) => {
        const index = order.indexOf(key);
        const step = (by: -1 | 1) => {
          const next = order.filter((k) => k !== key);
          next.splice(index + by, 0, key);
          if (place(next)) {
            // Laid out anew, so a screen reader swipes through them in this order.
            setLaid(next);
            onOrder(next);
            AccessibilityInfo.announceForAccessibility(
              `${index + by + 1} of ${order.length}`,
            );
          }
        };
        return (
          <SortableRow
            key={key}
            id={key}
            by={(tops.get(key) ?? 0) - (home.get(key) ?? 0)}
            laid={laid.join()}
            corner={corner}
            reduce={reduce}
            held={held === key}
            onHeight={(h) => measured(key, h)}
            onHold={() => {
              if (now.current.held !== null) return false;
              now.current.held = key;
              setHeld(key);
              return true;
            }}
            onDrag={(by) => {
              const s = now.current;
              const tops = topsOf(laid, s.heights, gap);
              const start = tops.get(key) ?? 0;
              if (place(orderAt(s.order, key, start + by, s.heights, gap)))
                Haptic.tick();
              // It stops at the ends of the list, which would cut it off.
              const height = (k = "") => s.heights.get(k) ?? 0;
              const last = laid.at(-1);
              const end = (tops.get(last ?? "") ?? 0) + height(last);
              return Math.max(-start, Math.min(by, end - height(key) - start));
            }}
            onDrop={(from, canceled) => {
              if (now.current.held !== key) return;
              setHeld(null);
              if (canceled) return void place(from);
              if (from.join() !== now.current.order.join()) {
                Haptic.confirm();
                onOrder(now.current.order);
              }
            }}
            orderNow={() => now.current.order}
          >
            {(handle, hold) =>
              children(key, {
                handle,
                hold,
                index,
                count: order.length,
                held: held === key,
                actions: {
                  accessibilityActions: [
                    ...(index > 0 ? [{ name: "up", label: "Move up" }] : []),
                    ...(index < order.length - 1
                      ? [{ name: "down", label: "Move down" }]
                      : []),
                  ],
                  onAccessibilityAction: (e) =>
                    step(e.nativeEvent.actionName === "up" ? -1 : 1),
                },
              })
            }
          </SortableRow>
        );
      })}
    </View>
  );
}

function SortableRow({
  id,
  by,
  laid,
  corner,
  reduce,
  held,
  onHeight,
  onHold,
  onDrag,
  onDrop,
  orderNow,
  children,
}: {
  id: string;
  /** How far its place is from where it was laid out. */
  by: number;
  /** The rows as they're laid out. */
  laid: string;
  corner: number;
  reduce: boolean;
  held: boolean;
  onHeight: (height: number) => void;
  onHold: () => boolean;
  /** Says how far it goes. */
  onDrag: (by: number) => number;
  onDrop: (from: string[], canceled: boolean) => void;
  orderNow: () => string[];
  children: (handle: Row["handle"], hold: Row["hold"]) => ReactNode;
}) {
  const styles = useStyles();
  const edges = useContext(EdgesContext);
  const y = useRef(new Animated.Value(by)).current;
  const lift = useRef(new Animated.Value(0)).current;
  // It lies over the others until it has landed.
  const [above, setAbove] = useState(false);
  const drag = useRef<{
    base: number;
    finger: number;
    scrolled: number;
    from: string[];
  } | null>(null);
  const latest = useRef({ by, onHold, onDrag, onDrop, orderNow });
  latest.current = { by, onHold, onDrag, onDrop, orderNow };

  const wasLaid = useRef(laid);
  useLayoutEffect(() => {
    const anew = wasLaid.current !== laid;
    wasLaid.current = laid;
    if (held) return;
    // Laid out somewhere else, the way it has come so far says nothing.
    if (reduce || anew) {
      y.setValue(by);
      setAbove(false);
      return;
    }
    Animated.spring(y, {
      toValue: by,
      stiffness: 420,
      damping: 36,
      mass: 1,
      useNativeDriver: true,
    }).start(({ finished }) => finished && setAbove(false));
  }, [by, laid, held, reduce, y]);
  useEffect(() => {
    if (reduce) lift.setValue(held ? 1 : 0);
    else
      Animated.timing(lift, {
        toValue: held ? 1 : 0,
        duration: 140,
        useNativeDriver: true,
      }).start();
  }, [held, reduce, lift]);

  useEffect(
    () => () => {
      // Another phone took it out while you held it.
      if (drag.current) edges.stop();
      drag.current = null;
    },
    [edges],
  );

  const move = useCallback(() => {
    const d = drag.current;
    if (!d) return;
    y.setValue(latest.current.onDrag(d.base + d.finger + d.scrolled));
  }, [y]);
  const config = useMemo(
    () => ({
      maxPointers: 1,
      onActivate: (e: { absoluteY: number; translationY: number }) => {
        if (!latest.current.onHold()) return;
        Haptic.click();
        setAbove(true);
        drag.current = {
          base: latest.current.by,
          finger: 0,
          scrolled: 0,
          from: latest.current.orderNow(),
        };
        edges.finger(e.absoluteY);
        edges.start((scrolled) => {
          if (drag.current) drag.current.scrolled = scrolled;
          move();
        });
      },
      onUpdate: (e: { absoluteY: number; translationY: number }) => {
        if (!drag.current) return;
        drag.current.finger = e.translationY;
        edges.finger(e.absoluteY);
        move();
      },
      onFinalize: (e: { canceled: boolean }) => {
        const d = drag.current;
        if (!d) return;
        drag.current = null;
        edges.stop();
        latest.current.onDrop(d.from, e.canceled);
      },
    }),
    [edges, move],
  );
  // The handle picks up at once, and the rest of the row when you hold it, so a swipe still scrolls.
  const grip = usePanGesture({
    ...config,
    testID: `grip-${id}`,
    minDistance: 1,
  });
  const hold = usePanGesture({
    ...config,
    testID: `hold-${id}`,
    activateAfterLongPress: HOLD_MS,
    minDistance: 10_000,
  });
  const around = (gesture: typeof grip) => (inside: ReactNode) => (
    <GestureDetector gesture={gesture}>
      <View collapsable={false}>{inside}</View>
    </GestureDetector>
  );
  return (
    <Animated.View
      testID={`row-${id}`}
      collapsable={false}
      onLayout={(e) => onHeight(e.nativeEvent.layout.height)}
      style={[
        { transform: [{ translateY: y }] },
        (held || above) && styles.above,
      ]}
    >
      <Animated.View
        style={[styles.shadow, { borderRadius: corner, opacity: lift }]}
      />
      {children(around(grip), around(hold))}
    </Animated.View>
  );
}

/** What you hold. It has no job for a screen reader, whose actions are on the row. */
export function Grip({
  color,
  inset = 0,
}: {
  color: string;
  /** How far its row ends before the others, so the handles stay in one line. */
  inset?: number;
}) {
  const styles = useStyles();
  return (
    <View
      style={[styles.grip, { width: 56 - 2 * inset }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.bar, { backgroundColor: color }]} />
      <View style={[styles.bar, { backgroundColor: color }]} />
    </View>
  );
}

const useStyles = themedStyles((_c, dark) => ({
  frame: { flexGrow: 0, flexShrink: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  above: { zIndex: 1 },
  shadow: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    boxShadow: `0 6px 20px rgba(0,0,0,${dark ? 0.6 : 0.28})`,
    pointerEvents: "none",
  },
  grip: {
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    // The web would select text while you drag.
    userSelect: "none",
  },
  bar: { width: 18, height: 2, borderRadius: 1 },
}));
