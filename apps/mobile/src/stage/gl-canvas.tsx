import { requireOptionalNativeModule } from "expo";
import { type ExpoWebGLRenderingContext, GLView } from "expo-gl";
import { useEffect, useRef } from "react";
import { AppState, StyleSheet } from "react-native";
import type { Director } from "./director";

/** From our patch to expo-gl, for Android. */
export const whenDrawn = requireOptionalNativeModule<{
  whenDrawnAsync?: (contextId: number) => Promise<number>;
}>("ExpoGL")?.whenDrawnAsync;

/** The GL surface on a phone. */
export function GlCanvas({ director }: { director: Director }) {
  const detach = useRef<(() => void) | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    // Android can drop the surface's picture in the background.
    director.pause(AppState.currentState === "background");
    const sub = AppState.addEventListener("change", (s) =>
      director.pause(s !== "active"),
    );
    return () => {
      sub.remove();
      gone.current = true;
      detach.current?.();
    };
  }, [director]);
  return (
    <GLView
      style={StyleSheet.absoluteFill}
      msaaSamples={4}
      onContextCreate={(gl: ExpoWebGLRenderingContext) => {
        // Too late: this view is gone, and the next one may already be drawing.
        if (gone.current) return;
        detach.current?.();
        const { contextId } = gl;
        detach.current = director.attach(
          gl,
          whenDrawn && (() => whenDrawn(contextId)),
        );
      }}
    />
  );
}
