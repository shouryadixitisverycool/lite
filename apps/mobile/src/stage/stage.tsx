import { type ExpoWebGLRenderingContext, GLView } from "expo-gl";
import { useIsFocused } from "expo-router";
import {
  Component,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  AppState,
  type StyleProp,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import {
  GestureDetector,
  type PanGestureActiveEvent,
  usePanGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import { Haptic } from "@/ui/haptic";
import { type Scene, stage } from "./engine";

export { stage } from "./engine";

/** True while the system asks for less motion. */
export function useCalm(): boolean {
  const [calm, setCalm] = useState(stage.calm);
  useEffect(() => {
    let on = true;
    const apply = (v: boolean) => {
      stage.calm = v;
      if (on) setCalm(v);
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(apply, () => {});
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      apply,
    );
    return () => {
      on = false;
      sub.remove();
    };
  }, []);
  return calm;
}

/** Without a GL context the room is just its colour, and every control still works. */
class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The 3D view behind every screen. Rendered once, at the root. */
export function StageView() {
  useCalm();
  useEffect(() => {
    stage.pause(AppState.currentState === "background");
    const sub = AppState.addEventListener("change", (s) =>
      stage.pause(s !== "active"),
    );
    return () => {
      sub.remove();
      stage.detach();
    };
  }, []);
  return (
    <Quiet>
      <View
        style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onLayout={(e) =>
          stage.resize(e.nativeEvent.layout.width, e.nativeEvent.layout.height)
        }
      >
        <GLView
          style={StyleSheet.absoluteFill}
          msaaSamples={4}
          onContextCreate={(gl: ExpoWebGLRenderingContext) => {
            try {
              stage.attach(gl);
            } catch (e) {
              // An old GPU without what the shaders need: no bodies, all controls.
              if (__DEV__) console.warn("stage", e);
            }
          }}
        />
      </View>
    </Quiet>
  );
}

/** Puts a scene on the stage while this screen is focused. Memoize it; a new object re-aims. */
export function useScene(scene: Scene | null) {
  const focused = useIsFocused();
  useEffect(() => {
    if (focused && scene) stage.setScene(scene);
  }, [focused, scene]);
  useEffect(() => (focused ? () => stage.straighten() : undefined), [focused]);
}

/** For screens that live outside the navigator, like onboarding. */
export function useSceneNow(scene: Scene) {
  useEffect(() => stage.setScene(scene), [scene]);
}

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
  const { width: screen } = useWindowDimensions();
  const at = useRef(new Animated.ValueXY({ x: -999, y: -999 })).current;
  const last = useRef({ x: -999, y: -999 });
  const there = useRef(new Animated.Value(1)).current;
  const hidden = useRef(false);
  useEffect(() => {
    const move = () => {
      const p = stage.where(id, point);
      if (!p) return;
      // People crossing would stack their names, so a name waits for its person to arrive.
      const walking = stage.walking(id);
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
    return stage.onFrame(move);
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
  onSwipe,
  onSide,
  carry,
  onCarry,
  style,
  children,
  label,
  onStep,
  valueText,
}: {
  /** The figure that turns under the finger. Null for a room, where drags are swipes. */
  id: string | null;
  onMuscle?: ((muscle: number, id: string) => void) | undefined;
  onPerson?: ((id: string) => void) | undefined;
  /** A sideways flick, when there is no figure to turn. -1 is a flick to the left. */
  onSwipe?: ((direction: -1 | 1) => void) | undefined;
  onSide?: ((side: "front" | "back") => void) | undefined;
  /** Someone a finger can pick up and walk to someone else. */
  carry?: string | undefined;
  /** They were let go next to `id`. */
  onCarry?: ((id: string) => void) | undefined;
  style?: StyleProp<ViewStyle> | undefined;
  children?: ReactNode | undefined;
  label?: string | undefined;
  /** Screen readers step through muscles or people with this instead of dragging. */
  onStep?: ((direction: -1 | 1) => void) | undefined;
  valueText?: string | undefined;
}) {
  const side = useRef<"front" | "back">("front");
  const lastX = useRef(0);
  const held = useRef(false);
  const beside = useRef<string | null>(null);
  const drag = {
    onActivate: (e: PanGestureActiveEvent) => {
      lastX.current = 0;
      beside.current = null;
      if (id) side.current = stage.sideOf(id);
      const [x, y] = [
        e.absoluteX - e.translationX,
        e.absoluteY - e.translationY,
      ];
      held.current =
        !!carry && stage.pick(x, y)?.id === carry && stage.lift(carry, x, y);
      if (held.current) Haptic.touch();
      stage.wake();
    },
    onUpdate: (e: PanGestureActiveEvent) => {
      if (held.current) {
        const near = stage.carry(e.absoluteX, e.absoluteY);
        if (near && near !== beside.current) Haptic.arrive();
        beside.current = near;
        return;
      }
      if (!id) return;
      stage.spinBy(id, (e.translationX - lastX.current) * 0.0125);
      lastX.current = e.translationX;
    },
    // Canceled is the system taking the finger away, like Android's back from the
    // edge. Nobody let go, so nothing is given and nobody is walked to.
    onDeactivate: (e: PanGestureActiveEvent & { canceled: boolean }) => {
      if (held.current) {
        held.current = false;
        stage.drop();
        if (e.canceled) return;
        if (beside.current) return onCarry?.(beside.current);
        // Set down short of everyone. Only a flick sideways still means the next person.
        if (
          Math.abs(e.velocityX) < 400 ||
          Math.abs(e.translationX) < Math.abs(e.translationY)
        )
          return;
      }
      if (id) {
        const now = stage.release(id, e.canceled ? 0 : e.velocityX * 0.0125);
        if (now !== side.current) {
          side.current = now;
          Haptic.turn();
          onSide?.(now);
        }
      } else if (
        !e.canceled &&
        (Math.abs(e.translationX) > 36 || Math.abs(e.velocityX) > 400)
      )
        onSwipe?.(e.translationX < 0 ? -1 : 1);
    },
  };
  const pan = usePanGesture({
    runOnJS: true,
    onActivate: drag.onActivate,
    onUpdate: drag.onUpdate,
    onDeactivate: drag.onDeactivate,
    testID: "body-drag",
    activeOffsetX: [-10, 10],
    failOffsetY: [-22, 22],
  });
  // Friends stand behind you too, so from your own body any direction picks you up.
  const lift = usePanGesture({
    runOnJS: true,
    onActivate: drag.onActivate,
    onUpdate: drag.onUpdate,
    onDeactivate: drag.onDeactivate,
    testID: "body-lift",
    minDistance: 8,
    enabled: !!carry,
  });
  const tap = useTapGesture({
    testID: "body-tap",
    runOnJS: true,
    maxDuration: 400,
    // A quick flick is a turn or a swipe, never a tap on whatever it started on.
    maxDistance: 12,
    onDeactivate: (e) => {
      const hit = stage.pick(
        e.absoluteX,
        e.absoluteY,
        id && !onPerson ? id : undefined,
      );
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
        {carry && (
          <GestureDetector gesture={lift} touchAction="none">
            <Over id={carry} />
          </GestureDetector>
        )}
      </View>
    </GestureDetector>
  );
}

/** An empty view that covers a standing figure, for a gesture to start on. */
function Over({ id }: { id: string }) {
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  useEffect(() => {
    const look = () => {
      const head = stage.where(id, "head");
      const feet = stage.where(id, "feet");
      if (!head || !feet || stage.walking(id)) return;
      const height = Math.round(feet.y - head.y) + 24;
      const width = Math.round(Math.max(64, height * 0.42));
      const left = Math.round(head.x - width / 2);
      const top = Math.round(head.y) - 12;
      setBox((b) =>
        Math.abs(b.left - left) +
          Math.abs(b.top - top) +
          Math.abs(b.height - height) <
        8
          ? b
          : { left, top, width, height },
      );
    };
    look();
    return stage.onFrame(look);
  }, [id]);
  return <View collapsable={false} style={[styles.over, box]} />;
}

const styles = StyleSheet.create({
  over: { position: "absolute" },
  follow: { position: "absolute", left: 0, top: 0, alignItems: "center" },
});
