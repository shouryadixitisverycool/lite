import type { RoutineFolderView, RoutineSummary, Uuid } from "@lite/core";
import { useFocusEffect } from "expo-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, type LayoutChangeEvent, Platform, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  type FrameInfo,
  measure,
  ReduceMotion,
  type SharedValue,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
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
/** How long a saved card waits for the list to show it in its new place. */
const LAND_MS = 1_000;
const WEB = Platform.OS === "web";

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

export interface RoutineDrag {
  /** The card off the list, from pick-up until it lands. */
  lifted: { id: Uuid; section: SectionKey } | null;
  /** True for the moment after a drag in which the web still sends the card a click. */
  justDragged: () => boolean;
  /** Spread on the `Animated.ScrollView`. */
  scroll: {
    testID: string;
    ref: ReturnType<typeof useAnimatedRef<Animated.ScrollView>>;
    onScroll: ReturnType<typeof useAnimatedScrollHandler>;
    onLayout: (e: LayoutChangeEvent) => void;
    onContentSizeChange: (width: number, height: number) => void;
  };
  setBox: (key: SectionKey, box: SectionBox | null) => void;
  boxes: SharedValue<Record<SectionKey, SectionBox>>;
  held: SharedValue<Held | null>;
  /** True while the finger has the card, false once it's landing or going back. */
  following: SharedValue<boolean>;
  fingerY: SharedValue<number>;
  scrollingTo: SharedValue<number | null>;
  scrollY: SharedValue<number>;
  /** `scrollY`, but ahead of the scroll events while edge scrolling. */
  offset: SharedValue<number>;
  /** 1 while the card is up. Runs to 0 as it goes back. */
  lift: SharedValue<number>;
  over: SharedValue<SectionKey | null>;
  pickedUp: (id: Uuid, section: SectionKey) => void;
  dropped: (id: Uuid, target: SectionKey | null) => void;
  /** What a section is called on screen. */
  nameOf: (key: SectionKey) => string | undefined;
  putBack: () => void;
}

/**
 * Drag state for the Routines list. Positions live on the UI thread, so the
 * card keeps up with the finger while JS is busy. `move` returns whether it
 * saved. A drag ends with no write when the gesture is cancelled, the app or
 * the screen goes away, or a sync moves or deletes the routine.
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
  const ref = useAnimatedRef<Animated.ScrollView>();
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.value = e.contentOffset.y;
  });
  const boxes = useSharedValue<Record<SectionKey, SectionBox>>({});
  const viewportHeight = useSharedValue(0);
  /** Down to the floating bar. The card scrolls the list there, and can't drop on what's behind the bar. */
  const visibleHeight = useDerivedValue(() =>
    Math.max(0, viewportHeight.value - covered),
  );
  const contentHeight = useSharedValue(0);
  const held = useSharedValue<Held | null>(null);
  const following = useSharedValue(false);
  const fingerY = useSharedValue(0);
  const lift = useSharedValue(0);
  /** Where edge scrolling has got to. Scroll events lag, so adding to `scrollY` would stall. */
  const scrollingTo = useSharedValue<number | null>(null);
  const [lifted, setLifted] = useState<RoutineDrag["lifted"]>(null);
  const latest = useRef({ data, move, reduce });
  latest.current = { data, move, reduce };
  const draggedAt = useRef(Number.NEGATIVE_INFINITY);

  const known = useRef<Record<SectionKey, SectionBox>>({});
  const setBox = useCallback(
    (key: SectionKey, box: SectionBox | null) => {
      const { [key]: _old, ...rest } = known.current;
      known.current = box ? { ...rest, [key]: box } : rest;
      boxes.value = known.current;
    },
    [boxes],
  );

  /** Where the list is, or is about to be. */
  const offset = useDerivedValue(() => scrollingTo.value ?? scrollY.value);
  /** The finger from the top of the visible list. */
  const fingerInView = useDerivedValue(() => {
    const h = held.value;
    return h ? h.contentY - h.scrollY + fingerY.value - h.screenY : 0;
  });
  const over = useDerivedValue<SectionKey | null>(() => {
    const h = held.value;
    if (!h || !following.value) return null;
    const key = sectionAt(
      boxes.value,
      fingerInView.value,
      offset.value,
      visibleHeight.value,
    );
    // Its own section isn't somewhere to go.
    return key === h.section ? null : key;
  });
  const tick = useCallback(() => Haptic.tick(), []);
  useAnimatedReaction(
    () => over.value,
    (now, before) => {
      if (now !== null && now !== before) scheduleOnRN(tick);
    },
  );

  // Memoised, because a new callback restarts the frame clock.
  const onFrame = useCallback(
    (frame: FrameInfo) => {
      "worklet";
      if (!following.value) return;
      const speed = edgeScrollSpeed(fingerInView.value, visibleHeight.value);
      if (speed === 0) {
        if (scrollingTo.value === null) return;
        // Keep the offset until the scroll events catch up with it, or the
        // target would slip back just as the finger leaves the edge.
        const end = clampScroll(
          scrollingTo.value,
          contentHeight.value,
          viewportHeight.value,
        );
        scrollingTo.value = Math.abs(scrollY.value - end) < 1 ? null : end;
        return;
      }
      const step = (speed * (frame.timeSincePreviousFrame ?? 0)) / 1000;
      const next = clampScroll(
        (scrollingTo.value ?? scrollY.value) + step,
        contentHeight.value,
        viewportHeight.value,
      );
      if (next === scrollingTo.value) return;
      scrollingTo.value = next;
      scrollTo(ref, 0, next, false);
    },
    [
      following,
      fingerInView,
      viewportHeight,
      visibleHeight,
      contentHeight,
      scrollingTo,
      scrollY,
      ref,
    ],
  );
  const edgeScroll = useFrameCallback(onFrame, false);

  /** True once a drop has saved, until the card is down. */
  const [saved, setSaved] = useState(false);
  const landed = useCallback(() => {
    edgeScroll.setActive(false);
    setLifted(null);
  }, [edgeScroll]);

  const putBack = useCallback(() => {
    draggedAt.current = Date.now();
    const duration = latest.current.reduce ? 0 : PUT_BACK_MS;
    scheduleOnUI(() => {
      following.value = false;
      if (held.value === null) return;
      lift.value = withTiming(
        0,
        { duration, reduceMotion: ReduceMotion.Never },
        () => {
          held.value = null;
          scrollingTo.value = null;
          scheduleOnRN(landed);
        },
      );
    });
  }, [following, scrollingTo, held, lift, landed]);

  const phase = useRef<"idle" | "dragging" | "landing">("idle");
  /** Ends a drag without a write. Does nothing if the card is already landing. */
  const cancel = useCallback(() => {
    if (phase.current !== "dragging") return;
    phase.current = "idle";
    putBack();
  }, [putBack]);

  const away = useRef(AppState.currentState === "background");
  const pickedUp = useCallback(
    (id: Uuid, section: SectionKey) => {
      phase.current = "dragging";
      // The app left the screen while the pick-up was on its way here.
      if (away.current) return cancel();
      Haptic.click();
      setLifted({ id, section });
      edgeScroll.setActive(true);
    },
    [edgeScroll, cancel],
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
  useEffect(() => {
    if (!saved) return;
    const putDown = () => {
      phase.current = "idle";
      held.value = null;
      lift.value = 0;
      scrollingTo.value = null;
      setSaved(false);
      landed();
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
  }, [saved, data, lifted, held, lift, scrollingTo, landed]);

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
  const scroll = useMemo(
    () => ({
      testID: "routine-list",
      ref,
      onScroll,
      onLayout: (e: LayoutChangeEvent) => {
        viewportHeight.value = e.nativeEvent.layout.height;
      },
      onContentSizeChange: (_width: number, height: number) => {
        contentHeight.value = height;
      },
    }),
    [ref, onScroll, viewportHeight, contentHeight],
  );

  return {
    lifted,
    justDragged,
    scroll,
    setBox,
    boxes,
    held,
    following,
    fingerY,
    scrollingTo,
    scrollY,
    offset,
    lift,
    over,
    pickedUp,
    dropped,
    nameOf,
    putBack: cancel,
  };
}

/**
 * Reports where a view sits in its parent. The web calls `onLayout` when a view
 * changes size but not when it moves, so there it also looks after each render.
 */
function useBox(onBox: (box: SectionBox) => void) {
  const ref = useAnimatedRef<Animated.View>();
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
  const { setBox, over } = drag;
  useEffect(() => () => setBox(section, null), [setBox, section]);
  const box = useBox((b) => setBox(section, b));
  const highlight = useAnimatedStyle(() => ({
    opacity: over.value === section ? 1 : 0,
  }));
  return (
    <Animated.View
      testID={`section-${section}`}
      {...box}
      // The card draws over the sections below its own.
      style={[styles.section, drag.lifted?.section === section && styles.onTop]}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.highlight, highlight]}
      />
      {children}
    </Animated.View>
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
    held,
    following,
    fingerY,
    scrollingTo,
    scrollY,
    offset,
    lift,
    over,
    boxes,
    pickedUp,
    dropped,
    putBack,
  } = drag;
  const cardY = useSharedValue(0);
  const box = useBox((b) => {
    cardY.value = b.y;
  });
  // Worklets copy every object they name, so they get these and not `drag`.
  const listRef = drag.scroll.ref;
  const cardRef = box.ref;
  const pan = usePanGesture({
    testID: `drag-${id}`,
    enabled,
    maxPointers: 1,
    activateAfterLongPress: PICK_UP_MS,
    // Only the long press picks a card up. By default a move of exactly the touch slop does too.
    minDistance: 10_000,
    onActivate: (e) => {
      "worklet";
      // One card at a time, and not while the last one is landing.
      if (held.value !== null) return;
      const sectionY = boxes.value[section]?.y ?? 0;
      if (WEB) {
        // The card may have moved since its last render. See `useBox`.
        const list = measure(listRef);
        const card = measure(cardRef);
        if (list && card)
          cardY.value = card.pageY - list.pageY + scrollY.value - sectionY;
      }
      const homeY = sectionY + cardY.value;
      held.value = {
        id,
        section,
        screenY: e.absoluteY,
        contentY: homeY + e.y,
        scrollY: scrollY.value,
        homeY,
      };
      fingerY.value = e.absoluteY;
      scrollingTo.value = null;
      lift.value = 1;
      following.value = true;
      scheduleOnRN(pickedUp, id, section);
    },
    onUpdate: (e) => {
      "worklet";
      if (following.value && held.value?.id === id) fingerY.value = e.absoluteY;
    },
    onFinalize: (e) => {
      "worklet";
      if (!following.value || held.value?.id !== id) return;
      const target = over.value;
      following.value = false;
      if (e.canceled) scheduleOnRN(putBack);
      else scheduleOnRN(dropped, id, target);
    },
  });
  const moved = useAnimatedStyle(() => {
    const h = held.value;
    // The section check keeps the card still once the list draws it in its new place.
    if (!h || h.id !== id || h.section !== section)
      return { transform: [{ translateY: 0 }, { scale: 1 }] };
    // If the list shifts under the drag, the card stays with the finger.
    const homeY = (boxes.value[section]?.y ?? 0) + cardY.value;
    const y =
      fingerY.value - h.screenY + offset.value - h.scrollY + h.homeY - homeY;
    return {
      transform: [
        { translateY: y * lift.value },
        { scale: reduce ? 1 : 1 + 0.03 * lift.value },
      ],
    };
  });
  const up = drag.lifted?.id === id && drag.lifted.section === section;
  return (
    // On Android the detector is a view of its own, so the card's place in its
    // section and its order over the other cards belong to a view around it.
    <Animated.View testID={`card-${id}`} {...box} style={up && styles.onTop}>
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Animated.View style={[styles.card, moved, up && styles.up]}>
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
  const { over, nameOf } = drag;
  const [target, setTarget] = useState<SectionKey | null>(null);
  useAnimatedReaction(
    () => over.value,
    (now, before) => {
      if (now !== before) scheduleOnRN(setTarget, now);
    },
  );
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
