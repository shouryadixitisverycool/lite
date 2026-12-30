// Small pictures of you doing a lift. A second stage draws each one once, off
// screen, and keeps the picture. So a list of them costs nothing while you scroll.
import { type ExerciseItem, MUSCLES, type WeightUnit } from "@lite/core";
import { useEffect, useState } from "react";
import { loadBodyBinary } from "@/stage/body";
import { type Scene, StageEngine } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { moveOf } from "@/stage/moves";
import { me } from "@/stage/people";
import { figureSpec, showing } from "@/stage/person-figure";
import { useRoom } from "@/stage/use-room";

/** Pixels a side. Three for each point of a 64 point picture. */
const PX = 192;
/** The stage never frames less than 80 points, so it thinks it's bigger. */
const STAGE = 160;

const done = new Map<string, string>();
const asked = new Map<string, Promise<string | null>>();

/** What the last batch cost, for `window.stills` in the lab. */
export const cost = { setupMs: 0, eachMs: [] as number[], bytes: 0 };

interface Studio {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  engine: StageEngine;
}
let studio: Studio | null = null;
let left = 0;

function open(): Studio | null {
  if (studio) return studio;
  const canvas = document.createElement("canvas");
  canvas.width = PX;
  canvas.height = PX;
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const engine = new StageEngine();
  // No motion, so one step puts everyone where they belong.
  engine.calm = true;
  engine.attach(gl);
  engine.resize(STAGE, STAGE);
  studio = { canvas, gl, engine };
  return studio;
}

/** The last picture is made, so its memory goes back. */
function close() {
  studio?.engine.detach();
  studio?.gl.getExtension("WEBGL_lose_context")?.loseContext();
  studio = null;
}

/** The first waits until Home is on screen and answers to touch. */
const breathe = () =>
  new Promise((r) => setTimeout(r, studio === null ? 400 : 30));

async function draw(scene: Scene): Promise<string | null> {
  await loadBodyBinary();
  const from = performance.now();
  const fresh = studio === null;
  const s = open();
  if (!s) return null;
  const { gl, engine, canvas } = s;
  engine.reset();
  engine.setScene(scene);
  engine.step(from);
  gl.viewport(0, 0, PX, PX);
  const n = Number.parseInt(scene.room.wall.slice(1), 16);
  gl.clearColor((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
  gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  engine.paint();
  gl.finish();
  const spent = performance.now() - from;
  if (fresh) cost.setupMs = spent;
  else cost.eachMs.push(spent);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r));
  if (!blob) return null;
  cost.bytes += blob.size;
  return URL.createObjectURL(blob);
}

/** One at a time, with room between them for the rest of the app. */
let last: Promise<unknown> = Promise.resolve();
function still(key: string, scene: Scene): Promise<string | null> {
  const before = asked.get(key);
  if (before) return before;
  left++;
  const mine = last.then(breathe).then(() => draw(scene));
  const out = mine
    .catch(() => null)
    .then((uri) => {
      if (uri) done.set(key, uri);
      else asked.delete(key);
      if (--left === 0) close();
      return uri;
    });
  asked.set(key, out);
  last = out;
  return out;
}

/** A picture's address, or null until it's drawn. `failed` says it never will be. */
export function useStill(
  item: ExerciseItem | null,
  muscles: readonly string[],
  unit: WeightUnit,
): { uri: string | null; failed: boolean } {
  const works = useGlWorks();
  const room = useRoom();
  const key = [item?.id, muscles, unit, Object.values(room)].join("|");
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for all of them
  useEffect(() => {
    if (!item || !works || done.has(key)) return;
    let current = true;
    const person = me();
    const shown = showing(item, unit);
    const figure = {
      ...shown,
      // Everything the day works, and not only its first lift.
      heat: MUSCLES.map((m) => (muscles.includes(m) ? 0.85 : 0)),
    };
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    void still(key, {
      room,
      figures: [
        { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
      ],
      camera: {
        at: [0, tall / 2 - 0.04, 0],
        height: tall + 0.12,
        // Hands and feet come closer than the middle, so they need more room.
        width: wide + 0.45,
      },
      floor: { radius: 0.6 },
    }).then((uri) => {
      if (!current) return;
      if (uri) redraw((n) => n + 1);
      else setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [key, works]);
  return {
    uri: done.get(key) ?? null,
    failed: failed || !works || !item,
  };
}

if (typeof window !== "undefined") Object.assign(window, { stills: cost });
