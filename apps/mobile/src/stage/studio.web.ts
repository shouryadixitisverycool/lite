import type { Studio } from "./studio";

export async function openStudio(px: number): Promise<Studio | null> {
  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  return {
    gl,
    ready: async () => {},
    begin: () => gl.viewport(0, 0, px, px),
    develop: async () => {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r));
      return blob && URL.createObjectURL(blob);
    },
    close: async () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}
