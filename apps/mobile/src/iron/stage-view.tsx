import { GLView } from "expo-gl";
import { useEffect, useRef } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { Renderer } from "./renderer";
import { stage } from "./stage";

/** The stage on a phone: one GL surface under every screen. */
export function StageView() {
  const detach = useRef<(() => void) | null>(null);
  useEffect(() => {
    // Android can drop the surface's picture in the background.
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") stage.wake();
    });
    return () => {
      sub.remove();
      detach.current?.();
    };
  }, []);
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        stage.resize(width, height);
      }}
    >
      <GLView
        style={StyleSheet.absoluteFill}
        msaaSamples={4}
        onContextCreate={(gl) => {
          detach.current?.();
          detach.current = stage.attach(new Renderer(gl), () =>
            gl.endFrameEXP(),
          );
        }}
      />
    </View>
  );
}
