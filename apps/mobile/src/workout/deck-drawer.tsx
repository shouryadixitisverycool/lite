// The deck opens and closes like a drawer. Closed, it's a small card that floats
// over the list. Both are laid out as a slide starts, and then only clips and
// transforms move: the open deck slides down and shrinks into the card's place,
// while the card fades in over it. So the 3D never gets another size on the way,
// and the slide runs without layout or JavaScript.
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Keyboard,
  Platform,
  View,
  type ViewInstance,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { CARD_RADIUS, floatingCard } from "@/ui/floating-card";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { sizeOf } from "@/ui/size-of";
import { themedStyles } from "@/ui/theme";
import { BELOW, FLOATING_MAX } from "./floating-bar";
import { useScreenReader } from "./stage-view";

/** A flick in points a second goes on by itself, like the sheets' (ui/bottom-sheet.tsx). */
const FLICK = 500;
/** Without a slide to follow the finger, this far opens or closes it. */
const FAR = 80;
/** How far a finger goes before it drags. On the card it may be a tap on the check that slipped. */
const STRIP_STARTS: [number, number] = [-7, 7];
const CARD_STARTS: [number, number] = [-10, 16];
/** Further than any finger goes. */
const NEVER = 1e5;
const FAILS_X: [number, number] = [-16, 16];
/** By then you see the one that comes, so taps are for it. The card only shows near the end. */
const FRONT_MS = { panel: 120, card: 220 };

interface Slide {
  /** The open deck's height, and the closed one's. */
  panel: number;
  card: number;
  /** How far the deck's upper edge goes. */
  travel: number;
  /** The card's width as a part of the deck's. */
  scale: number;
  /**
   * How the open deck's rest strip turns into the card's smaller one: the height of each, how
   * much taller the first is at the end, and how wide the card's is. Null with only one of
   * them there.
   */
  rest: { full: number; small: number; taller: number; width: number } | null;
}

interface DragEnd {
  canceled: boolean;
  translationY: number;
  velocityY: number;
}

/** How much you see of something as the deck slides. Null while it stands still. */
export type Fade = Animated.AnimatedInterpolation<number> | null;
type Turn = Animated.AnimatedInterpolation<string> | string;

export interface DeckDrawer {
  /** The open deck is there, also on its way. */
  panel: boolean;
  /** The closed one is, also on its way. */
  card: boolean;
  /** Open, and not on its way. */
  stands: boolean;
  /**
   * The list ends at the deck. Only with the keyboard up, so a note you type scrolls clear
   * of both, or with a screen reader, so it finds no row under the deck. Else the list goes
   * on under the deck. It would jump if it got taller as the deck starts to close.
   */
  docked: boolean;
  /** Where the keyboard starts on the screen. Null while it's down. */
  keyboardTop: number | null;
  slide: Slide | null;
  /** Where a finger can start to take it. At rest it only goes the one way, and the other way would start a slide you don't see. */
  ways: "up" | "down" | "both";
  open: boolean;
  /** Which of the two takes the taps. */
  front: "panel" | "card";
  panelRef: RefObject<ViewInstance | null>;
  cardRef: RefObject<ViewInstance | null>;
  restRef: RefObject<ViewInstance | null>;
  cardRestRef: RefObject<ViewInstance | null>;
  /** 0 open, `travel` closed. */
  y: Animated.AnimatedNode;
  turn: Turn;
  still: boolean;
  onOpen(open: boolean): void;
  grab(): void;
  letGo(e: DragEnd): void;
  drag: Animated.Value;
  bottom: number;
}

export function useDeckDrawer({
  open,
  gone,
  bottom,
  onOpen,
  onHold,
}: {
  open: boolean;
  /** The deck isn't on the screen, as in Zen. A slide can't go on without it, so it's over. */
  gone: boolean;
  /** What the deck keeps free at the bottom for the system's own bar. */
  bottom: number;
  /** Opened or closed by hand. */
  onOpen(open: boolean): void;
  /** A finger took the deck, or let it go. */
  onHold(held: boolean): void;
}): DeckDrawer {
  const still = useReduceMotion() !== false || gone;
  /** What it was when it last stood still. */
  const [settled, setSettled] = useState(open);
  const [slide, setSlide] = useState<Slide | null>(null);
  const [held, setHeld] = useState(false);
  if (still && (settled !== open || slide || held)) {
    setSettled(open);
    setSlide(null);
    setHeld(false);
  }
  const moving = !still && (held || settled !== open);
  // Not under a finger, whose drag is already on.
  const way = slide ? "both" : open ? "down" : "up";
  const [ways, setWays] = useState<DeckDrawer["ways"]>(way);
  if (!held && ways !== way) setWays(way);
  const reader = useScreenReader() === true;
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  useEffect(() => {
    const subs = [
      Keyboard.addListener("keyboardDidShow", (e) =>
        setKeyboardTop(e.endCoordinates.screenY),
      ),
      Keyboard.addListener("keyboardDidHide", () => setKeyboardTop(null)),
    ];
    return () => {
      for (const s of subs) s.remove();
    };
  }, []);
  const panelRef = useRef<ViewInstance>(null);
  const cardRef = useRef<ViewInstance>(null);
  const restRef = useRef<ViewInstance>(null);
  const cardRestRef = useRef<ViewInstance>(null);

  // Where the deck is on its own, and what the finger adds. The finger's part never goes
  // through JavaScript, so it can't be behind.
  const at = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.Value(0)).current;
  const y = useMemo(() => Animated.add(at, drag), [at, drag]);
  /** What earlier drags of this slide added, where this one started, and how fast it ended. */
  const hand = useRef({ sum: 0, from: 0, velocity: 0 }).current;
  /** Set until the phone has said where a slide was as a finger took it. Then it runs what waits. */
  const asks = useRef<{ run: (() => void) | null } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `open` too, to measure again for a new target
  useLayoutEffect(() => {
    if (slide || !moving) return;
    const panel = sizeOf(panelRef.current);
    const card = sizeOf(cardRef.current);
    const travel =
      panel && card ? panel.height - card.height - BELOW - bottom : 0;
    if (!panel || !card || travel < 20) {
      if (!held) setSettled(open);
      return;
    }
    const from = settled ? 0 : travel;
    at.setValue(from);
    if (!held) {
      hand.sum = 0;
      drag.setOffset(0);
      drag.setValue(0);
    }
    hand.from = from;
    const scale = card.width / panel.width;
    const full = sizeOf(restRef.current);
    const small = sizeOf(cardRestRef.current);
    // The card's strip ends inside of its border.
    const border = small ? (card.width - small.width) / 2 : 0;
    setSlide({
      panel: panel.height,
      card: card.height,
      travel,
      scale,
      rest: full &&
        small && {
          taller: full.height - (small.height + border) / scale,
          full: full.height,
          small: small.height,
          width: small.width,
        },
    });
  }, [slide, moving, held, open, settled, bottom]);

  useLayoutEffect(() => {
    if (!slide || held) return;
    const { velocity } = hand;
    hand.velocity = 0;
    /** A finger took the deck, or it's going elsewhere. This spring may just have ended. */
    let over = false;
    Animated.spring(at, {
      toValue: (open ? 0 : slide.travel) - hand.sum,
      velocity,
      bounciness: 0,
      restDisplacementThreshold: 0.5,
      restSpeedThreshold: 10,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished || over) return;
      setSettled(open);
      setSlide(null);
    });
    return () => {
      over = true;
    };
  }, [slide, held, open, at, hand]);

  const target = open ? "panel" : "card";
  const [front, setFront] = useState<"panel" | "card">(target);
  if (!moving && !slide && front !== target) setFront(target);
  useEffect(() => {
    const t = setTimeout(() => setFront(target), FRONT_MS[target]);
    return () => clearTimeout(t);
  }, [target]);

  const turn = useMemo<Turn>(
    () =>
      slide
        ? (y as Animated.Value).interpolate({
            inputRange: [0, slide.travel],
            outputRange: ["0deg", "180deg"],
            extrapolate: "clamp",
          })
        : settled
          ? "0deg"
          : "180deg",
    [slide, settled, y],
  );

  return {
    panel: settled || moving || slide !== null,
    card: !settled || moving || slide !== null,
    stands: settled && !slide,
    docked: settled && !slide && (keyboardTop !== null || reader),
    keyboardTop,
    slide,
    ways,
    open,
    front,
    panelRef,
    cardRef,
    restRef,
    cardRestRef,
    y,
    turn,
    still,
    onOpen,
    drag,
    bottom,
    grab: () => {
      onHold(true);
      if (still) return;
      if (slide) {
        const ask: { run: (() => void) | null } = { run: null };
        const { sum } = hand;
        asks.current = ask;
        at.stopAnimation((value) => {
          // Taken again before the answer came: that drag has its own.
          if (asks.current !== ask) return;
          asks.current = null;
          hand.from = value + sum;
          ask.run?.();
        });
      } else {
        asks.current = null;
        hand.sum = 0;
        hand.from = 0;
        drag.setOffset(0);
      }
      setHeld(true);
    },
    letGo: ({ canceled, translationY, velocityY }) => {
      onHold(false);
      const velocity = canceled ? 0 : velocityY;
      if (slide) {
        // What the finger added stays, so nothing jumps, and the spring goes on from there.
        drag.extractOffset();
        hand.sum += translationY;
        hand.velocity = velocity;
      }
      const settle = () => {
        setHeld(false);
        let next = open;
        if (Math.abs(velocity) > FLICK) next = velocity < 0;
        else if (slide) next = hand.from + translationY < slide.travel / 2;
        else if (!canceled && Math.abs(translationY) > FAR)
          next = translationY < 0;
        if (next === open) return;
        Haptic.tick();
        onOpen(next);
      };
      if (asks.current) asks.current.run = settle;
      else settle();
    },
  };
}

function useDrag(
  deck: DeckDrawer,
  o: { testID: string; enabled: boolean; starts: [number, number] },
) {
  const latest = useRef(deck);
  latest.current = deck;
  const { drag, ways } = deck;
  const { testID, enabled } = o;
  const up = ways === "down" ? -NEVER : o.starts[0];
  const down = ways === "up" ? NEVER : o.starts[1];
  const config = useMemo(
    () => ({
      testID,
      enabled,
      maxPointers: 1,
      activeOffsetY: [up, down],
      // Sideways is for the rest of the screen, like going back.
      failOffsetX: FAILS_X,
      ...(Platform.OS === "web"
        ? {
            onUpdate: (e: { translationY: number }) =>
              drag.setValue(e.translationY),
          }
        : {
            useAnimated: true,
            onUpdate: Animated.event(
              [{ nativeEvent: { handlerData: { translationY: drag } } }],
              { useNativeDriver: true },
            ),
          }),
      onActivate: () => latest.current.grab(),
      onDeactivate: (e: DragEnd) => latest.current.letGo(e),
    }),
    [testID, enabled, up, down, drag],
  );
  // biome-ignore lint/suspicious/noExplicitAny: its type has no place for a native `Animated.event`
  return usePanGesture(config as any);
}

/** On its way out, a deck takes no taps and a screen reader passes it. */
const away = (leaves: boolean) =>
  ({
    accessibilityElementsHidden: leaves,
    importantForAccessibility: leaves ? "no-hide-descendants" : "auto",
  }) as const;

/**
 * Both decks. The parts in `panel` keep their place in the tree through every
 * slide, so a 3D view in it is never made again.
 */
export function DeckFrame({
  deck,
  still,
  panel,
  rest,
  card,
  cardRest,
  cardDrags,
  onPanelHeight,
  onCardHeight,
}: {
  deck: DeckDrawer;
  /** Taps on either deck do nothing. They don't reach the list under it either. */
  still: boolean;
  panel: ReactNode;
  /** The rest strip of the open deck. It stays in sight as the rest of it closes. */
  rest(fade: Fade): ReactNode;
  card: ReactNode;
  /**
   * The card's own rest strip, at its bottom. On the way a copy of it comes up in the open
   * deck's strip, at the size it ends with, as what's in that one goes away.
   */
  cardRest: ReactNode;
  /** False with the card's number pad up, where a slip would lose what you typed. */
  cardDrags: boolean;
  onPanelHeight(height: number): void;
  onCardHeight(height: number): void;
}) {
  const styles = useStyles();
  const { slide, open, bottom, y } = deck;
  const rig = useMemo(() => {
    if (!slide) return null;
    const { travel, scale } = slide;
    /** From one value to another between two parts of the way down. */
    const part = (start: number, stop: number, from: number, end: number) =>
      (y as Animated.Value).interpolate({
        inputRange: [travel * start, travel * stop],
        outputRange: [from, end],
        extrapolate: "clamp",
      });
    /** Follows `at`, which isn't a straight line, closely enough. */
    const along = (start: number, at: (t: number) => number) => {
      const stops = [0, 0.25, 0.5, 0.75, 1].map((k) => start + k * (1 - start));
      return (y as Animated.Value).interpolate({
        inputRange: stops.map((t) => travel * t),
        outputRange: stops.map(at),
        extrapolate: "clamp",
      });
    };
    const to = (from: number, end: number) => part(0, 1, from, end);
    /** How far the deck's upper edge goes down inside of its frame, whose lower edge goes up. */
    const down = slide.panel - slide.card / scale;
    const corner = to(0, CARD_RADIUS / scale);
    const taller = slide.rest?.taller ?? 0;
    const short = Math.max(0, -taller);
    const frameDown = (slide.panel * (1 - scale)) / 2 - BELOW - bottom;
    const scaleAt = (t: number) => 1 + t * (scale - 1);
    /** Where the upper edge of the deck's rest strip is on the screen, this part of the way down. */
    const restTop = (t: number) =>
      t * frameDown +
      scaleAt(t) *
        (slide.panel / 2 -
          bottom -
          (slide.rest?.full ?? 0) +
          t * (bottom + taller));
    const cardRestUp = Math.max(0, restTop(1) - restTop(0.65));
    return {
      frame: {
        borderBottomLeftRadius: corner,
        borderBottomRightRadius: corner,
        transform: [{ translateY: to(0, frameDown) }, { scale: to(1, scale) }],
      },
      body: {
        borderTopLeftRadius: corner,
        borderTopRightRadius: corner,
        transform: [{ translateY: to(0, down) }],
      },
      // Both strips keep their height until the slide is over, also when the rest ends on the way.
      // On a wide window the deck shrinks so much that its strip has to go on further down.
      rest: {
        height: slide.rest ? slide.rest.full + short : undefined,
        marginBottom: -short,
        transform: [{ translateY: to(0, bottom - down + taller) }],
      },
      // One after the other, so you never see two times through each other.
      restFull: slide.rest && part(0, 0.4, 1, 0),
      restSmall: slide.rest && {
        width: slide.rest.width,
        opacity: part(0.4, 0.75, 0, 1),
        // As big as the card's own all the way, whatever size the deck has by then.
        transform: [{ scale: along(0.4, (t) => 1 / scaleAt(t)) }],
      },
      card: {
        opacity: part(0.65, 1, 0, 1),
      },
      // The card's own strip fades in right over that copy, or you'd see two times.
      // It goes on below the card's edge, so nothing shows under it while it's higher up.
      cardRest: slide.rest && {
        height: slide.rest.small + cardRestUp,
        marginBottom: -cardRestUp,
        transform: [
          { translateY: along(0.65, (t) => restTop(t) - restTop(1)) },
        ],
      },
    };
  }, [slide, y, bottom]);
  const drag = useDrag(deck, {
    testID: "card-drag",
    enabled: cardDrags && (!open || slide !== null),
    starts: CARD_STARTS,
  });
  return (
    <View pointerEvents="box-none" style={styles.over}>
      <Animated.View
        ref={deck.panelRef}
        testID="deck-panel"
        onLayout={(e) => onPanelHeight(e.nativeEvent.layout.height)}
        collapsable={false}
        pointerEvents={
          deck.front !== "panel" ? "none" : still ? "box-only" : "box-none"
        }
        {...away(!open)}
        style={[
          !deck.panel && styles.hidden,
          !deck.stands && !slide && styles.unseen,
          rig && styles.clips,
          rig?.frame,
        ]}
      >
        <Animated.View
          collapsable={false}
          style={[
            styles.body,
            { paddingBottom: bottom },
            rig && styles.clips,
            rig?.body,
          ]}
        >
          {panel}
          <Animated.View
            ref={deck.restRef}
            testID="deck-rest"
            collapsable={false}
            style={[styles.rest, rig?.rest]}
          >
            {rest(rig?.restFull ?? null)}
            {rig?.restSmall && (
              <View
                testID="deck-rest-small"
                pointerEvents="none"
                {...away(true)}
                style={styles.restSmallPlace}
              >
                <Animated.View style={[styles.restSmall, rig.restSmall]}>
                  {cardRest}
                </Animated.View>
              </View>
            )}
            {rig && (
              <View
                style={[styles.under, { height: bottom, bottom: -bottom }]}
              />
            )}
          </Animated.View>
        </Animated.View>
      </Animated.View>
      {deck.card && card && (
        <View
          pointerEvents="box-none"
          style={[styles.cardPlace, { bottom: BELOW + bottom }]}
        >
          <GestureDetector gesture={drag}>
            <Animated.View
              ref={deck.cardRef}
              testID="deck-card"
              onLayout={(e) => onCardHeight(e.nativeEvent.layout.height)}
              collapsable={false}
              pointerEvents={
                deck.front !== "card" ? "none" : still ? "box-only" : "auto"
              }
              {...away(open)}
              style={[styles.card, rig?.card, deck.stands && styles.unseen]}
            >
              <View style={styles.cardClip}>
                {card}
                {cardRest && (
                  <Animated.View
                    ref={deck.cardRestRef}
                    testID="card-rest"
                    collapsable={false}
                    style={[styles.cardRest, rig?.cardRest]}
                  >
                    {cardRest}
                  </Animated.View>
                )}
              </View>
            </Animated.View>
          </GestureDetector>
        </View>
      )}
      {/* Holds on to the native values between slides, which the drag is tied to. */}
      <Animated.View
        style={[
          styles.holder,
          { transform: [{ translateY: y as Animated.Value }] },
        ]}
      />
    </View>
  );
}

/** The open deck's upper edge: how far you are, the grabber, and the button that closes it. */
export function DeckStrip({
  deck,
  marks,
  controls,
}: {
  deck: DeckDrawer;
  marks: ReactNode;
  /** False with the number pad up, where a slip would lose what you typed. */
  controls: boolean;
}) {
  const styles = useStyles();
  const drag = useDrag(deck, {
    testID: "deck-drag",
    enabled: controls,
    starts: STRIP_STARTS,
  });
  return (
    <GestureDetector gesture={drag}>
      <View collapsable={false} style={controls ? styles.strip : styles.bare}>
        <View style={controls && styles.marks}>{marks}</View>
        {controls && (
          <>
            <Grabber deck={deck} />
            <DeckArrow deck={deck} style={styles.stripArrow} />
          </>
        )}
      </View>
    </GestureDetector>
  );
}

/** For a finger only. A screen reader has the button in the corner. */
export function Grabber({
  deck,
  style,
}: {
  deck: DeckDrawer;
  style?: { height: number };
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tick"
      onPress={() => deck.onOpen(!deck.open)}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID="deck-grabber"
      style={[styles.grabberTouch, style]}
    >
      <View style={styles.grabber} />
    </Pressable>
  );
}

/** The button in the deck's upper right corner, open or closed. */
export function DeckArrow({
  deck,
  style,
}: {
  deck: DeckDrawer;
  style?: { height: number };
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tick"
      onPress={() => deck.onOpen(!deck.open)}
      accessibilityRole="button"
      accessibilityLabel={
        deck.open ? "Show fewer controls" : "Show more controls"
      }
      accessibilityState={{ expanded: deck.open }}
      hitSlop={style && { top: 8 }}
      style={[styles.arrow, style]}
    >
      <Animated.View style={{ transform: [{ rotate: deck.turn }] }}>
        <Icon name="keyboard_arrow_down" color="muted" />
      </Animated.View>
    </Pressable>
  );
}

const STRIP = 40;

const useStyles = themedStyles((c, dark) => ({
  over: { position: "absolute", left: 0, right: 0, bottom: 0 },
  hidden: { display: "none" },
  unseen: { opacity: 0 },
  clips: { overflow: "hidden" },
  body: dark
    ? { backgroundColor: c.surface }
    : { backgroundColor: c.surface, borderTopWidth: 1, borderColor: c.line },
  // Over all it slides across, also the buttons beside the numbers.
  rest: { zIndex: 2, backgroundColor: c.surface },
  restSmallPlace: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  restSmall: { transformOrigin: "top" },
  cardRest: { backgroundColor: c.surface },
  under: {
    position: "absolute",
    left: 0,
    right: 0,
    backgroundColor: c.surface,
  },
  cardPlace: {
    position: "absolute",
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  card: { width: "100%", maxWidth: FLOATING_MAX, ...floatingCard(c, dark) },
  // The card's own corners, inside of its border. Clipping the card would take its shadow.
  cardClip: { borderRadius: CARD_RADIUS - 1, overflow: "hidden" },
  holder: { position: "absolute", width: 0, height: 0 },
  strip: { height: STRIP, justifyContent: "center" },
  bare: { minHeight: 20, paddingTop: 8, paddingLeft: 16 },
  // Up to the grabber. More of them go on the next line.
  marks: { position: "absolute", left: 16, maxWidth: "36%" },
  grabberTouch: {
    position: "absolute",
    top: 0,
    alignSelf: "center",
    width: 88,
    height: STRIP,
    alignItems: "center",
  },
  grabber: {
    marginTop: 6,
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.faint,
  },
  arrow: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  stripArrow: { height: STRIP },
}));
