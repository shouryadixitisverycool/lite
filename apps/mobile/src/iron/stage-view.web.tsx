import { useEffect, useRef } from "react";
import { Renderer } from "./renderer";
import { stage } from "./stage";

/** The stage in the web preview: the same renderer on a canvas. */
export function StageView() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) return;
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      const k = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      stage.resize(w, h);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(canvas);
    const detach = stage.attach(new Renderer(gl), () => {});
    if (__DEV__) Object.assign(window, { __stage: stage });
    return () => {
      watch.disconnect();
      detach();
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
