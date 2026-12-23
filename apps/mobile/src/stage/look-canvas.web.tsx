import { useEffect, useRef } from "react";
import { stage } from "./engine";

/** Mock only: the stage on a plain canvas, since GLView's is the wrong size on the web. */
export function LookCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl2", {
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    if (!canvas || !gl) return;
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      const k = Math.min(3, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      stage.resize(w, h);
      stage.wake();
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(canvas);
    stage.attach(gl);
    return () => {
      watch.disconnect();
      stage.detach();
    };
  }, []);
  return (
    <canvas
      ref={ref}
      aria-hidden
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
      }}
    />
  );
}
