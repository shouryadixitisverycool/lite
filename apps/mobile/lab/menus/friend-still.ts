// A still picture of a friend doing their lift. The app's own `useStill` only
// draws you, so this is a small copy of it that takes the person. The app
// version gives `useStill` a person and drops this.
import { useEffect, useState } from "react";
import { loadIron } from "@/iron/pack";
import { loadBodyBinary } from "@/stage/body";
import { type Scene, StageEngine } from "@/stage/engine";
import { moveOf } from "@/stage/moves";
import type { Person } from "@/stage/people";
import { figureSpec, type PersonFigure } from "@/stage/person-figure";
import { openStudio, type Studio } from "@/stage/studio";
import { useRoom } from "@/stage/use-room";

const PX = 384;
/** The stage never frames less than 80 points, so it thinks it's bigger. */
const STAGE = 160;

const asked = new Map<string, Promise<string | null>>();
let last: Promise<unknown> = Promise.resolve();
/** One 3D view draws all that wait, then closes. */
let open: { studio: Studio; engine: StageEngine } | null = null;
let waiting = 0;

async function getStage() {
  if (open) return open;
  const studio = await openStudio(PX);
  if (!studio) return null;
  const engine = new StageEngine();
  engine.calm = true;
  engine.attach(studio.gl);
  engine.resize(STAGE, STAGE);
  open = { studio, engine };
  return open;
}

function close() {
  open?.engine.detach();
  open?.studio.close();
  open = null;
}

function still(key: string, scene: Scene): Promise<string | null> {
  const before = asked.get(key);
  if (before) return before;
  waiting++;
  const mine = last
    .then(() => draw(scene))
    .catch(() => null)
    .then((uri) => {
      if (--waiting === 0) close();
      return uri;
    });
  asked.set(key, mine);
  last = mine;
  return mine;
}

async function draw(scene: Scene): Promise<string | null> {
  await Promise.all([loadBodyBinary(), loadIron().catch(() => {})]);
  const stage = await getStage();
  if (!stage) return null;
  const { studio, engine } = stage;
  await studio.ready();
  engine.reset();
  engine.setScene(scene);
  engine.step(performance.now());
  studio.begin();
  const { gl } = studio;
  const n = Number.parseInt(scene.room.wall.slice(1), 16);
  gl.clearColor((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
  gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  engine.paint();
  return studio.develop();
}

/** Undefined while it draws, and null if it can't. */
export function useFriendStill(
  person: Person,
  figure: PersonFigure,
  ground: string,
): string | null | undefined {
  const room = useRoom(ground);
  const key = [person.id, figure.about, Object.values(room)].join("|");
  const [made, setMade] = useState<{ key: string; uri: string | null }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for all of them.
  useEffect(() => {
    let current = true;
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    const scene: Scene = {
      room,
      figures: [
        { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
      ],
      camera: {
        at: [0, tall / 2 - 0.04, 0],
        height: tall + 0.12,
        width: wide + 0.45,
      },
      floor: { radius: 0.6 },
    };
    void still(key, scene).then((uri) => current && setMade({ key, uri }));
    return () => {
      current = false;
    };
  }, [key]);
  return made?.key === key ? made.uri : undefined;
}
