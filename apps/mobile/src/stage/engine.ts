// The one stage every screen shares. A screen says who should be where and
// doing what, and the stage springs from wherever things are now to that, so
// moving between screens is the same bodies walking to new places. Every value
// can be redirected halfway.

import { BLINK, type FaceLook } from "./face";
import { anchorsOf } from "./figure-mesh";
import {
  basis,
  clamp,
  hex,
  identity,
  lerp,
  type Mat4,
  multiply,
  projectPoint,
  type Rgb,
  transform,
  type Vec3,
  v3,
} from "./math";
import { type MoveName, moveOf, type Prop, repCurve } from "./moves";
import { HEAT, HEAT_HIGH, type Person, type Room } from "./people";
import { Renderer } from "./renderer";
import {
  BONE,
  BONES,
  POSE_KEYS,
  POSE_SIZE,
  type Pose,
  type Rig,
  solveRig,
} from "./skeleton";

export const HEAT_SLOTS = 18;
export type Heat = readonly number[];

export interface FigureSpec {
  id: string;
  person: Person;
  /** Metres on the floor: x to the right, z toward the viewer. */
  at: readonly [number, number];
  /** Left out, one figure alone turns the way that suits its move, and more of them face front. */
  yaw?: number | undefined;
  scale?: number | undefined;
  move?: MoveName | undefined;
  /** "reps" keeps lifting, "still" only breathes. Default still. */
  motion?: "still" | "reps" | undefined;
  /** Where in the rep a still figure holds. */
  hold?: number | undefined;
  /** 0..1 per muscle, in MUSCLES order. A second 18 make the right side its own. */
  heat?: Heat | undefined;
  /** Stands on a block this tall. */
  lift?: number | undefined;
  /** An empty spot someone could stand in. */
  ghost?: boolean | undefined;
  /** A ring on the floor around the feet: rest left, or a pulse for training now. */
  ring?: { progress: number; tone: "heat" | "ink"; pulse?: boolean } | null;
  select?: number | undefined;
  /** Draws a faint line round every muscle, to show they can be touched. */
  map?: boolean | undefined;
}

export interface CameraSpec {
  /** The point in the middle of the free part of the screen. */
  at: Vec3;
  /** Metres that must fit in the free part, top to bottom and side to side. */
  height: number;
  width?: number | undefined;
  /** Left out, one figure alone gets the angle that suits its move. */
  pitch?: number | undefined;
  yaw?: number | undefined;
}

export interface Scene {
  figures: readonly FigureSpec[];
  camera: CameraSpec;
  room: Room;
  /** Pixels covered by controls. */
  inset?: {
    top?: number | undefined;
    bottom?: number;
    left?: number | undefined;
    right?: number;
  };
  /** Radius of the round floor, and its middle. */
  floor?: { radius: number; at?: readonly [number, number] };
  /** Dotted ways across the floor, from one person to another. */
  trails?: readonly (readonly [string, string])[] | undefined;
}

const throatOf = ({ head, hatRgb, zones }: Person): Rgb =>
  head === "scarf"
    ? hatRgb
    : [zones[0] as number, zones[1] as number, zones[2] as number];

/** The move of someone who is alone, but for empty places. */
const loneMove = (scene: Scene) => {
  const [only, more] = scene.figures.filter((f) => !f.ghost);
  return only && !more ? moveOf(only.move ?? "idle") : undefined;
};

/** Which way a figure looks, from its own choice or its move's best side. */
const facing = (spec: FigureSpec, scene: Scene): number =>
  spec.yaw ?? (spec.ghost ? 0 : (loneMove(scene)?.yaw ?? 0));

/** What a scene looks like, so one that only got re-read doesn't wake the stage. */
const lookOf = (s: Scene): string =>
  JSON.stringify([
    s.figures.map(({ person, heat, ...f }) => [
      f,
      person.body,
      person.figure,
      person.head,
      person.hair,
      person.hatRgb,
      person.face && [
        Array.from(person.face.paint),
        Array.from(person.face.warp),
        person.face.iris,
        person.face.glasses,
        person.face.hair,
      ],
      Array.from(person.zones),
      Array.from(heat ?? [], (h) => Math.round(h * 50)),
    ]),
    s.camera,
    s.room,
    s.inset,
    s.floor,
    s.trails,
  ]);

interface Actor {
  spec: FigureSpec;
  pose: Float32Array;
  /** 0 right after a change of move, 1 once settled into it. */
  settle: number;
  /** Its hand has met another, so it stops holding one up. */
  met: boolean;
  // Position, turn, scale and lift, each with a velocity.
  x: Spring;
  z: Spring;
  yaw: Spring;
  scale: Spring;
  lift: Spring;
  /** Turn added by the finger. */
  spin: Spring;
  heat: Float32Array;
  pump: Float32Array;
  pumpV: Float32Array;
  clock: number;
  once: { move: MoveName; from: number; seconds: number; count: number } | null;
  leaving: boolean;
  bones: Float32Array;
  /** Heat and pump of both sides, packed for the shader. */
  glow: Float32Array;
  world: Mat4[];
  rig: Rig | null;
  /** The face on its way to the one that was picked. */
  face: FaceLook | null;
}

interface Spring {
  v: number;
  to: number;
  dv: number;
}
const spring = (v: number): Spring => ({ v, to: v, dv: 0 });

/** Semi-implicit spring. `f` is how quick, `z` how bouncy (1 = not at all). */
function step(s: Spring, dt: number, f: number, z: number): boolean {
  const a = (s.to - s.v) * f * f - 2 * z * f * s.dv;
  s.dv += a * dt;
  s.v += s.dv * dt;
  if (Math.abs(s.to - s.v) < 0.0004 && Math.abs(s.dv) < 0.002) {
    s.v = s.to;
    s.dv = 0;
    return false;
  }
  return true;
}

const FOV = (24 * Math.PI) / 180;
/** Breathing stops this long after the last touch or change, to save the battery. */
const QUIET_MS = 10_000;
/** Someone training keeps going longer than that, as long as a phone is likely to be looked at. */
const TRAINING_QUIET_MS = 120_000;

const RGB_HOT = hex(HEAT);
const RGB_HOTTER = hex(HEAT_HIGH);

/** Slot 0..17 is the left side, 18..35 the right, which follows the left unless it has its own. */
const heatAt = (heat: Heat | undefined, slot: number): number =>
  heat?.[slot] ?? heat?.[slot % HEAT_SLOTS] ?? 0;

/** Places a cylinder that starts at `o` and runs along `y`. */
function axesAlong(y: Vec3) {
  const x = v3.norm(v3.cross(y, Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1]));
  const z = v3.cross(x, y);
  return (o: Vec3, radius: number, length: number) =>
    basis(v3.scale(x, radius), v3.scale(y, length), v3.scale(z, radius), o);
}

export type Hit = { id: string; muscle: number | null; distance: number };

export class StageEngine {
  private actors = new Map<string, Actor>();
  private renderer: Renderer | null = null;
  private gl: (WebGL2RenderingContext & { endFrameEXP?: () => void }) | null =
    null;
  private size = { width: 390, height: 844 };
  private frame: number | null = null;
  private last = 0;
  private lastDraw = 0;
  private lively = 0;
  private paused = false;
  private listeners = new Set<() => void>();
  private cam = {
    x: spring(0),
    y: spring(1),
    z: spring(0),
    height: spring(Math.log(3)),
    pitch: spring(0.1),
    yaw: spring(0),
    ox: spring(0),
    oy: spring(0),
    free: spring(1),
  };
  private floor = { r: spring(1.2), x: spring(0), z: spring(0) };
  private colors = {
    wall: [0, 0, 0] as Rgb,
    floor: [0, 0, 0] as Rgb,
    shadow: [0, 0, 0] as Rgb,
    ink: [0, 0, 0] as Rgb,
  };
  private room: Room | null = null;
  private vp: Mat4 = identity();
  private eye: Vec3 = [0, 1, 5];
  private scene: Scene | null = null;
  private look = "";
  /** Which way the camera's right, up and back point. */
  private axes: [Vec3, Vec3, Vec3] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  /** Whoever a finger is moving across the floor, and where they were picked up. */
  private carried: { id: string; dx: number; dz: number } | null = null;
  /** Skips springs and loops. Set from the system's reduced-motion switch. */
  private still = false;

  attach(gl: WebGL2RenderingContext) {
    this.gl = gl as typeof this.gl;
    this.renderer = new Renderer(gl);
    this.wake();
  }
  detach() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.gl = null;
    this.renderer = null;
  }
  resize(width: number, height: number) {
    if (width < 1 || height < 1) return;
    this.size = { width, height };
    if (this.scene) this.aim(this.scene, true);
    this.wake();
  }
  /** Stops drawing while the app is in the background. */
  pause(paused: boolean) {
    this.paused = paused;
    if (!paused) this.wake();
  }

  setScene(scene: Scene) {
    const first = this.scene === null;
    this.scene = scene;
    const seen = new Set<string>();
    for (const spec of scene.figures) {
      seen.add(spec.id);
      let a = this.actors.get(spec.id);
      if (!a) {
        a = this.enter(spec, facing(spec, scene), first);
        this.actors.set(spec.id, a);
      }
      a.leaving = false;
      // A move being played once carries on, with its bench and bar.
      if (
        !a.once &&
        (a.spec.move !== spec.move || a.spec.motion !== spec.motion)
      )
        a.settle = 0;
      if (spec.move !== "offer") a.met = false;
      a.spec = spec;
      if (this.carried?.id !== spec.id) {
        a.x.to = spec.at[0];
        a.z.to = spec.at[1];
      }
      // The short way round.
      const yaw = facing(spec, scene);
      a.yaw.to =
        yaw + Math.round((a.yaw.v - yaw) / (2 * Math.PI)) * 2 * Math.PI;
      a.scale.to = spec.scale ?? 1;
      a.lift.to = spec.lift ?? 0;
    }
    for (const [id, a] of this.actors)
      if (!seen.has(id)) {
        a.leaving = true;
        a.scale.to = 0;
      }
    this.aim(scene, first);
    if (first) this.room = null;
    const look = lookOf(scene);
    if (look === this.look) return;
    this.look = look;
    this.wake();
  }

  /** The colours on screen, for a question that opens over them. */
  get showing(): Room | null {
    return this.scene?.room ?? null;
  }

  private enter(spec: FigureSpec, yaw: number, instantly: boolean): Actor {
    const pose = new Float32Array(POSE_SIZE);
    this.target(spec, 0, null, false, pose);
    const a: Actor = {
      spec,
      pose,
      settle: 1,
      met: false,
      x: spring(spec.at[0]),
      z: spring(spec.at[1]),
      yaw: spring(yaw + (instantly ? 0 : -1.4)),
      scale: spring(instantly ? (spec.scale ?? 1) : 0.02),
      lift: spring(instantly ? (spec.lift ?? 0) : 0),
      spin: spring(0),
      heat: Float32Array.from({ length: HEAT_SLOTS * 2 }, (_, i) =>
        heatAt(spec.heat, i),
      ),
      pump: new Float32Array(HEAT_SLOTS * 2),
      pumpV: new Float32Array(HEAT_SLOTS * 2),
      clock: Math.random() * 3,
      once: null,
      leaving: false,
      bones: new Float32Array(BONES * 12),
      glow: new Float32Array(HEAT_SLOTS * 4),
      world: [],
      rig: null,
      face: null,
    };
    return a;
  }

  private aim(scene: Scene, now: boolean) {
    const { width: W, height: H } = this.size;
    const i = scene.inset ?? {};
    const top = i.top ?? 0;
    const bottom = i.bottom ?? 0;
    const left = i.left ?? 0;
    const right = i.right ?? 0;
    const freeH = Math.max(80, H - top - bottom);
    const freeW = Math.max(80, W - left - right);
    const c = scene.camera;
    const height = Math.max(c.height, ((c.width ?? 0) * freeH) / freeW);
    const { cam, floor } = this;
    cam.x.to = c.at[0];
    cam.y.to = c.at[1];
    cam.z.to = c.at[2];
    cam.height.to = Math.log((height * H) / freeH);
    cam.pitch.to = c.pitch ?? loneMove(scene)?.pitch ?? 0.1;
    cam.yaw.to = c.yaw ?? 0;
    cam.ox.to = ((left + freeW / 2) / W) * 2 - 1;
    cam.oy.to = 1 - ((top + freeH / 2) / H) * 2;
    floor.r.to = scene.floor?.radius ?? 1.15;
    floor.x.to = scene.floor?.at?.[0] ?? c.at[0];
    floor.z.to = scene.floor?.at?.[1] ?? 0;
    if (now)
      for (const s of [...Object.values(cam), ...Object.values(floor)]) {
        s.v = s.to;
        s.dv = 0;
      }
  }

  // --- what screens can do to a body ---------------------------------------

  /** Plays a move once, over whatever the figure was doing: a logged rep, a cheer, a slap. */
  play(id: string, move: MoveName, seconds?: number, count = 1) {
    const a = this.actors.get(id);
    if (!a || this.calm) return;
    a.once = {
      move,
      from: a.clock,
      seconds: seconds ?? moveOf(move).seconds ?? 1.5,
      count,
    };
    a.settle = 0.45;
    this.wake();
  }
  /** A muscle fills and settles: the answer to a logged set or a touch. */
  pump(id: string, muscles: readonly number[], strength = 1) {
    const a = this.actors.get(id);
    if (!a) return;
    if (!this.calm)
      for (const m of muscles)
        for (const i of [m, m + HEAT_SLOTS])
          a.pumpV[i] = (a.pumpV[i] ?? 0) + 11 * strength;
    this.wake();
  }
  /** Turns a figure by hand. */
  spinBy(id: string, radians: number) {
    const a = this.actors.get(id);
    if (!a) return;
    a.spin.v += radians;
    a.spin.to = a.spin.v;
    a.spin.dv = 0;
    this.wake();
  }
  /** Lets go of a turn. It carries on and comes to rest facing front or back. Returns which. */
  release(id: string, velocity: number): "front" | "back" {
    const a = this.actors.get(id);
    if (!a) return "front";
    const base = a.yaw.to;
    const aim = a.spin.v + velocity * 0.22;
    const half = Math.round((base + aim) / Math.PI);
    a.spin.to = half * Math.PI - base;
    // Keep the best angle for a lift when it lands near it, after whole turns too.
    const whole = Math.round(aim / (2 * Math.PI)) * 2 * Math.PI;
    if (Math.abs(aim - whole) < 0.7) a.spin.to = whole;
    a.spin.dv = this.calm ? 0 : velocity;
    this.wake();
    return this.sideOf(id);
  }
  /** One whole turn on the spot, ending where it started. */
  twirl(id: string, direction: -1 | 1) {
    const a = this.actors.get(id);
    if (!a || this.calm) return;
    a.spin.v = a.spin.to - direction * 2 * Math.PI;
    this.wake();
  }
  face(id: string, side: "front" | "back") {
    const a = this.actors.get(id);
    if (!a) return;
    a.spin.to = (side === "back" ? Math.PI : 0) - a.yaw.to;
    this.wake();
  }
  /** Turns someone around. */
  flip(id: string) {
    const a = this.actors.get(id);
    if (a) a.spin.to += Math.PI;
    this.wake();
  }
  /** Drops the hand turn, so a new lift shows from its own angle. */
  unspin(id: string) {
    const a = this.actors.get(id);
    if (a) a.spin.to = 0;
    this.wake();
  }

  /** Everyone goes back to facing the way their scene has them. A turn stays on the screen it was made on. */
  straighten() {
    for (const a of this.actors.values())
      a.spin.to = Math.round(a.spin.to / (2 * Math.PI)) * 2 * Math.PI;
    this.wake();
  }
  /** Which side of someone the camera sees. */
  sideOf(id: string): "front" | "back" {
    const a = this.actors.get(id);
    return a && Math.cos(a.yaw.to + a.spin.to) < 0 ? "back" : "front";
  }

  /** Where a finger points on the plane at waist height. */
  private onPlane(px: number, py: number): [number, number] | null {
    const { width: W, height: H } = this.size;
    const f = 1 / Math.tan(FOV / 2);
    const u = (((px / W) * 2 - 1 - this.cam.ox.v) * (W / H)) / f;
    const v = (1 - (py / H) * 2 - this.cam.oy.v) / f;
    const [x, y, z] = this.axes;
    const way = [0, 1, 2].map(
      (i) => (x[i] as number) * u + (y[i] as number) * v - (z[i] as number),
    ) as Vec3;
    // A finger near the horizon would point a mile away.
    const t = (0.95 - this.eye[1]) / Math.min(-0.12, way[1]);
    return t > 0 ? [this.eye[0] + way[0] * t, this.eye[2] + way[2] * t] : null;
  }
  /** Picks someone up. Then `carry` moves them with the finger, and `drop` lets go. */
  lift(id: string, px: number, py: number): boolean {
    const a = this.actors.get(id);
    const p = this.onPlane(px, py);
    if (!a || !p) return false;
    this.carried = { id, dx: a.x.v - p[0], dz: a.z.v - p[1] };
    this.wake();
    return true;
  }
  /** Moves them along the floor. Returns whoever they are standing next to. */
  carry(px: number, py: number): string | null {
    const c = this.carried;
    const a = c && this.actors.get(c.id);
    const p = this.onPlane(px, py);
    if (!c || !a || !p) return null;
    const { floor } = this;
    const x = p[0] + c.dx - floor.x.to;
    const z = p[1] + c.dz - floor.z.to;
    // They stay on the floor.
    const k = Math.min(1, floor.r.to / (Math.hypot(x, z) || 1));
    a.x.to = floor.x.to + x * k;
    a.z.to = floor.z.to + z * k;
    this.wake();
    let near: string | null = null;
    let best = 0.8;
    for (const [id, o] of this.actors) {
      if (id === c.id || o.leaving) continue;
      const d = Math.hypot(o.x.to - a.x.to, o.z.to - a.z.to);
      if (d < best) {
        best = d;
        near = id;
      }
    }
    return near;
  }
  /** Lets go. They walk back to where the scene has them. */
  drop() {
    const a = this.carried && this.actors.get(this.carried.id);
    this.carried = null;
    if (a) {
      a.x.to = a.spec.at[0];
      a.z.to = a.spec.at[1];
    }
    this.wake();
  }

  // --- reading the stage back ----------------------------------------------

  onFrame(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private toScreen(p: Vec3): { x: number; y: number; w: number } {
    const [x, y, w] = projectPoint(this.vp, p);
    return {
      x: ((x + 1) / 2) * this.size.width,
      y: ((1 - y) / 2) * this.size.height,
      w,
    };
  }
  /** How high a muscle sits on someone, and whether you can see it from here. */
  muscleAt(id: string, muscle: number): { y: number; seen: boolean } | null {
    const a = this.actors.get(id);
    if (!a || a.world.length === 0) return null;
    let y = 0;
    let n = 0;
    let toward = 0;
    for (const [m, bone, ax, ay, az, nx, ny, nz] of anchorsOf(
      a.spec.person.figure,
    )) {
      const mat = a.world[bone];
      if (m !== muscle || !mat) continue;
      const p = transform(mat, [ax, ay, az]);
      const q = transform(mat, [ax + nx, ay + ny, az + nz]);
      y += p[1];
      n++;
      toward +=
        (q[0] - p[0]) * (this.eye[0] - p[0]) +
        (q[2] - p[2]) * (this.eye[2] - p[2]);
    }
    return n === 0 ? null : { y: y / n, seen: toward > 0 };
  }
  /** True while someone is still crossing the floor to their place. */
  walking(id: string): boolean {
    const a = this.actors.get(id);
    return (
      !!a && Math.hypot(a.x.to - a.x.v, a.z.to - a.z.v) > 0.3 && !this.calm
    );
  }
  /** Where a figure's head or feet are on screen, or null if it isn't there. */
  where(id: string, point: "head" | "feet"): { x: number; y: number } | null {
    const a = this.actors.get(id);
    if (!a || a.leaving) return null;
    const at: Vec3 =
      point === "feet"
        ? [a.x.v, a.lift.v, a.z.v]
        : a.world[BONE.head]
          ? transform(a.world[BONE.head] as Mat4, [0, 1.82, 0])
          : [a.x.v, a.lift.v + 1.82, a.z.v];
    return this.toScreen(at);
  }
  /**
   * What is under a finger. The nearest muscle that faces the viewer wins, not
   * the exact triangle, so a small one is as easy to hit as a big one.
   */
  pick(px: number, py: number, only?: string): Hit | null {
    let best: Hit | null = null;
    for (const [id, a] of this.actors) {
      if (a.leaving || (only && id !== only)) continue;
      const head = this.where(id, "head");
      const feet = this.where(id, "feet");
      if (!head || !feet) continue;
      const tall = Math.max(40, Math.abs(feet.y - head.y));
      let near: Hit = { id, muscle: null, distance: Number.POSITIVE_INFINITY };
      for (const [m, bone, x, y, z, nx, ny, nz] of anchorsOf(
        a.spec.person.figure,
      )) {
        const mat = a.world[bone];
        if (!mat) continue;
        const p = transform(mat, [x, y, z]);
        const n = transform(mat, [x + nx, y + ny, z + nz]);
        const facing =
          (n[0] - p[0]) * (this.eye[0] - p[0]) +
          (n[1] - p[1]) * (this.eye[1] - p[1]) +
          (n[2] - p[2]) * (this.eye[2] - p[2]);
        if (facing < 0) continue;
        const s = this.toScreen(p);
        const d = Math.hypot(s.x - px, s.y - py);
        if (d < near.distance) near = { id, muscle: m, distance: d };
      }
      const toBody = Math.max(
        0,
        Math.abs(px - (head.x + feet.x) / 2) - tall * 0.24,
        head.y - 24 - py,
        py - feet.y - 24,
      );
      if (near.distance > Math.max(30, tall * 0.09)) near.muscle = null;
      near.distance = Math.min(
        near.distance,
        toBody > 0 ? toBody + 1000 : tall * 0.24,
      );
      if (near.distance < 1000 + 30 && (!best || near.distance < best.distance))
        best = near;
    }
    return best;
  }

  // --- the loop --------------------------------------------------------------

  /** Something changed or was touched: run the loop, and let ambient motion play a while. */
  get calm() {
    return this.still;
  }

  /** The switch can change on a stage that has gone quiet, so it wakes it. */
  set calm(on: boolean) {
    if (on === this.still) return;
    this.still = on;
    this.wake();
  }

  wake() {
    this.lively = Date.now();
    if (this.frame === null && !this.paused) {
      this.last = 0;
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (now: number) => {
    this.frame = null;
    if (this.paused || !this.scene) return;
    const dt =
      this.last === 0 ? 1 / 60 : clamp((now - this.last) / 1000, 0.001, 0.05);
    this.last = now;
    // Two half steps keep quick springs steady on a slow frame.
    let busy = this.advance(dt / 2);
    busy = this.advance(dt / 2) || busy;
    const all = [...this.actors.values()];
    const live = all.some(
      (a) => a.spec.motion === "reps" || a.spec.ring?.pulse || a.once,
    );
    const ambient =
      !this.calm &&
      Date.now() - this.lively < (live ? TRAINING_QUIET_MS : QUIET_MS) &&
      all.some((a) => !a.spec.ghost);
    // Breathing doesn't need every frame. Without motion there is only this one.
    const every = busy || live || this.calm ? 0 : 30;
    if (busy || now - this.lastDraw >= every) {
      this.lastDraw = now;
      this.draw();
      for (const fn of this.listeners) fn();
    }
    if (busy || ambient) this.frame = requestAnimationFrame(this.tick);
  };

  /** The pose a figure should be in right now. */
  private target(
    spec: FigureSpec,
    clock: number,
    once: Actor["once"],
    met: boolean,
    out: Float32Array,
  ) {
    let name: MoveName = met ? "idle" : (spec.move ?? "idle");
    let t: number;
    if (once) {
      name = once.move;
      const u = (clock - once.from) / once.seconds;
      const move = moveOf(name);
      t = move.cycle
        ? u % 1
        : name === "five"
          ? Math.sin(Math.min(1, u) * Math.PI)
          : repCurve(u * 0.8);
      if (name === "cheer") t = Math.abs(Math.sin(u * Math.PI));
    } else {
      const move = moveOf(name);
      const seconds = move.seconds ?? 2.8;
      if (this.calm) t = spec.hold ?? (spec.motion === "reps" ? 0.5 : 0);
      else if (move.cycle)
        t = spec.motion === "reps" ? (clock / seconds) % 1 : 0.12;
      else if (spec.motion === "reps") t = repCurve(clock / seconds);
      else if (move.seconds)
        t = 0.5 - 0.5 * Math.cos((clock / seconds) * Math.PI * 2);
      else t = (spec.hold ?? 0) + 0.012 * Math.sin(clock * 1.7);
    }
    const p: Pose = moveOf(name).at(t);
    for (let i = 0; i < POSE_SIZE; i++) out[i] = p[POSE_KEYS[i] as keyof Pose];
  }

  /** Dev only: plays some seconds at once, since a headless browser draws a few frames a second. */
  skip(seconds: number) {
    for (let t = 0; t < seconds; t += 1 / 60) this.advance(1 / 60);
    this.draw();
    for (const fn of this.listeners) fn();
  }

  private readonly want = new Float32Array(POSE_SIZE);

  private advance(dt: number): boolean {
    const jump = this.calm;
    let busy = false;
    const go = (s: Spring, f: number, z: number) => {
      if (jump) {
        s.v = s.to;
        s.dv = 0;
      } else if (step(s, dt, f, z)) busy = true;
    };
    for (const s of Object.values(this.cam)) go(s, 7.5, 0.95);
    for (const s of Object.values(this.floor)) go(s, 7, 0.85);
    const room = this.scene?.room;
    if (room) {
      const k = this.room === null || jump ? 1 : 1 - Math.exp(-dt * 7);
      this.room = room;
      for (const [key, value] of [
        ["wall", room.wall],
        ["floor", room.floor],
        ["shadow", room.shadow],
        ["ink", room.ink],
      ] as const) {
        const to = hex(value);
        const c = this.colors[key];
        for (let i = 0; i < 3; i++) {
          const d = (to[i] as number) - (c[i] as number);
          c[i] = (c[i] as number) + d * k;
          if (Math.abs(d) > 0.004) busy = true;
        }
      }
    }
    for (const [id, a] of this.actors) {
      a.clock += dt;
      const held = this.carried?.id === id;
      go(a.x, held ? 22 : 6.5, 0.9);
      go(a.z, held ? 22 : 6.5, 0.9);
      go(a.yaw, 6, 0.85);
      go(a.spin, 7, 0.75);
      go(a.scale, a.leaving ? 11 : 9, a.leaving ? 1 : 0.62);
      go(a.lift, 6, 0.7);
      if (a.leaving && a.scale.v < 0.03) {
        this.actors.delete(id);
        continue;
      }
      if (a.once && a.clock - a.once.from > a.once.seconds * a.once.count) {
        a.settle = a.once.move === a.spec.move ? 0.45 : 0;
        a.met = a.once.move === "five" && a.spec.move === "offer";
        a.once = null;
      }
      a.settle = Math.min(1, a.settle + dt * 1.7);
      this.target(a.spec, a.clock, a.once, a.met, this.want);
      const k = jump ? 1 : 1 - Math.exp(-dt * lerp(5, 26, a.settle * a.settle));
      for (let i = 0; i < POSE_SIZE; i++)
        a.pose[i] =
          (a.pose[i] as number) +
          ((this.want[i] as number) - (a.pose[i] as number)) * k;
      if (a.settle < 1 || a.once) busy = true;
      const { face } = a.spec.person;
      if (!face) a.face = null;
      else {
        // Parts grow into the ones you pick, so nothing on a face ever jumps.
        const from = a.face;
        const f = jump || !from ? 1 : 1 - Math.exp(-dt * 16);
        const ease = (key: "paint" | "warp") =>
          face[key].map((to, i) => {
            const v = from?.[key][i] ?? to;
            if (f === 1 || Math.abs(to - v) < 0.002) return to;
            busy = true;
            return v + (to - v) * f;
          });
        a.face = { ...face, paint: ease("paint"), warp: ease("warp") };
      }
      for (let m = 0; m < HEAT_SLOTS * 2; m++) {
        const to = heatAt(a.spec.heat, m);
        const h = a.heat[m] as number;
        a.heat[m] = jump ? to : h + (to - h) * (1 - Math.exp(-dt * 4.5));
        if (Math.abs(to - h) > 0.004) busy = true;
        // Warm muscles stay a little fuller.
        const rest = to * 0.4;
        const v = a.pumpV[m] as number;
        const p = a.pump[m] as number;
        if (jump) {
          a.pump[m] = rest;
          a.pumpV[m] = 0;
        } else {
          const nv = v + ((rest - p) * 90 - 7.5 * v) * dt;
          a.pumpV[m] = nv;
          a.pump[m] = Math.max(0, p + nv * dt);
          if (Math.abs(nv) > 0.02) busy = true;
        }
      }
    }
    return busy;
  }

  private camera() {
    const { cam, size } = this;
    const aspect = size.width / size.height;
    const f = 1 / Math.tan(FOV / 2);
    const dist = (Math.exp(cam.height.v) / 2) * f;
    const cp = Math.cos(cam.pitch.v);
    const at: Vec3 = [cam.x.v, cam.y.v, cam.z.v];
    this.eye = [
      at[0] + Math.sin(cam.yaw.v) * cp * dist,
      at[1] + Math.sin(cam.pitch.v) * dist,
      at[2] + Math.cos(cam.yaw.v) * cp * dist,
    ];
    const [ex, ey, ez] = this.eye;
    const z: Vec3 = [
      (ex - at[0]) / dist,
      (ey - at[1]) / dist,
      (ez - at[2]) / dist,
    ];
    const xl = Math.hypot(z[2], z[0]) || 1;
    const x: Vec3 = [z[2] / xl, 0, -z[0] / xl];
    const y: Vec3 = [
      z[1] * x[2] - z[2] * x[1],
      z[2] * x[0] - z[0] * x[2],
      z[0] * x[1] - z[1] * x[0],
    ];
    this.axes = [x, y, z];
    const view = new Float32Array([
      x[0],
      y[0],
      z[0],
      0,
      x[1],
      y[1],
      z[1],
      0,
      x[2],
      y[2],
      z[2],
      0,
      -(x[0] * ex + x[1] * ey + x[2] * ez),
      -(y[0] * ex + y[1] * ey + y[2] * ez),
      -(z[0] * ex + z[1] * ey + z[2] * ez),
      1,
    ]);
    // Close enough to a face, 0.3 would cut the nose off.
    const near = Math.max(Math.min(0.3, dist * 0.35), dist - 9);
    const far = dist + 16;
    const proj = new Float32Array([
      f / aspect,
      0,
      0,
      0,
      0,
      f,
      0,
      0,
      -cam.ox.v,
      -cam.oy.v,
      (far + near) / (near - far),
      -1,
      0,
      0,
      (2 * far * near) / (near - far),
      0,
    ]);
    multiply(this.vp, proj, view);
  }

  private solve(a: Actor) {
    const p = {} as Pose;
    for (let i = 0; i < POSE_SIZE; i++)
      p[POSE_KEYS[i] as keyof Pose] = a.pose[i] as number;
    const rig = solveRig(p, a.spec.person.figure);
    a.rig = rig;
    for (let m = 0; m < HEAT_SLOTS; m++) {
      a.glow[m * 4] = a.heat[m] as number;
      a.glow[m * 4 + 1] = a.heat[m + HEAT_SLOTS] as number;
      a.glow[m * 4 + 2] = a.pump[m] as number;
      a.glow[m * 4 + 3] = a.pump[m + HEAT_SLOTS] as number;
    }
    const s = Math.max(0.001, a.scale.v);
    const yaw = a.yaw.v + a.spin.v;
    const c = Math.cos(yaw) * s;
    const n = Math.sin(yaw) * s;
    const w = new Float32Array([
      c,
      0,
      -n,
      0,
      0,
      s,
      0,
      0,
      n,
      0,
      c,
      0,
      a.x.v,
      a.lift.v,
      a.z.v,
      1,
    ]);
    a.world = rig.skin.map((m, b) => {
      const out = multiply(new Float32Array(16), w, m);
      for (let r = 0; r < 3; r++)
        for (let k = 0; k < 4; k++)
          a.bones[b * 12 + r * 4 + k] = out[k * 4 + r] as number;
      return out;
    });
    return w;
  }

  private draw() {
    this.camera();
    const placed = [...this.actors.values()].map((a) => ({
      a,
      w: this.solve(a),
    }));
    const r = this.renderer;
    const { gl } = this;
    if (!r || !gl) return;
    const { colors } = this;
    r.begin({
      vp: this.vp,
      eye: this.eye,
      wall: colors.wall,
      shadow: colors.shadow,
      ink: colors.ink,
      hot: RGB_HOT,
      hotter: RGB_HOTTER,
    });
    const place = (
      x: number,
      y: number,
      z: number,
      sx: number,
      sy = sx,
      sz = sx,
    ) => new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, x, y, z, 1]);
    const f = this.floor;
    if (f.r.v > 0.01)
      r.drawShape("disc", place(f.x.v, 0, f.z.v, f.r.v), colors.floor, {
        flat: {},
      });
    const now = Date.now();
    for (const [from, to] of this.scene?.trails ?? []) {
      const a = this.actors.get(from);
      const b = this.actors.get(to);
      if (!a || !b || a.leaving || b.leaving) continue;
      const [dx, dz] = [b.x.v - a.x.v, b.z.v - a.z.v];
      const length = Math.hypot(dx, dz);
      // Dots set off from your feet toward them.
      const phase = this.calm ? 0.5 : (now / 900) % 1;
      for (let d = 0.36 + phase * 0.17; d < length - 0.34; d += 0.17) {
        const edge = Math.min(1, (d - 0.34) / 0.2, (length - 0.34 - d) / 0.2);
        const x = a.x.v + (dx * d) / length;
        const z = a.z.v + (dz * d) / length;
        r.drawShape("disc", place(x, 0.003, z, 0.032), RGB_HOT, {
          flat: { alpha: Math.max(0, edge) },
        });
      }
    }
    for (const { a } of placed) {
      const { ring } = a.spec;
      if (ring && !a.leaving) {
        const color = ring.tone === "heat" ? RGB_HOT : colors.ink;
        const y = a.lift.v + 0.004;
        if (ring.pulse) {
          const u = this.calm ? 0.3 : (now / 1800) % 1;
          const rad = 0.42 + u * 0.42;
          r.drawShape("disc", place(a.x.v, y, a.z.v, rad), color, {
            flat: {
              ring: { inner: 1 - 0.09 * (1 - u), progress: 1 },
              alpha: 1 - u,
            },
          });
          r.drawShape("disc", place(a.x.v, y, a.z.v, 0.42), color, {
            flat: { ring: { inner: 0.9, progress: 1 } },
          });
        } else {
          r.drawShape("disc", place(a.x.v, y, a.z.v, 0.78), colors.shadow, {
            flat: { ring: { inner: 0.88, progress: 1 }, alpha: 0.6 },
          });
          r.drawShape("disc", place(a.x.v, y + 0.002, a.z.v, 0.78), color, {
            flat: { ring: { inner: 0.88, progress: ring.progress } },
          });
        }
      }
    }
    // In the dark a block needs to be lighter than the floor to be seen at all.
    const [edge, k] = this.room?.dark ? [colors.ink, 0.26] : [colors.wall, 0.4];
    const block: Rgb = [
      lerp(colors.floor[0], edge[0], k),
      lerp(colors.floor[1], edge[1], k),
      lerp(colors.floor[2], edge[2], k),
    ];
    for (const { a } of placed)
      if (a.lift.v > 0.01) {
        const m = place(a.x.v, 0, a.z.v, 0.36, a.lift.v, 0.36);
        r.drawShape("cylinder", m, block, { shadowAt: 0 });
        r.drawShape("cylinder", m, block);
      }
    for (const pass of ["shadow", "body"] as const)
      for (const { a, w } of placed) {
        const shadowAt = pass === "shadow" ? a.lift.v : null;
        const { person } = a.spec;
        if (a.spec.ghost) continue;
        r.drawBody({
          figure: a.spec.person.figure,
          bones: a.bones,
          heat: a.glow,
          zones: person.zones,
          throat: throatOf(person),
          select: a.spec.select ?? -1,
          ghost: 0,
          map: a.spec.map === true,
          face: this.faceOf(a),
          shadowAt,
        });
        r.drawHead(
          { ...person, face: a.face },
          a.world[BONE.head] as Mat4,
          shadowAt,
        );
        const move = moveOf(a.once?.move ?? a.spec.move ?? "idle");
        const busyWithBar = a.settle > 0.35 || a.spec.motion === "reps";
        if (move.prop && busyWithBar && !a.leaving)
          this.props(r, move.prop, w, a.rig as Rig, shadowAt);
      }
    // Last, so everyone else shows through the gaps.
    for (const { a } of placed) {
      if (!a.spec.ghost) continue;
      r.drawGhost((ghost) => {
        r.drawBody({
          figure: a.spec.person.figure,
          bones: a.bones,
          heat: a.glow,
          zones: a.spec.person.zones,
          throat: throatOf(a.spec.person),
          select: -1,
          ghost,
          map: false,
          face: null,
          shadowAt: null,
        });
      });
    }
    gl.endFrameEXP?.();
  }

  /** Lids drop for a moment every few seconds, at a different time for everyone. */
  private faceOf(a: Actor): FaceLook | null {
    if (!a.face || this.calm) return a.face;
    const every = 3.7 + (a.spec.id.charCodeAt(a.spec.id.length - 1) % 7) * 0.31;
    const t = (a.clock + every / 2) % every;
    if (t > 0.16) return a.face;
    const paint = Float32Array.from(a.face.paint);
    paint[BLINK] = Math.sin((t / 0.16) * Math.PI) ** 0.7;
    return { ...a.face, paint };
  }

  /** Just enough equipment for a lift to read. Hands decide where the bar is. */
  private props(
    r: Renderer,
    prop: NonNullable<Prop>,
    w: Mat4,
    rig: Rig,
    shadowAt: number | null,
  ) {
    const ink = this.colors.ink;
    const wall = this.colors.wall;
    const steel: Rgb = [
      lerp(ink[0], wall[0], 0.35),
      lerp(ink[1], wall[1], 0.35),
      lerp(ink[2], wall[2], 0.35),
    ];
    const pad: Rgb = [
      lerp(ink[0], wall[0], 0.12),
      lerp(ink[1], wall[1], 0.12),
      lerp(ink[2], wall[2], 0.12),
    ];
    const put = (name: "cylinder" | "box", local: Mat4, color: Rgb) =>
      r.drawShape(name, multiply(new Float32Array(16), w, local), color, {
        shadowAt,
      });
    /** A cylinder along x around `c`. */
    const rod = (c: Vec3, radius: number, length: number, color: Rgb) =>
      put(
        "cylinder",
        new Float32Array([
          0,
          -radius,
          0,
          0,
          length,
          0,
          0,
          0,
          0,
          0,
          radius,
          0,
          c[0] - length / 2,
          c[1],
          c[2],
          1,
        ]),
        color,
      );
    const box = (c: Vec3, s: Vec3, color: Rgb) =>
      put(
        "box",
        new Float32Array([
          s[0],
          0,
          0,
          0,
          0,
          s[1],
          0,
          0,
          0,
          0,
          s[2],
          0,
          ...c,
          1,
        ]),
        color,
      );
    const { handL, handR, gripL, gripR } = rig;
    const mid: Vec3 = [
      (handL[0] + handR[0]) / 2,
      (handL[1] + handR[1]) / 2,
      (handL[2] + handR[2]) / 2,
    ];
    if (prop === "bench" || prop === "benchBar" || prop === "benchDumbbells") {
      box([0, 0.375, -0.2], [0.3, 0.09, 1.15], pad);
      box([0, 0.17, -0.2], [0.1, 0.34, 0.8], steel);
    }
    if (prop === "seat" || prop === "seatBar") {
      box([0, 0.4, -0.14], [0.4, 0.09, 0.4], pad);
      box([0, 0.18, -0.14], [0.12, 0.36, 0.2], steel);
    }
    // The bar on a cable.
    if (prop === "seatBar" || prop === "handle")
      rod(mid, 0.014, prop === "handle" ? 0.52 : 1.05, steel);
    if (prop === "bar" || prop === "benchBar") {
      rod(mid, 0.014, 1.5, steel);
      for (const s of [-1, 1]) {
        rod([mid[0] + s * 0.62, mid[1], mid[2]], 0.17, 0.045, pad);
        rod([mid[0] + s * 0.67, mid[1], mid[2]], 0.13, 0.035, steel);
      }
    }
    if (prop === "high") rod([0, 2.09, 0.03], 0.016, 1.3, steel);
    if (prop === "dumbbells" || prop === "benchDumbbells")
      for (const [h, along] of [
        [handL, gripL],
        [handR, gripR],
      ] as const) {
        // They lie the way the hand holds them.
        const turn = axesAlong(along);
        const piece = (from: number, length: number, r: number, c: Rgb) =>
          put("cylinder", turn(v3.add(h, v3.scale(along, from)), r, length), c);
        piece(-0.09, 0.18, 0.014, steel);
        piece(-0.125, 0.065, 0.05, pad);
        piece(0.06, 0.065, 0.05, pad);
      }
  }
}

/** One stage for the whole app. */
export const stage = new StageEngine();
// The screenshot script pauses the loop through this.
if (__DEV__) (globalThis as { __stage?: StageEngine }).__stage = stage;
