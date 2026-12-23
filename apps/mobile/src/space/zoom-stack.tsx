import {
  createStandardRouterNavigator,
  type DefaultRouterOptions,
  type NavigationAction,
  type NavigationState,
  type NavigatorContentProps,
  type RouterFactory,
  router,
  StackRouter,
} from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  makeMutable,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { Haptic } from "@/ui/haptic";
import { useColors } from "@/ui/theme";
import { Glyph } from "./glyph";
import { type Rect, takeOrigin } from "./origin";
import { PinchContext } from "./pinch";
import { SPRING, useStill } from "./reduce-motion";

/**
 * The app's navigator. A route doesn't slide over the last one: it grows out
 * of the rect you touched while the screen it's on rushes past, and going
 * back shrinks it into the same rect. The route stack, deep links, the
 * hardware back button and `usePreventRemove` are expo-router's own.
 */

interface Item {
  key: string;
  element: ReactNode;
  origin: Rect;
  progress: SharedValue<number>;
  /** Off the stack already, still on screen while it shrinks. */
  leaving: boolean;
}

interface Injected {
  goBack: () => void;
  isPinned: (key: string) => boolean;
}

type Options = Record<string, never>;
type Props = NavigatorContentProps<
  Options,
  Record<string, { data: undefined; canPreventDefault: false }>,
  object,
  Injected
>;

/** Under this much of a pinch or drag, letting go springs back. */
const KEEP = 0.72;

function ZoomStackContent({ state, descriptors, goBack, isPinned }: Props) {
  const { width, height } = useWindowDimensions();
  const still = useStill();
  const items = useRef<Item[]>([]);
  const [, redraw] = useState(0);
  const drop = useCallback((key: string) => {
    items.current = items.current.filter((i) => i.key !== key || !i.leaving);
    redraw((n) => n + 1);
  }, []);

  const routes = state.routes.slice(0, state.index + 1);
  const live = new Set(routes.map((r) => r.key));
  const fallback: Rect = {
    x: width / 2 - 60,
    y: height * 0.62,
    w: 120,
    h: 120,
  };
  const known = new Map(items.current.map((i) => [i.key, i]));
  const first = items.current.length === 0;
  const next: Item[] = routes.map((route, i) => {
    const old = known.get(route.key);
    const element = descriptors[route.key]?.render() ?? null;
    if (old) return { ...old, element, leaving: false };
    return {
      key: route.key,
      element,
      origin: (i > 0 ? takeOrigin() : null) ?? fallback,
      // What's there at launch is just there. Nothing to grow from.
      progress: makeMutable(first || i === 0 ? 1 : 0),
      leaving: false,
    };
  });
  // Popped routes stay above the new top while they shrink.
  for (const old of items.current)
    if (!live.has(old.key)) next.push({ ...old, leaving: true });
  items.current = next;

  const topKey = routes.at(-1)?.key;
  const leavingKeys = next
    .filter((i) => i.leaving)
    .map((i) => i.key)
    .join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the stack changes, and reads the ref for the rest
  useEffect(() => {
    for (const item of items.current) {
      const { progress, key } = item;
      if (item.leaving) {
        const done = (finished?: boolean) => {
          "worklet";
          if (finished) scheduleOnRN(drop, key);
        };
        progress.value = still
          ? withTiming(0, { duration: 120 }, done)
          : withSpring(0, { ...SPRING, overshootClamping: true }, done);
      } else if (progress.value < 1)
        progress.value = still
          ? withTiming(1, { duration: 120 })
          : withSpring(1, SPRING);
    }
  }, [topKey, leavingKeys, still, drop]);

  return (
    <View style={StyleSheet.absoluteFill}>
      {next.map((item, i) => (
        <Layer
          key={item.key}
          item={item}
          child={next[i + 1]}
          root={i === 0}
          top={item.key === topKey}
          width={width}
          height={height}
          goBack={goBack}
          isPinned={isPinned}
        >
          {item.element}
        </Layer>
      ))}
    </View>
  );
}

interface ZoomControls {
  /** 0 shrunk into its origin, 1 filling the screen. */
  progress: SharedValue<number>;
  close: () => void;
}
const ZoomContext = createContext<ZoomControls | null>(null);

function Layer({
  item,
  child,
  root,
  top,
  width,
  height,
  goBack,
  isPinned,
  children,
}: {
  item: Item;
  child: Item | undefined;
  root: boolean;
  top: boolean;
  width: number;
  height: number;
  goBack: () => void;
  isPinned: (key: string) => boolean;
  children: ReactNode;
}) {
  const c = useColors();
  const still = useStill();
  const { key, progress, origin } = item;
  const none = useSharedValue(0);
  const childProgress = child?.progress ?? none;
  const to = child?.origin ?? origin;

  const close = useCallback(() => {
    Haptic.zoomOut();
    goBack();
  }, [goBack]);

  const finish = useCallback(
    (shut: boolean) => {
      // A draft that would be lost asks first, so the screen comes back full.
      if (shut && !isPinned(key)) return close();
      progress.value = withSpring(1, SPRING);
      if (shut) goBack();
    },
    [close, goBack, isPinned, key, progress],
  );

  const pinching = useSharedValue(false);
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(!root && top)
        .onStart(() => {
          pinching.value = true;
        })
        .onUpdate((e) => {
          progress.value = Math.min(1, Math.max(0.05, 1 - (1 - e.scale) * 1.5));
        })
        .onEnd((e) => {
          scheduleOnRN(finish, progress.value < KEEP || e.velocity < -1.2);
        })
        .onFinalize(() => {
          pinching.value = false;
        }),
    [root, top, finish, progress, pinching],
  );
  const hands = useMemo(() => ({ pinch, pinching }), [pinch, pinching]);

  const layer = useAnimatedStyle(() => {
    const p = progress.value;
    const q = childProgress.value;
    if (still)
      return {
        opacity: p,
        display: q >= 0.999 ? ("none" as const) : ("flex" as const),
      };
    // Opening: from the touched rect to the whole screen.
    const s0 = Math.max(0.06, Math.min(origin.w / width, origin.h / height));
    const s = s0 ** (1 - p);
    const k = s0 === 1 ? 1 : (s - s0) / (1 - s0);
    const ox = origin.x + origin.w / 2 - width / 2;
    const oy = origin.y + origin.h / 2 - height / 2;
    // Something opening on top of this: the camera dives at its rect.
    const zoom = Math.min(3.2, Math.max(1.6, width / Math.max(1, to.w)));
    const z = zoom ** q;
    const cx = to.x + to.w / 2 - width / 2;
    const cy = to.y + to.h / 2 - height / 2;
    return {
      opacity: Math.min(1, p * 3) * (1 - Math.max(0, (q - 0.35) / 0.65)),
      display: q >= 0.999 ? ("none" as const) : ("flex" as const),
      borderRadius: 34 * (1 - k),
      transform: [
        { translateX: ox * (1 - k) - cx * (z - 1) },
        { translateY: oy * (1 - k) - cy * (z - 1) },
        { scale: s * z },
      ],
    };
  });

  const controls = useMemo(
    () => (root ? null : { progress, close }),
    [root, progress, close],
  );

  return (
    <GestureDetector gesture={pinch}>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: c.background, overflow: "hidden" },
          layer,
        ]}
        pointerEvents={top ? "auto" : "none"}
        accessibilityElementsHidden={!top}
        importantForAccessibility={top ? "auto" : "no-hide-descendants"}
        aria-hidden={!top}
      >
        <ZoomContext value={controls}>
          <PinchContext value={hands}>{children}</PinchContext>
          {!root && <Shrink finish={finish} progress={progress} />}
        </ZoomContext>
      </Animated.View>
    </GestureDetector>
  );
}

/** Room a pushed screen leaves at the bottom for the shrink corner. */
export const SHRINK_SPACE = 84;

/**
 * The one-thumb way out, in the same corner of every screen: tap it, or drag
 * it and the screen shrinks with your thumb.
 */
function Shrink({
  finish,
  progress,
}: {
  finish: (shut: boolean) => void;
  progress: SharedValue<number>;
}) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(6)
        .onStart(() => {
          scheduleOnRN(Haptic.lift);
        })
        .onUpdate((e) => {
          const far = Math.hypot(e.translationX, e.translationY);
          progress.value = Math.max(0.12, 1 - far / 320);
        })
        .onEnd(() => {
          scheduleOnRN(finish, progress.value < KEEP);
        }),
    [finish, progress],
  );
  return (
    <GestureDetector gesture={drag}>
      <Pressable
        onPress={() => finish(true)}
        accessibilityRole="button"
        accessibilityLabel="Back"
        style={{
          position: "absolute",
          left: 14,
          bottom: 14 + bottom,
          width: 56,
          height: 56,
          borderRadius: 7,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: c.secondary,
        }}
      >
        <Glyph name="shrink" size={24} />
      </Pressable>
    </GestureDetector>
  );
}

export const ZoomStack = createStandardRouterNavigator(
  ZoomStackContent,
  // StackRouter's own type misses this signature under exactOptionalPropertyTypes.
  StackRouter as unknown as RouterFactory<
    NavigationState,
    NavigationAction,
    DefaultRouterOptions
  >,
  {
    createProps: ({ navigation, isRemovalPrevented }) => ({
      goBack: () => {
        if (navigation.canGoBack()) navigation.goBack();
        // A deep link with nothing under it still has somewhere to shrink to.
        else router.replace("/");
      },
      isPinned: isRemovalPrevented,
    }),
  },
);
