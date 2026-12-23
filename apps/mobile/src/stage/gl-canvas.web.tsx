import { useEffect, useRef } from "react";
import type { Director } from "./director";
import { glFailed } from "./gl-support";

/** The GL surface in the web preview: the same layers on a canvas. */
export function GlCanvas({ director }: { director: Director }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl2", {
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    if (!canvas) return;
    if (!gl) return glFailed("no WebGL 2");
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      const k = Math.min(3, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      director.resize(w, h);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(canvas);
    const detach = director.attach(gl);
    const lost = () => glFailed("the browser dropped WebGL");
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      watch.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      detach();
    };
  }, [director]);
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
