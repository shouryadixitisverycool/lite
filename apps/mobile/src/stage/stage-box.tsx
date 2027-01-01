// Everything 3D on a screen goes in one StageBox. Only the screen in front has
// a GL view, so there is never more than one.
import { useIsFocused } from "expo-router";
import {
  Component,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { stage as iron, type NodeSpec } from "@/iron/stage";
import { useColorScheme } from "@/ui/color-scheme";
import { useReduceMotion } from "@/ui/reduce-motion";
import { useColors } from "@/ui/theme";
import { isBodyBinaryLoaded } from "./body";
import { Director } from "./director";
import { people, type Scene } from "./engine";
import { GlCanvas } from "./gl-canvas";
import { glFailed, useGlWorks } from "./gl-support";
import type { Person } from "./people";

const director = new Director([iron, people], glFailed);

/** Runs once the latest frame sent to the stage is in its view (immediately on web/tests/idle). */
export const whenStageReady = (then: () => void): (() => void) =>
  director.whenReady(then);

/**
 * Gets the 3D ready for its first person, so they show at once when they come.
 * What's on stage now goes first, also when the GL view isn't there yet, and
 * so do fingers: `wait` says how many ms to hold off.
 */
export function warmUp(person: Person, wait = () => 0): () => void {
  let stop = () => {};
  const next = (work: () => void) => {
    const left = wait();
    if (left > 0) {
      const t = setTimeout(() => next(work), left);
      stop = () => clearTimeout(t);
    } else {
      // The picture can take a while, and a finger can come down meanwhile.
      stop = director.whenShown(() => (wait() > 0 ? next(work) : work()));
    }
  };
  next(() => {
    if (people.warm(person)) next(() => people.rehearse(person));
  });
  return () => stop();
}

/** The box whose things are on stage. The next screen can take over before the last one lets go. */
let owner: object | null = null;

/** A GL view that can't even mount counts as no 3D. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    glFailed(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Where the 3D goes, with labels and controls as children on top of it. */
export function StageBox({
  nodes,
  scene = null,
  ground,
  style,
  testID,
  children,
}: {
  /** The equipment, in this box's own pixels. Memoize it. */
  nodes: readonly NodeSpec[];
  /** The people, drawn over the equipment. Memoize it. */
  scene?: Scene | null;
  /** The colour behind it, the page's unless it sits on something else. */
  ground?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children?: ReactNode;
}) {
  const c = useColors();
  const dark = useColorScheme() === "dark";
  const focused = useIsFocused();
  // Unknown counts as reduced, so nothing moves before the system has answered.
  const reduced = useReduceMotion() !== false;
  const works = useGlWorks();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const color = ground ?? c.background;
  // Everything comes in once. Back from another screen, it's where you left it.
  const entered = useRef(false);
  const enter = useRef(true);
  const person = !!scene;
  // The 3D gets to the screen later than the labels do. When you and the weight
  // take each other's place, or on the first visit before body.bin finishes
  // loading, a cover hides the canvas until the new frame is on screen.
  const [last, setLast] = useState(person);
  const [covered, setCovered] = useState(() => person && !isBodyBinaryLoaded());
  if (last !== person) {
    setLast(person);
    setCovered(true);
  }
  // Every screen starts with an empty floor.
  useLayoutEffect(() => {
    if (!focused) return;
    const me = {};
    owner = me;
    iron.reset();
    people.reset();
    enter.current = !entered.current;
    return () => {
      if (owner !== me) return;
      owner = null;
      iron.reset();
      people.reset();
    };
  }, [focused]);
  useLayoutEffect(() => {
    if (!focused) return;
    iron.reduced = reduced;
    people.calm = reduced;
    iron.theme(dark, color);
    director.background(color);
  }, [focused, reduced, dark, color]);
  useLayoutEffect(() => {
    if (focused) director.resize(size.width, size.height);
  }, [focused, size]);
  useLayoutEffect(() => {
    if (!focused) return;
    // Nothing flies off behind a person who takes its place.
    if (person && nodes.length === 0) iron.reset();
    else iron.set(nodes, enter.current);
    entered.current = true;
    enter.current = true;
  }, [focused, nodes, person]);
  useLayoutEffect(() => {
    if (!focused) return;
    if (scene) people.setScene(scene);
    else people.reset();
  }, [focused, scene]);
  // After the ones above, so the frame it waits for has the new things in it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a second swap waits for its own frame
  useEffect(() => {
    if (focused && covered) return director.whenShown(() => setCovered(false));
  }, [focused, covered, person]);
  return (
    <View
      testID={testID}
      style={[styles.box, { backgroundColor: color }, style]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setSize({ width, height });
      }}
    >
      {focused && works && size.width > 0 && size.height > 0 && (
        // Android keeps the first size of a GL view, so a new size is a new view.
        <Guard key={`${size.width}x${size.height}`}>
          <View
            style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <GlCanvas director={director} />
            {covered && (
              <View
                testID="stage-cover"
                style={[StyleSheet.absoluteFill, { backgroundColor: color }]}
              />
            )}
          </View>
        </Guard>
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ box: { overflow: "hidden" } });
