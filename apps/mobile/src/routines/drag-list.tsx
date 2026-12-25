import type { RoutineFolderView, RoutineSummary, Uuid } from "@lite/core";
import { useFocusEffect } from "expo-router";
import {
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  AppState,
  Easing,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  type ScrollView,
  View,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { Haptic } from "@/ui/haptic";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import {
  clampScroll,
  type Drop,
  decideDrop,
  edgeScrollSpeed,
  type SectionBox,
  type SectionKey,
  sectionAt,
  sectionOfRoutine,
  UNFILED,
} from "./drag";

/** How long a press takes to pick a card up. A tap on the card or on Start is shorter. */
const PICK_UP_MS = 400;
const PUT_BACK_MS = 200;
/** Matches Reanimated's default `withTiming` curve. */
const PUT_BACK_EASING = Easing.bezier(0.25, 0.1, 0.25, 1);
/** How long a saved card waits for the list to show it in its new place. */
const LAND_MS = 1_000;
const WEB = Platform.OS === "web";
const USE_NATIVE_DRIVER = !WEB;

/** The card being dragged, and where it came from. */
interface Held {
  id: Uuid;
  section: SectionKey;
  /** The finger on the screen at pick-up. */
  screenY: number;
  /** The finger in the list's content at pick-up. */
  contentY: number;
  scrollY: number;
  /** The card's top in the content at pick-up. */
  homeY: number;
}

/** Native animated values owned by the currently lifted card. */
interface ActiveCard {
  id: Uuid;
  section: SectionKey;
  cardY: RefObject<number>;
  fingerY: Animated.Value;
  startScreenY: Animated.Value;
  startScrollY: Animated.Value;
  layoutShift: Animated.Value;
  lift: Animated.Value;
}

interface AnimatedGestureEvent {
  nativeEvent?: {
    handlerData?: {
      absoluteY?: number;
    };
  };
}

type ScrollViewNode = ComponentRef<typeof ScrollView>;
type ViewNode = ComponentRef<typeof View>;

export interface RoutineDrag {
  /** The card off the list, from pick-up until it lands. */
  lifted: { id: Uuid; section: SectionKey } | null;
  /** True while a card is landing or animating back, blocking a second drag. */
  locked: boolean;
  /** Native-driven list scroll offset so edge-scrolling moves the card on the same UI frame. */
  scrollY: Animated.Value;
  /** Constant-output interpolation keeping `scrollY`'s native node alive while mounted. */
  scrollAnchor: Animated.AnimatedInterpolation<number>;
  /** True for the moment after a drag in which the web still sends the card a click. */
  justDragged: () => boolean;
  /** Spread on the `Animated.ScrollView`. */
  scroll: {
    testID: string;
    ref: RefObject<ScrollViewNode | null>;
    onScroll: ReturnType<typeof Animated.event>;
    onLayout: (e: LayoutChangeEvent) => void;
    onContentSizeChange: (width: number, height: number) => void;
  };
  setBox: (key: SectionKey, box: SectionBox | null) => void;
  registerHighlight: (key: SectionKey, opacity: Animated.Value) => () => void;
  subscribeOver: (listener: (over: SectionKey | null) => void) => () => void;
  activateCard: (
    card: ActiveCard,
    absoluteY: number,
    localY: number,
    cardNode: ViewNode | null,
  ) => void;
  updateFinger: (id: Uuid, absoluteY: number) => void;
  finalizeCard: (id: Uuid, canceled: boolean) => void;
  onCardLayout: (id: Uuid, section: SectionKey) => void;
  onCardUnmount: (id: Uuid, section: SectionKey) => void;
  /** What a section is called on screen. */
  nameOf: (key: SectionKey) => string | undefined;
  putBack: () => void;
}

function getWebElement(node: unknown): HTMLElement | null {
  if (!node || typeof node !== "object") return null;
  const scrollable = (
    node as { getScrollableNode?: () => unknown }
  ).getScrollableNode?.();
  const candidate = scrollable ?? node;
  return typeof (candidate as HTMLElement).getBoundingClientRect === "function"
    ? (candidate as HTMLElement)
    : null;
}

/**
 * Drag state for the Routines list. Native `Animated.event` moves the card and
 * tracks list scroll on the UI thread while JS handles drop targets, haptics,
 * and edge scrolling. `move` returns whether it saved. A drag ends with no
 * write when the gesture is cancelled, the app or the screen goes away, or a
 * sync moves or deletes the routine.
 */
export function useRoutineDrag(
  data:
    | {
        folders: readonly Pick<RoutineFolderView, "id" | "name">[];
        routines: readonly Pick<RoutineSummary, "id" | "folderId">[];
      }
    | undefined,
  move: (routineId: Uuid, folderId: Uuid | null) => Promise<boolean>,
  /** How much of the list's bottom the floating bar covers. */
  covered = 0,
): RoutineDrag {
  const reduce = useReduceMotion() !== false;
  const scrollRef = useRef<ScrollViewNode | null>(null);
  const scrollY = useRef(new Animated.Value(0)).current;
  const scrollAnchor = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 0],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const scrollYRef = useRef(0);
  const boxesRef = useRef<Record<SectionKey, SectionBox>>({});
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const coveredRef = useRef(covered);
  coveredRef.current = covered;

  const heldRef = useRef<Held | null>(null);
  const activeCardRef = useRef<ActiveCard | null>(null);
  const followingRef = useRef(false);
  const fingerYRef = useRef(0);
  /** Where edge scrolling has got to. Scroll events lag, so adding to `scrollY` would stall. */
  const scrollingToRef = useRef<number | null>(null);
  const overRef = useRef<SectionKey | null>(null);
  const highlightsRef = useRef(new Map<SectionKey, Animated.Value>());
  const overListenersRef = useRef(new Set<(over: SectionKey | null) => void>());
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const putBackAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  const [lifted, setLifted] = useState<RoutineDrag["lifted"]>(null);
  const [locked, setLocked] = useState(false);
  const [saved, setSaved] = useState(false);
  const latest = useRef({ data, move, reduce });
  latest.current = { data, move, reduce };
  const draggedAt = useRef(Number.NEGATIVE_INFINITY);
  const phase = useRef<"idle" | "dragging" | "landing">("idle");
  const away = useRef(AppState.currentState === "background");

  const setOver = useCallback((next: SectionKey | null, haptic: boolean) => {
    const prev = overRef.current;
    if (next === prev) return;
    overRef.current = next;
    if (prev !== null) highlightsRef.current.get(prev)?.setValue(0);
    if (next !== null) highlightsRef.current.get(next)?.setValue(1);
    if (haptic && next !== null) Haptic.tick();
    for (const listener of overListenersRef.current) listener(next);
  }, []);

  const syncActivePosition = useCallback(
    (haptic = true) => {
      const h = heldRef.current;
      const card = activeCardRef.current;
      const offset = scrollingToRef.current ?? scrollYRef.current;
      if (h && card) {
        const homeY =
          (boxesRef.current[h.section]?.y ?? 0) + card.cardY.current;
        card.layoutShift.setValue(h.homeY - homeY);
      }
      if (!h || !followingRef.current) {
        setOver(null, false);
        return;
      }
      const visibleHeight = Math.max(
        0,
        viewportHeightRef.current - coveredRef.current,
      );
      const fingerInView =
        h.contentY - h.scrollY + fingerYRef.current - h.screenY;
      const key = sectionAt(
        boxesRef.current,
        fingerInView,
        offset,
        visibleHeight,
      );
      // Its own section isn't somewhere to go.
      setOver(key === h.section ? null : key, haptic);
    },
    [setOver],
  );

  const stopEdgeScroll = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastFrameRef.current = null;
  }, []);

  const ensureEdgeScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    const h = heldRef.current;
    if (!followingRef.current || !h) return;
    const visibleHeight = Math.max(
      0,
      viewportHeightRef.current - coveredRef.current,
    );
    const fingerInView =
      h.contentY - h.scrollY + fingerYRef.current - h.screenY;
    if (
      edgeScrollSpeed(fingerInView, visibleHeight) === 0 &&
      scrollingToRef.current === null
    ) {
      return;
    }

    const tick = (now: number) => {
      rafRef.current = null;
      const current = heldRef.current;
      if (!followingRef.current || !current) {
        lastFrameRef.current = null;
        return;
      }
      const dt =
        lastFrameRef.current === null
          ? 0
          : Math.max(0, Math.min(now - lastFrameRef.current, 100));
      lastFrameRef.current = now;

      const visible = Math.max(
        0,
        viewportHeightRef.current - coveredRef.current,
      );
      const inView =
        current.contentY -
        current.scrollY +
        fingerYRef.current -
        current.screenY;
      const speed = edgeScrollSpeed(inView, visible);
      if (speed === 0) {
        if (scrollingToRef.current === null) {
          lastFrameRef.current = null;
          return;
        }
        // Keep the offset until the scroll events catch up with it, or the
        // target would slip back just as the finger leaves the edge.
        const end = clampScroll(
          scrollingToRef.current,
          contentHeightRef.current,
          viewportHeightRef.current,
        );
        scrollingToRef.current =
          Math.abs(scrollYRef.current - end) < 1 ? null : end;
        syncActivePosition(true);
        if (scrollingToRef.current === null) {
          lastFrameRef.current = null;
          return;
        }
      } else {
        const step = (speed * dt) / 1000;
        const next = clampScroll(
          (scrollingToRef.current ?? scrollYRef.current) + step,
          contentHeightRef.current,
          viewportHeightRef.current,
        );
        if (next !== scrollingToRef.current) {
          scrollingToRef.current = next;
          scrollRef.current?.scrollTo({ y: next, animated: false });
          syncActivePosition(true);
        }
      }
      if (followingRef.current && heldRef.current) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        lastFrameRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [syncActivePosition]);

  const finishDrag = useCallback(() => {
    stopEdgeScroll();
    followingRef.current = false;
    heldRef.current = null;
    activeCardRef.current = null;
    scrollingToRef.current = null;
    setOver(null, false);
    setLocked(false);
    setLifted(null);
  }, [stopEdgeScroll, setOver]);

  const putBack = useCallback(() => {
    draggedAt.current = Date.now();
    followingRef.current = false;
    stopEdgeScroll();
    setOver(null, false);
    if (heldRef.current === null) {
      setLocked(false);
      setLifted(null);
      return;
    }
    const card = activeCardRef.current;
    const duration = latest.current.reduce ? 0 : PUT_BACK_MS;
    if (putBackAnimRef.current) {
      putBackAnimRef.current.stop();
      putBackAnimRef.current = null;
    }
    if (duration === 0 || !card) {
      card?.lift.setValue(0);
      finishDrag();
      return;
    }
    setLocked(true);
    const anim = Animated.timing(card.lift, {
      toValue: 0,
      duration,
      easing: PUT_BACK_EASING,
      useNativeDriver: USE_NATIVE_DRIVER,
    });
    putBackAnimRef.current = anim;
    anim.start(() => {
      if (putBackAnimRef.current !== anim) return;
      putBackAnimRef.current = null;
      finishDrag();
    });
  }, [stopEdgeScroll, setOver, finishDrag]);

  /** Ends a drag without a write. Does nothing if the card is already landing. */
  const cancel = useCallback(() => {
    if (phase.current !== "dragging") return;
    phase.current = "idle";
    putBack();
  }, [putBack]);

  const activateCard = useCallback(
    (
      card: ActiveCard,
      absoluteY: number,
      localY: number,
      cardNode: ViewNode | null,
    ) => {
      // One card at a time, not while landing, and not while the app is away.
      if (heldRef.current !== null || away.current) return;
      const sectionY = boxesRef.current[card.section]?.y ?? 0;
      if (WEB) {
        // The card may have moved since its last render. See `useBox`.
        const listEl = getWebElement(scrollRef.current);
        const cardEl = getWebElement(cardNode);
        if (listEl && cardEl) {
          card.cardY.current =
            cardEl.getBoundingClientRect().top -
            listEl.getBoundingClientRect().top +
            scrollYRef.current -
            sectionY;
        }
      }
      const homeY = sectionY + card.cardY.current;
      heldRef.current = {
        id: card.id,
        section: card.section,
        screenY: absoluteY,
        contentY: homeY + localY,
        scrollY: scrollYRef.current,
        homeY,
      };
      activeCardRef.current = card;
      fingerYRef.current = absoluteY;
      scrollingToRef.current = null;
      followingRef.current = true;
      phase.current = "dragging";
      // Set anchor values before lifting so translateY starts at exactly 0.
      scrollY.setValue(scrollYRef.current);
      card.startScreenY.setValue(absoluteY);
      card.fingerY.setValue(absoluteY);
      card.startScrollY.setValue(scrollYRef.current);
      card.layoutShift.setValue(0);
      card.lift.setValue(1);
      Haptic.click();
      setLifted({ id: card.id, section: card.section });
      syncActivePosition(false);
      ensureEdgeScroll();
    },
    [scrollY, ensureEdgeScroll, syncActivePosition],
  );

  const updateFinger = useCallback(
    (id: Uuid, absoluteY: number) => {
      if (!followingRef.current || heldRef.current?.id !== id) return;
      fingerYRef.current = absoluteY;
      syncActivePosition(true);
      ensureEdgeScroll();
    },
    [ensureEdgeScroll, syncActivePosition],
  );

  const dropped = useCallback(
    (id: Uuid, target: SectionKey | null) => {
      if (phase.current !== "dragging") return;
      const now = latest.current;
      const drop: Drop = now.data
        ? decideDrop(now.data, id, target)
        : { kind: "back" };
      if (drop.kind === "back") return cancel();
      phase.current = "landing";
      setLocked(true);
      draggedAt.current = Date.now();
      // The card waits where it was dropped until the list shows it in its new place.
      void now.move(id, drop.folderId).then((ok) => {
        if (ok) {
          Haptic.confirm();
          setSaved(true);
        } else {
          phase.current = "idle";
          putBack();
        }
      });
    },
    [cancel, putBack],
  );

  const finalizeCard = useCallback(
    (id: Uuid, canceled: boolean) => {
      if (!followingRef.current || heldRef.current?.id !== id) return;
      const target = overRef.current;
      followingRef.current = false;
      stopEdgeScroll();
      setOver(null, false);
      if (canceled) cancel();
      else dropped(id, target);
    },
    [stopEdgeScroll, setOver, cancel, dropped],
  );

  useEffect(() => {
    if (!saved) return;
    const putDown = () => {
      phase.current = "idle";
      activeCardRef.current?.lift.setValue(0);
      setSaved(false);
      finishDrag();
    };
    if (
      !data ||
      !lifted ||
      sectionOfRoutine(data, lifted.id) !== lifted.section
    )
      return putDown();
    // A newer read may still be on its way. If it fails, don't wait for good.
    const timer = setTimeout(putDown, LAND_MS);
    return () => clearTimeout(timer);
  }, [saved, data, lifted, finishDrag]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      away.current = s !== "active";
      if (away.current) cancel();
    });
    return () => sub.remove();
  }, [cancel]);
  useFocusEffect(useCallback(() => cancel, [cancel]));
  // A sync that moved the card took it out from under the finger.
  useEffect(() => {
    if (lifted && data && sectionOfRoutine(data, lifted.id) !== lifted.section)
      cancel();
  }, [data, lifted, cancel]);
  useEffect(
    () => () => {
      stopEdgeScroll();
      putBackAnimRef.current?.stop();
      putBackAnimRef.current = null;
    },
    [stopEdgeScroll],
  );

  const setBox = useCallback(
    (key: SectionKey, box: SectionBox | null) => {
      const { [key]: _old, ...rest } = boxesRef.current;
      boxesRef.current = box ? { ...rest, [key]: box } : rest;
      if (heldRef.current) syncActivePosition(true);
    },
    [syncActivePosition],
  );

  const registerHighlight = useCallback(
    (key: SectionKey, opacity: Animated.Value) => {
      highlightsRef.current.set(key, opacity);
      opacity.setValue(overRef.current === key ? 1 : 0);
      return () => {
        if (highlightsRef.current.get(key) === opacity)
          highlightsRef.current.delete(key);
      };
    },
    [],
  );

  const subscribeOver = useCallback(
    (listener: (over: SectionKey | null) => void) => {
      overListenersRef.current.add(listener);
      listener(overRef.current);
      return () => {
        overListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const onCardLayout = useCallback(
    (id: Uuid, section: SectionKey) => {
      const h = heldRef.current;
      if (h && h.id === id && h.section === section) syncActivePosition(true);
    },
    [syncActivePosition],
  );

  const onCardUnmount = useCallback(
    (id: Uuid, section: SectionKey) => {
      const active = activeCardRef.current;
      if (!active || active.id !== id || active.section !== section) return;
      activeCardRef.current = null;
      if (putBackAnimRef.current) {
        const anim = putBackAnimRef.current;
        putBackAnimRef.current = null;
        anim.stop();
        finishDrag();
      } else if (phase.current === "dragging") {
        phase.current = "idle";
        finishDrag();
      }
    },
    [finishDrag],
  );

  const nameOf = useCallback(
    (key: SectionKey) =>
      key === UNFILED
        ? "My routines"
        : latest.current.data?.folders.find((f) => f.id === key)?.name,
    [],
  );
  const justDragged = useCallback(
    () => phase.current !== "idle" || Date.now() - draggedAt.current < 100,
    [],
  );

  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: USE_NATIVE_DRIVER,
        listener: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrollYRef.current = e.nativeEvent.contentOffset.y;
          if (heldRef.current) syncActivePosition(true);
        },
      }),
    [scrollY, syncActivePosition],
  );

  const scroll = useMemo(
    () => ({
      testID: "routine-list",
      ref: scrollRef,
      onScroll,
      onLayout: (e: LayoutChangeEvent) => {
        viewportHeightRef.current = e.nativeEvent.layout.height;
        ensureEdgeScroll();
      },
      onContentSizeChange: (_width: number, height: number) => {
        contentHeightRef.current = height;
      },
    }),
    [onScroll, ensureEdgeScroll],
  );

  return {
    lifted,
    locked,
    scrollY,
    scrollAnchor,
    justDragged,
    scroll,
    setBox,
    registerHighlight,
    subscribeOver,
    activateCard,
    updateFinger,
    finalizeCard,
    onCardLayout,
    onCardUnmount,
    nameOf,
    putBack: cancel,
  };
}

/**
 * The list's `Animated.ScrollView` with a zero-size anchor child so `drag.scrollY`
 * never drops its native node when all folders collapse or the list empties.
 */
export function DragScrollView({
  drag,
  children,
  ...props
}: Omit<
  ComponentProps<typeof Animated.ScrollView>,
  keyof RoutineDrag["scroll"]
> & {
  drag: RoutineDrag;
  children?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <Animated.ScrollView {...drag.scroll} {...props}>
      {/* biome-ignore lint/complexity/noUselessFragments: keeps a single child element so AnimatedProps does not rebuild on array identity */}
      <>
        <Animated.View
          pointerEvents="none"
          collapsable={false}
          style={[styles.scrollAnchor, { opacity: drag.scrollAnchor }]}
        />
        {children}
      </>
    </Animated.ScrollView>
  );
}

/**
 * Reports where a view sits in its parent. The web calls `onLayout` when a view
 * changes size but not when it moves, so there it also looks after each render.
 */
function useBox(onBox: (box: SectionBox) => void) {
  const ref = useRef<ViewNode | null>(null);
  useLayoutEffect(() => {
    if (!WEB) return;
    const el = ref.current as unknown as HTMLElement | null;
    if (el) onBox({ y: el.offsetTop, height: el.offsetHeight });
  });
  const onLayout = (e: LayoutChangeEvent) => {
    const { y, height } = e.nativeEvent.layout;
    onBox({ y, height });
  };
  return { ref, onLayout };
}

/** A folder with its routines, or "My routines". The whole section takes the drop. */
export function DropSection({
  drag,
  section,
  children,
}: {
  drag: RoutineDrag;
  section: SectionKey;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { setBox, registerHighlight } = drag;
  const highlight = useRef(new Animated.Value(0)).current;
  useEffect(() => () => setBox(section, null), [setBox, section]);
  useEffect(
    () => registerHighlight(section, highlight),
    [registerHighlight, section, highlight],
  );
  const box = useBox((b) => setBox(section, b));
  return (
    <View
      testID={`section-${section}`}
      {...box}
      // The card draws over the sections below its own.
      style={[styles.section, drag.lifted?.section === section && styles.onTop]}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.highlight, { opacity: highlight }]}
      />
      {children}
    </View>
  );
}

/** Makes a routine card draggable by a long press. */
export function DraggableCard({
  drag,
  id,
  section,
  enabled,
  children,
}: {
  drag: RoutineDrag;
  id: Uuid;
  section: SectionKey;
  enabled: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  const reduce = useReduceMotion() !== false;
  const {
    scrollY,
    activateCard,
    updateFinger,
    finalizeCard,
    onCardLayout,
    onCardUnmount,
  } = drag;
  const cardY = useRef(0);
  const fingerY = useRef(new Animated.Value(0)).current;
  const startScreenY = useRef(new Animated.Value(0)).current;
  const startScrollY = useRef(new Animated.Value(0)).current;
  const layoutShift = useRef(new Animated.Value(0)).current;
  const lift = useRef(new Animated.Value(0)).current;

  const box = useBox((b) => {
    cardY.current = b.y;
    onCardLayout(id, section);
  });

  useEffect(
    () => () => onCardUnmount(id, section),
    [onCardUnmount, id, section],
  );

  const latest = useRef({
    id,
    section,
    activateCard,
    updateFinger,
    finalizeCard,
  });
  latest.current = { id, section, activateCard, updateFinger, finalizeCard };

  const onUpdate = useMemo(
    () =>
      Animated.event(
        [{ nativeEvent: { handlerData: { absoluteY: fingerY } } }],
        {
          useNativeDriver: USE_NATIVE_DRIVER,
          listener: (e: AnimatedGestureEvent) => {
            const y = e?.nativeEvent?.handlerData?.absoluteY;
            if (typeof y === "number")
              latest.current.updateFinger(latest.current.id, y);
          },
        },
      ),
    [fingerY],
  );

  const panEnabled = enabled && !drag.locked;
  const panConfig = useMemo(
    () => ({
      testID: `drag-${id}`,
      enabled: panEnabled,
      useAnimated: true as const,
      maxPointers: 1,
      activateAfterLongPress: PICK_UP_MS,
      // Only the long press picks a card up. By default a move of exactly the touch slop does too.
      minDistance: 10_000,
      onActivate: (e: { absoluteY: number; y: number }) => {
        latest.current.activateCard(
          {
            id: latest.current.id,
            section: latest.current.section,
            cardY,
            fingerY,
            startScreenY,
            startScrollY,
            layoutShift,
            lift,
          },
          e.absoluteY,
          e.y,
          box.ref.current,
        );
      },
      onUpdate: onUpdate as never,
      onFinalize: (e: { canceled: boolean }) => {
        latest.current.finalizeCard(latest.current.id, e.canceled);
      },
    }),
    [
      id,
      panEnabled,
      fingerY,
      startScreenY,
      startScrollY,
      layoutShift,
      lift,
      box.ref,
      onUpdate,
    ],
  );
  const pan = usePanGesture(panConfig);

  // Keeps the `translateY` node stable so `fingerY` never detaches its native event driver.
  const translateY = useMemo(
    () =>
      Animated.multiply(
        Animated.add(Animated.subtract(fingerY, startScreenY), layoutShift),
        lift,
      ),
    [fingerY, startScreenY, layoutShift, lift],
  );
  // Only attached to the outer view while this card is lifted, so idle cards do
  // zero work during normal list scrolling.
  const scrollFollow = useMemo(
    () => Animated.multiply(Animated.subtract(scrollY, startScrollY), lift),
    [scrollY, startScrollY, lift],
  );
  const scale = useMemo(
    () =>
      lift.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 1.03],
      }),
    [lift],
  );
  const movedStyle = useMemo(
    () => ({
      transform: reduce ? [{ translateY }] : [{ translateY }, { scale }],
    }),
    [reduce, translateY, scale],
  );
  const scrollStyle = useMemo(
    () => ({ transform: [{ translateY: scrollFollow }] }),
    [scrollFollow],
  );

  const up = drag.lifted?.id === id && drag.lifted.section === section;
  return (
    // On Android the detector is a view of its own, so the card's place in its
    // section and its order over the other cards belong to a view around it.
    <Animated.View
      testID={`card-${id}`}
      {...box}
      style={[up && styles.onTop, up && scrollStyle]}
    >
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Animated.View style={[styles.card, movedStyle, up && styles.up]}>
          {children}
          {up && <TargetLabel drag={drag} />}
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}

/** Names the section under the finger, because the card can cover a folded one whole. */
function TargetLabel({ drag }: { drag: RoutineDrag }) {
  const styles = useStyles();
  const { subscribeOver, nameOf } = drag;
  const [target, setTarget] = useState<SectionKey | null>(null);
  useEffect(() => subscribeOver(setTarget), [subscribeOver]);
  const name = target === null ? undefined : nameOf(target);
  if (name === undefined) return null;
  return (
    <View pointerEvents="none" style={styles.label}>
      <Text style={styles.labelText} numberOfLines={1}>
        Move to {name}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  scrollAnchor: { position: "absolute", width: 0, height: 0 },
  section: { gap: 10 },
  onTop: { zIndex: 1 },
  highlight: {
    position: "absolute",
    top: 4,
    bottom: -6,
    left: -6,
    right: -6,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: c.primary,
    backgroundColor: c.secondary,
  },
  card: { borderRadius: 8 },
  up: {
    opacity: 0.95,
    // The ring is what shows on black, where a shadow can't.
    boxShadow: `0 0 0 1px ${c.faint}, 0 10px 24px rgba(0,0,0,0.3)`,
  },
  label: {
    position: "absolute",
    top: -16,
    left: 12,
    maxWidth: "90%",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: c.primary,
  },
  labelText: { fontSize: 14, fontWeight: "700", color: c.onPrimary },
}));
