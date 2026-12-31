// Small pictures of you doing a lift. Each is drawn once, off screen, and kept
// until the app closes. So a list of them costs nothing while you scroll.
import { type ExerciseItem, MUSCLES, type WeightUnit } from "@lite/core";
import { useEffect, useState } from "react";
import { loadIron } from "../iron/pack";
import { loadBodyBinary } from "./body";
import { type Scene, StageEngine } from "./engine";
import { useGlWorks } from "./gl-support";
import { moveOf } from "./moves";
import { me } from "./people";
import { figureSpec, showing } from "./person-figure";
import { openStudio, type Studio } from "./studio";
import { useRoom } from "./use-room";

/** Pixels a side. Three for each point of a 64 point picture. */
const PX = 192;
/** The stage never frames less than 80 points, so it thinks it's bigger. */
const STAGE = 160;

const drawn = new Map<string, string>();
const asked = new Map<string, Promise<string | null>>();

let open: { studio: Studio; engine: StageEngine } | null = null;
let waiting = 0;

async function getStage(scene: Scene) {
  if (open) return open;
  const studio = await openStudio(PX);
  if (!studio) return null;
  const engine = new StageEngine();
  // No motion, so one step puts everyone where they belong.
  engine.calm = true;
  engine.attach(studio.gl);
  engine.resize(STAGE, STAGE);
  open = { studio, engine };
  // On a phone the GPU's own thread makes the shaders meanwhile.
  for (const { person } of scene.figures) engine.warm(person);
  return open;
}

/** The last picture is made, so its memory goes back. */
function close() {
  open?.engine.detach();
  open?.studio.close();
  open = null;
}

async function draw(scene: Scene): Promise<string | null> {
  // A bar that loads later would be too late for a picture. Without it there are simpler weights.
  await Promise.all([loadBodyBinary(), loadIron().catch(() => {})]);
  const stage = await getStage(scene);
  if (!stage) return null;
  const { studio, engine } = stage;
  await studio.ready();
  const { gl } = studio;
  engine.reset();
  engine.setScene(scene);
  engine.step(performance.now());
  studio.begin();
  const n = Number.parseInt(scene.room.wall.slice(1), 16);
  gl.clearColor((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
  gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  engine.paint();
  return studio.develop();
}

/** The first waits until the screen shows and answers to touch, and the rest leave room between them. */
const breathe = () => new Promise((r) => setTimeout(r, open ? 30 : 400));

let last: Promise<unknown> = Promise.resolve();
function still(key: string, scene: Scene): Promise<string | null> {
  const before = asked.get(key);
  if (before) return before;
  waiting++;
  const mine = last
    .then(breathe)
    .then(() => draw(scene))
    .catch((error) => {
      // The big 3D may still work, so this doesn't turn it off.
      console.warn("[stage] no picture:", error);
      return null;
    })
    .then((uri) => {
      if (uri) drawn.set(key, uri);
      else asked.delete(key);
      if (--waiting === 0) close();
      return uri;
    });
  asked.set(key, mine);
  last = mine;
  return mine;
}

/** For tests. A picture a test left waiting would hold up the next test's. */
export function forgetStills() {
  drawn.clear();
  asked.clear();
  close();
  waiting = 0;
  last = Promise.resolve();
}

/** The picture's address, or null until it's drawn. `failed` says it never will be. */
export function useStill(
  item: ExerciseItem | null,
  /** The muscles to light up. */
  muscles: readonly string[],
  unit: WeightUnit,
): { uri: string | null; failed: boolean } {
  const works = useGlWorks();
  const room = useRoom();
  const key = [item?.id, muscles, unit, Object.values(room)].join("|");
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for all of them
  useEffect(() => {
    if (!item || !works || drawn.has(key)) return;
    let current = true;
    const person = me();
    const figure = {
      ...showing(item, unit),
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
      else setFailed(key);
    });
    return () => {
      current = false;
    };
  }, [key, works]);
  const uri = drawn.get(key) ?? null;
  return { uri, failed: !uri && (failed === key || !works || !item) };
}
