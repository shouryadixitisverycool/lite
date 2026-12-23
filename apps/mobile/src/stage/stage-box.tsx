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
import { GlCanvas } from "./gl-canvas";
import { glFailed, useGlWorks } from "./gl-support";

const director = new Director([iron], glFailed);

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
  ground,
  style,
  testID,
  children,
}: {
  /** The equipment, in this box's own pixels. Memoize it. */
  nodes: readonly NodeSpec[];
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
  // Every screen starts with an empty floor.
  useEffect(() => {
    if (!focused) return;
    const me = {};
    owner = me;
    iron.reset();
    enter.current = !entered.current;
    return () => {
      if (owner !== me) return;
      owner = null;
      iron.reset();
    };
  }, [focused]);
  useEffect(() => {
    if (!focused) return;
    iron.reduced = reduced;
    iron.theme(dark, color);
    director.background(color);
  }, [focused, reduced, dark, color]);
  useEffect(() => {
    if (focused) director.resize(size.width, size.height);
  }, [focused, size]);
  useEffect(() => {
    if (!focused) return;
    iron.set(nodes, enter.current);
    entered.current = true;
    enter.current = true;
  }, [focused, nodes]);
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
