// Everything 3D on a screen goes in one StageBox. Only the screen in front has
// a GL view, so there is never more than one.
import { useIsFocused } from "expo-router";
import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { stage as iron, type NodeSpec } from "@/iron/stage";
import { useColorScheme } from "@/ui/color-scheme";
import { useReduceMotion } from "@/ui/reduce-motion";
import { useColors } from "@/ui/theme";
import { Director } from "./director";
import { people, type Scene } from "./engine";
import { GlCanvas } from "./gl-canvas";
import { glFailed, useGlWorks } from "./gl-support";

const director = new Director([iron, people], glFailed);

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
  // Every screen starts with an empty floor.
  useEffect(() => {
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
  useEffect(() => {
    if (!focused) return;
    iron.reduced = reduced;
    people.calm = reduced;
    iron.theme(dark, color);
    director.background(color);
  }, [focused, reduced, dark, color]);
  useEffect(() => {
    if (focused) director.resize(size.width, size.height);
  }, [focused, size]);
  useEffect(() => {
    if (!focused) return;
    // Nothing flies off behind a person who takes its place.
    if (person && nodes.length === 0) iron.reset();
    else iron.set(nodes, enter.current);
    entered.current = true;
    enter.current = true;
  }, [focused, nodes, person]);
  useEffect(() => {
    if (!focused) return;
    if (scene) people.setScene(scene);
    else people.reset();
  }, [focused, scene]);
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
          </View>
        </Guard>
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ box: { overflow: "hidden" } });
