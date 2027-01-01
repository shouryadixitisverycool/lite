// A small GL context off screen, for pictures that stay. `studio.web.ts` is the
// web's.
import { type ExpoWebGLRenderingContext, GLView } from "expo-gl";
import { AppState } from "react-native";
import { whenDrawn } from "./gl-canvas";

export interface Studio {
  gl: WebGL2RenderingContext;
  /** When the GPU has done everything asked of it so far, and the app is in front. */
  ready(): Promise<unknown>;
  /** What's drawn next goes in the picture. */
  begin(): void;
  /** The picture's address. */
  develop(): Promise<string | null>;
  /** Its memory is back once this is done. */
  close(): Promise<unknown>;
}

/** iOS ends an app that draws in the background. */
const inFront = () =>
  new Promise<void>((resolve) => {
    if (AppState.currentState === "active") return resolve();
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return;
      sub.remove();
      resolve();
    });
  });

/** Pictures of `px` pixels a side. */
export async function openStudio(px: number): Promise<Studio | null> {
  await inFront();
  const gl: ExpoWebGLRenderingContext = await GLView.createContextAsync();
  // Drawn at twice the size and halved, since expo-gl has no smooth edges off screen.
  const large = target(gl, px * 2, true);
  const small = target(gl, px, false);
  return {
    gl,
    ready: async () => {
      gl.endFrameEXP();
      await whenDrawn?.(gl.contextId);
      await inFront();
    },
    begin: () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, large);
      gl.viewport(0, 0, px * 2, px * 2);
    },
    develop: async () => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, large);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, small);
      gl.blitFramebuffer(
        ...[0, 0, px * 2, px * 2],
        ...[0, 0, px, px],
        gl.COLOR_BUFFER_BIT,
        gl.LINEAR,
      );
      gl.endFrameEXP();
      const { localUri } = await GLView.takeSnapshotAsync(gl, {
        framebuffer: small,
        rect: { x: 0, y: 0, width: px, height: px },
        format: "png",
      });
      return localUri || null;
    },
    close: () => GLView.destroyContextAsync(gl),
  };
}

function target(gl: WebGL2RenderingContext, px: number, depth: boolean) {
  const frame = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  const attach = (format: number, to: number) => {
    const buffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, format, px, px);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, to, gl.RENDERBUFFER, buffer);
  };
  attach(gl.RGBA8, gl.COLOR_ATTACHMENT0);
  if (depth) attach(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
  return frame;
}
