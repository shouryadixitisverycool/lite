// Everything 3D on a screen goes in one StageBox: the equipment you load, the
// figures, or both. Only the screen in front has a GL view, so there is never
// more than one.
import { useIsFocused } from "expo-router";
import {
  Component,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  type PanGestureActiveEvent,
  usePanGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import { stage as iron, type NodeSpec } from "@/iron/stage";
import { useColorScheme } from "@/ui/color-scheme";
import { Haptic } from "@/ui/haptic";
import { useReduceMotion } from "@/ui/reduce-motion";
import { useColors } from "@/ui/theme";
import { Director } from "./director";
import { stage as people, type Scene } from "./engine";
import { GlCanvas } from "./gl-canvas";

export { stage as people } from "./engine";

/** The equipment first, so a figure standing by it draws over it. */
const director = new Director([iron, people]);
if (__DEV__ && typeof window !== "undefined")
  Object.assign(window, { __people: people, __iron: iron });

const BoxWidth = createContext(360);

/** A screen without GL is flat colour here, and every control still works. */
class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Where the 3D goes, with labels and controls as children on top of it. */
export function StageBox({
  scene = null,
  nodes = NO_NODES,
  ground,
  style,
  children,
}: {
  /** Who is standing there. Memoize it. */
  scene?: Scene | null;
  /** The equipment, in this box's own pixels. */
  nodes?: readonly NodeSpec[];
  /** The colour behind it, the page's unless it sits on something else. */
  ground?: string;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const c = useColors();
  const dark = useColorScheme() === "dark";
  const focused = useIsFocused();
  const reduced = useReduceMotion() !== false;
  const [size, setSize] = useState({ width: 360, height: 0 });
  const color = ground ?? c.background;
  // The next screen starts with an empty floor instead of this one's people walking over.
  useEffect(() => {
    if (!focused) return;
    return () => {
      people.reset();
      iron.reset();
    };
  }, [focused]);
  useEffect(() => {
    if (!focused) return;
    people.calm = reduced;
    iron.reduced = reduced;
    iron.theme(dark, color);
    director.background(color);
  }, [focused, reduced, dark, color]);
  useEffect(() => {
    if (focused) director.resize(size.width, size.height);
  }, [focused, size]);
  useEffect(() => {
    if (focused && scene) people.setScene(scene);
  }, [focused, scene]);
  useEffect(() => {
    if (focused) iron.set(nodes);
  }, [focused, nodes]);
  return (
    <GestureHandlerRootView
      style={[styles.box, { backgroundColor: color }, style]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setSize({ width, height });
      }}
    >
      {focused && (
        <Quiet>
          <View
            style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <GlCanvas director={director} />
          </View>
        </Quiet>
      )}
      <BoxWidth.Provider value={size.width}>{children}</BoxWidth.Provider>
    </GestureHandlerRootView>
  );
}

const NO_NODES: readonly NodeSpec[] = [];

/** Children that follow a figure's head or feet. Hidden from touches unless `touchable`. */
export function Follow({
  id,
  point,
  dx = 0,
  dy = 0,
  width = 140,
  touchable = false,
  children,
}: {
  id: string;
  point: "head" | "feet";
  dx?: number | undefined;
  dy?: number | undefined;
  width?: number | undefined;
  touchable?: boolean | undefined;
  children: ReactNode;
}) {
  const screen = useContext(BoxWidth);
  const at = useRef(new Animated.ValueXY({ x: -999, y: -999 })).current;
  const last = useRef({ x: -999, y: -999 });
  const there = useRef(new Animated.Value(1)).current;
  const hidden = useRef(false);
  useEffect(() => {
    const move = () => {
      const p = people.where(id, point);
      if (!p) return;
      // People crossing would stack their names, so a name waits for its person to arrive.
      const walking = people.walking(id);
      if (walking !== hidden.current) {
        hidden.current = walking;
        Animated.timing(there, {
          toValue: walking ? 0 : 1,
          duration: walking ? 60 : 160,
          useNativeDriver: true,
        }).start();
      }
      if (Math.abs(p.x - last.current.x) + Math.abs(p.y - last.current.y) < 0.3)
        return;
      last.current = p;
      // A label at the edge stays readable. Someone off screen keeps theirs off screen too.
      const half = width / 2 + 6;
      const x =
        p.x > 0 && p.x < screen
          ? Math.max(half - dx, Math.min(screen - half - dx, p.x))
          : p.x;
      at.setValue({ x, y: p.y });
    };
    move();
    return people.onFrame(move);
  }, [at, there, id, point, dx, width, screen]);
  return (
    <Animated.View
      style={[
        styles.follow,
        {
          width,
          marginLeft: -width / 2 + dx,
          marginTop: dy,
          pointerEvents: touchable ? "box-none" : "none",
          opacity: there,
          transform: at.getTranslateTransform(),
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/**
 * The touch area over a body. Drag sideways to turn it, tap a muscle or a
 * person. Vertical drags are left to whatever scrolls around it.
 */
export function BodyTouch({
  id,
  onMuscle,
  onPerson,
  onSide,
  style,
  children,
  label,
  onStep,
  valueText,
}: {
  /** The figure that turns under the finger. Null for a group, which only takes taps. */
  id: string | null;
  onMuscle?: ((muscle: number, id: string) => void) | undefined;
  onPerson?: ((id: string) => void) | undefined;
  onSide?: ((side: "front" | "back") => void) | undefined;
  style?: StyleProp<ViewStyle> | undefined;
  children?: ReactNode | undefined;
  label?: string | undefined;
  /** Screen readers step through muscles or people with this instead of dragging. */
  onStep?: ((direction: -1 | 1) => void) | undefined;
  valueText?: string | undefined;
}) {
  const side = useRef<"front" | "back">("front");
  const lastX = useRef(0);
  const pan = usePanGesture({
    runOnJS: true,
    enabled: id !== null,
    testID: "body-drag",
    activeOffsetX: [-10, 10],
    failOffsetY: [-22, 22],
    onActivate: () => {
      lastX.current = 0;
      if (id) side.current = people.sideOf(id);
      people.wake();
    },
    onUpdate: (e: PanGestureActiveEvent) => {
      if (!id) return;
      people.spinBy(id, (e.translationX - lastX.current) * 0.0125);
      lastX.current = e.translationX;
    },
    // Canceled is the system taking the finger away, like Android's back from the edge.
    onDeactivate: (e: PanGestureActiveEvent & { canceled: boolean }) => {
      if (!id) return;
      const now = people.release(id, e.canceled ? 0 : e.velocityX * 0.0125);
      if (now === side.current) return;
      side.current = now;
      Haptic.tick();
      onSide?.(now);
    },
  });
  const tap = useTapGesture({
    testID: "body-tap",
    runOnJS: true,
    maxDuration: 400,
    // A quick flick is a turn or a swipe, never a tap on whatever it started on.
    maxDistance: 12,
    onDeactivate: (e) => {
      const hit = people.pick(e.x, e.y, id && !onPerson ? id : undefined);
      if (!hit) return;
      if (onMuscle && hit.muscle !== null && (id === null || hit.id === id))
        onMuscle(hit.muscle, hit.id);
      else onPerson?.(hit.id);
    },
  });
  const gesture = useSimultaneousGestures(pan, tap);
  const actions = useMemo(
    () => (onStep ? [{ name: "increment" }, { name: "decrement" }] : undefined),
    [onStep],
  );
  return (
    <GestureDetector gesture={gesture}>
      <View
        style={style}
        collapsable={false}
        {...(label && {
          accessible: true,
          accessibilityLabel: label,
          accessibilityRole: onStep
            ? ("adjustable" as const)
            : ("image" as const),
          ...(valueText && { accessibilityValue: { text: valueText } }),
          ...(actions && {
            accessibilityActions: actions,
            onAccessibilityAction: (e: {
              nativeEvent: { actionName: string };
            }) => onStep?.(e.nativeEvent.actionName === "increment" ? 1 : -1),
          }),
        })}
      >
        {children}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  box: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", overflow: "hidden" },
  follow: { position: "absolute", left: 0, top: 0, alignItems: "center" },
});
