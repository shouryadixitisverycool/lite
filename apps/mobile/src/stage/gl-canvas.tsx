import { type ExpoWebGLRenderingContext, GLView } from "expo-gl";
import { useEffect, useRef } from "react";
import { AppState, StyleSheet } from "react-native";
import type { Director } from "./director";

/** The GL surface on a phone. */
export function GlCanvas({ director }: { director: Director }) {
  const detach = useRef<(() => void) | null>(null);
  useEffect(() => {
    // Android can drop the surface's picture in the background.
    director.pause(AppState.currentState === "background");
    const sub = AppState.addEventListener("change", (s) =>
      director.pause(s !== "active"),
    );
    return () => {
      sub.remove();
      detach.current?.();
    };
  }, [director]);
  return (
    <GLView
      style={StyleSheet.absoluteFill}
      msaaSamples={4}
      onContextCreate={(gl: ExpoWebGLRenderingContext) => {
        try {
          detach.current?.();
          detach.current = director.attach(gl);
        } catch (e) {
          // A GPU without what the shaders need: no 3D, every control still works.
          if (__DEV__) console.warn("stage", e);
        }
      }}
    />
  );
}
