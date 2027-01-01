// Still pictures of someone doing a lift. Each is drawn once, off screen, and kept
// until the app closes. So a list of them costs nothing while you scroll.
import { type ExerciseItem, MUSCLES, type WeightUnit } from "@lite/core";
import { useEffect, useState } from "react";
import { loadIron } from "../iron/pack";
import { loadBodyBinary } from "./body";
import { type Scene, StageEngine } from "./engine";
import { useGlWorks } from "./gl-support";
import { moveOf } from "./moves";
import { me, type Room } from "./people";
import { figureSpec, showing, standing } from "./person-figure";
import { openStudio, type Studio } from "./studio";
import { useRoom } from "./use-room";

/** Pixels a side. Three for each point of a 64 point picture. */
const SMALL = 192;
/** The stage never frames less than 80 points, so it thinks it's bigger. */
const STAGE = 160;

const drawn = new Map<string, string>();
const asked = new Map<string, Promise<string | null>>();

let open: { studio: Studio; engine: StageEngine; px: number } | null = null;
/** Two at once would be a lot of memory, so the next opens when this is done. */
let closed: Promise<unknown> = Promise.resolve();
let waiting = 0;
/** How many on screen show each picture. */
const wanted = new Map<string, number>();
const want = (key: string, by: 1 | -1) => {
  const now = (wanted.get(key) ?? 0) + by;
  if (now > 0) wanted.set(key, now);
  else wanted.delete(key);
};

async function getStage(scene: Scene, px: number) {
  if (open?.px === px) return open;
  close();
  await closed;
  const studio = await openStudio(px);
  if (!studio) return null;
  const engine = new StageEngine();
  // No motion, so one step puts everyone where they belong.
  engine.calm = true;
  engine.attach(studio.gl);
  engine.resize(STAGE, STAGE);
  open = { studio, engine, px };
  // On a phone the GPU's own thread makes the shaders meanwhile.
  for (const { person } of scene.figures) engine.warm(person);
  return open;
}

/** The last picture is made, so its memory goes back. */
function close() {
  if (!open) return;
  open.engine.detach();
  closed = open.studio.close().catch(() => {});
  open = null;
}

async function draw(
  scene: Scene,
  px: number,
  dropped: () => boolean,
): Promise<string | null> {
  // A bar that loads later would be too late for a picture. Without it there are simpler weights.
  await Promise.all([loadBodyBinary(), loadIron().catch(() => {})]);
  const stage = await getStage(scene, px);
  if (!stage) return null;
  const { studio, engine } = stage;
  // The first takes a while to get ready, and you can start to scroll meanwhile.
  do {
    await rest();
    await studio.ready();
  } while (resting() > 0);
  if (dropped()) return null;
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let scrolledAt = -1000;
/** Call it as a list of them scrolls. A picture takes long enough to draw to make the scroll skip. */
export const holdStills = () => {
  scrolledAt = performance.now();
};
/** How long after the last scroll event the next is drawn. */
const REST = 200;

const resting = () => scrolledAt + REST - performance.now();
async function rest() {
  for (let left = resting(); left > 0; left = resting()) await wait(left);
}

/** The first waits until the screen shows and answers to touch, and the rest leave room between them. */
async function breathe() {
  await wait(open ? 30 : 400);
  await rest();
}

let last: Promise<unknown> = Promise.resolve();
function still(key: string, scene: Scene, px: number): Promise<string | null> {
  const before = asked.get(key);
  if (before) return before;
  waiting++;
  /** Whoever wanted it has scrolled or gone away. */
  const dropped = () => {
    if (wanted.has(key)) return false;
    asked.delete(key);
    return true;
  };
  const mine: Promise<string | null> = last
    .then(async () => {
      if (dropped()) return null;
      await breathe();
      return dropped() ? null : draw(scene, px, dropped);
    })
    .catch((error) => {
      // The big 3D may still work, so this doesn't turn it off.
      console.warn("[stage] no picture:", error);
      return null;
    })
    .then((uri) => {
      if (uri) drawn.set(key, uri);
      else if (asked.get(key) === mine) asked.delete(key);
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
  wanted.clear();
  close();
  waiting = 0;
  scrolledAt = -1000;
  last = Promise.resolve();
}

/**
 * A picture's address, or null until it's drawn. `failed` says it never will
 * be. The key stands for the scene, which is only made when it's needed. The
 * colours it's drawn in come from `room`. Null draws nothing.
 */
export function usePicture(
  subject: string | null,
  room: Room,
  scene: () => Omit<Scene, "room">,
  px = SMALL,
): { uri: string | null; failed: boolean } {
  const works = useGlWorks();
  const key = [subject, px, Object.values(room)].join("|");
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for all of them
  useEffect(() => {
    if (subject === null || !works || drawn.has(key)) return;
    let current = true;
    want(key, 1);
    void still(key, { room, ...scene() }, px).then((uri) => {
      if (!current) return;
      if (uri) redraw((n) => n + 1);
      else setFailed(key);
    });
    return () => {
      current = false;
      want(key, -1);
    };
  }, [key, works]);
  const uri = drawn.get(key) ?? null;
  return { uri, failed: !uri && (failed === key || !works || !subject) };
}

/** You, showing an exercise. */
export function useStill(
  item: ExerciseItem | null,
  /** The muscles to light up. */
  muscles: readonly string[],
  unit: WeightUnit,
): { uri: string | null; failed: boolean } {
  return usePicture(
    item && [item.id, muscles, unit].join("|"),
    useRoom(),
    () => {
      const person = me();
      const figure = {
        ...(item ? showing(item, unit) : standing([])),
        heat: MUSCLES.map((m) => (muscles.includes(m) ? 0.85 : 0)),
      };
      const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
      return {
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
      };
    },
  );
}
