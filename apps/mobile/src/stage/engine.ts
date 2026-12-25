// The one stage every screen shares. A screen says who should be where and
// doing what, and the stage springs from wherever things are now to that, so
// moving between screens is the same bodies walking to new places. Every value
// can be redirected halfway.

import { bandPath } from "./band";
import {
  BONE,
  BONES,
  isBodyBinaryLoaded,
  loadBodyBinary,
  POSE_KEYS,
  POSE_SIZE,
  type Pose,
  type Rig,
  solveRig,
} from "./body";
import type { Layer } from "./director";
import { heatOn } from "./heat-color";
import {
  basis,
  clamp,
  hex,
  identity,
  lerp,
  type Mat4,
  multiply,
  type Rgb,
  transform,
  type Vec3,
  v3,
} from "./math";
import {
  type MoveName,
  moveOf,
  type Prop,
  repCurve,
  swapTool,
  type Tool,
} from "./moves";
import type { Person, Room } from "./people";
import { Renderer } from "./renderer";

export const HEAT_SLOTS = 18;
export type Heat = readonly number[];

/** What the equipment in someone's hands weighs, as far as you can see it. */
export interface FigureLoad {
  /** One end of the bar, inside out, in metres. */
  plates: readonly { r: number; t: number; color: string }[];
  /** A bar with bends in it. */
  ez?: boolean;
  /** 0 to 1, how big a dumbbell or kettlebell is. */
  heavy: number;
  /** A kettlebell's. */
  color: string;
  /** The colour of the band that helps. */
  band?: string;
}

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
  /** What is in the hands, when a move is drawn with something else by default. */
  tool?: Tool | undefined;
  /** Left out, it's a light one of its kind. */
  load?: FigureLoad | undefined;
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
        person.face.hair,
      ],
      Array.from(person.zones),
      Array.from(heat ?? [], (h) => Math.round(h * 50)),
    ]),
    s.camera,
    s.room,
    s.inset,
    s.floor,
  ]);

interface Actor {
  spec: FigureSpec;
  pose: Float32Array;
  /** 0 right after a change of move, 1 once settled into it. */
  settle: number;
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
  /** The clock when it took up its move. */
  since: number;
  leaving: boolean;
  bones: Float32Array;
  /** Heat and pump of both sides, packed for the shader. */
  glow: Float32Array;
  world: Mat4[];
  rig: Rig | null;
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

/** Between two frames of a rep: every one at 60 a second, half of them at 120. */
const REP_MS = 14;

/** Slot 0..17 is the left side, 18..35 the right, which follows the left unless it has its own. */
const heatAt = (heat: Heat | undefined, slot: number): number =>
  heat?.[slot] ?? heat?.[slot % HEAT_SLOTS] ?? 0;

const LIGHT: FigureLoad = { plates: [], heavy: 0.3, color: "#6B3FA0" };

/** Where the plates start on a bar, from its middle. */
const COLLAR = 0.6;
/** The bends of a curl bar, one half: how far out, and how high. */
const EZ: readonly (readonly [number, number])[] = [
  [0, -0.015],
  [0.17, 0.04],
  [0.3, -0.035],
  [0.4, 0],
];

/** The way the arms point, which is where a swung weight pulls. */
function armsPoint(rig: Rig, hand: Vec3): Vec3 {
  const top = transform(rig.skin[BONE.chest] as Mat4, [0, 1.41, 0]);
  return v3.norm([0, hand[1] - top[1], hand[2] - top[2]]);
}

/** Places a cylinder that starts at `o` and runs along `y`. */
function axesAlong(y: Vec3) {
  const x = v3.norm(v3.cross(y, Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1]));
  const z = v3.cross(x, y);
  return (o: Vec3, radius: number, length: number) =>
    basis(v3.scale(x, radius), v3.scale(y, length), v3.scale(z, radius), o);
}

export class StageEngine implements Layer {
  private actors = new Map<string, Actor>();
  private gl: WebGL2RenderingContext | null = null;
  /** Made for the first person on stage. Many screens only have equipment. */
  private renderer: Renderer | null = null;
  /** Asks for a frame with nobody there, to take work to the GPU's thread. */
  private warming = false;
  /** Someone has been drawn with this renderer. */
  private drawn = false;
  /** Who to draw once out of sight. */
  private rehearsal: Person | null = null;
  /** Warm-up waiting for `assets/stage/body.bin` to finish loading. */
  private pendingWarm: Person | null = null;
  private meshLoading = false;
  private meshFailed = false;
  private meshRetries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private size = { width: 390, height: 844 };
  private last = 0;
  private lastDraw = 0;
  private lively = 0;
  private awake = false;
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
    hot: [0, 0, 0] as Rgb,
    hotter: [0, 0, 0] as Rgb,
  };
  private room: Room | null = null;
  private vp: Mat4 = identity();
  private eye: Vec3 = [0, 1, 5];
  private scene: Scene | null = null;
  private look = "";
  /** Skips springs and loops. Set from the system's reduced-motion switch. */
  private still = false;

  request: () => void = () => {};

  attach(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.renderer = null;
    this.drawn = false;
    this.pendingWarm = null;
    this.resetMeshFailure();
    this.wake();
  }
  detach() {
    this.gl = null;
    this.renderer = null;
    this.pendingWarm = null;
    this.clearRetryTimer();
  }
  whole(): boolean {
    if (isBodyBinaryLoaded() || this.meshFailed) return true;
    return this.actors.size === 0 && this.pendingWarm === null;
  }
  private clearRetryTimer() {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
  private resetMeshFailure() {
    this.meshFailed = false;
    this.meshRetries = 0;
    this.clearRetryTimer();
  }
  private ensureMesh(): boolean {
    if (isBodyBinaryLoaded()) return true;
    if (this.meshFailed) return false;
    if (!this.meshLoading) {
      this.meshLoading = true;
      void loadBodyBinary().then(
        () => {
          this.meshLoading = false;
          this.resetMeshFailure();
          this.last = 0;
          this.warming = true;
          this.request();
        },
        (error) => {
          console.warn("[stage] failed to load 3D body mesh:", error);
          this.meshLoading = false;
          this.meshFailed = true;
          this.warming = true;
          this.request();
          if (this.meshRetries < 1 && this.gl && this.actors.size > 0) {
            this.meshRetries++;
            this.clearRetryTimer();
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null;
              if (!this.gl || this.actors.size === 0 || isBodyBinaryLoaded())
                return;
              this.meshFailed = false;
              this.ensureMesh();
            }, 1_000);
          }
        },
      );
    }
    return false;
  }
  resize(width: number, height: number) {
    if (width < 1 || height < 1) return;
    this.size = { width, height };
    if (this.scene) this.aim(this.scene, true);
    this.wake();
  }
  private getRenderer(gl: WebGL2RenderingContext): Renderer | null {
    if (!isBodyBinaryLoaded()) return null;
    this.renderer ??= new Renderer(gl);
    return this.renderer;
  }

  /**
   * Gets ready for the first person ahead of time, for a moment when nothing
   * moves. The next frame takes the slow part to the GPU's thread. Once that's
   * done, `rehearse`. Broken 3D shows when someone is really drawn.
   * False when there's nothing left to do.
   */
  warm(person: Person): boolean {
    if (!this.gl || this.drawn) return false;
    if (!isBodyBinaryLoaded()) {
      this.resetMeshFailure();
      this.pendingWarm = person;
      this.ensureMesh();
      this.warming = true;
      this.request();
      return true;
    }
    try {
      this.getRenderer(this.gl)?.prepare(person.figure);
    } catch {}
    this.warming = true;
    this.request();
    return true;
  }

  /** The first time something is drawn is slow too, so this does that out of sight. */
  rehearse(person: Person) {
    if (!this.renderer || this.actors.size > 0) return;
    this.rehearsal = person;
    this.warming = true;
    this.request();
  }

  /** Empties the floor, for the next screen. */
  reset() {
    this.scene = null;
    this.actors.clear();
    this.look = "";
    this.pendingWarm = null;
    this.clearRetryTimer();
    this.request();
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
      if (a.spec.move !== spec.move) a.since = a.clock;
      if (a.spec.move !== spec.move || a.spec.motion !== spec.motion)
        a.settle = 0;
      a.spec = spec;
      a.x.to = spec.at[0];
      a.z.to = spec.at[1];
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
    if (scene.figures.length > 0) {
      this.pendingWarm = null;
      if (!isBodyBinaryLoaded()) {
        this.resetMeshFailure();
        this.ensureMesh();
      }
    }
    this.aim(scene, first);
    if (first) this.room = null;
    const look = lookOf(scene);
    if (look === this.look) return;
    this.look = look;
    this.wake();
  }

  private enter(spec: FigureSpec, yaw: number, instantly: boolean): Actor {
    const pose = new Float32Array(POSE_SIZE);
    const clock = Math.random() * 3;
    this.target(spec, 0, 0, pose);
    const a: Actor = {
      spec,
      pose,
      settle: 1,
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
      clock,
      since: clock,
      leaving: false,
      bones: new Float32Array(BONES * 12),
      glow: new Float32Array(HEAT_SLOTS * 4),
      world: [],
      rig: null,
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
  /** Turns someone around. */
  flip(id: string) {
    const a = this.actors.get(id);
    if (a) a.spin.to += Math.PI;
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
    if (!this.awake) {
      this.awake = true;
      this.last = 0;
    }
    this.request();
  }

  /** Whoever stopped moving while you were away carries on. */
  resume() {
    this.resetMeshFailure();
    this.wake();
  }

  step(now: number): { draw: boolean; again: boolean } {
    const { warming } = this;
    this.warming = false;
    if (!this.awake || !this.scene) return { draw: warming, again: false };
    // Hold actor springs and skip empty frames while body.bin is still loading.
    if (this.actors.size > 0 && !isBodyBinaryLoaded() && !this.meshFailed) {
      return { draw: false, again: false };
    }
    const dt =
      this.last === 0 ? 1 / 60 : clamp((now - this.last) / 1000, 0.001, 0.25);
    this.last = now;
    // Small steps keep quick springs steady on a slow frame.
    const steps = Math.max(2, Math.ceil(dt / 0.025));
    let busy = false;
    for (let i = 0; i < steps; i++) busy = this.advance(dt / steps) || busy;
    // Without motion everything is already where it's going.
    if (this.calm) busy = false;
    const all = [...this.actors.values()];
    const live = all.some(
      (a) => a.spec.motion === "reps" || a.spec.ring?.pulse,
    );
    const ambient =
      !this.calm &&
      Date.now() - this.lively < (live ? TRAINING_QUIET_MS : QUIET_MS) &&
      all.some((a) => !a.spec.ghost);
    // Breathing doesn't need every frame, and reps don't need a fast screen's. Without motion there is only this one.
    const draw =
      busy || this.calm || now - this.lastDraw >= (live ? REP_MS : 30);
    if (draw) this.lastDraw = now;
    this.awake = busy || ambient;
    return { draw: draw || warming, again: this.awake };
  }

  /** The pose a figure should be in right now. */
  private target(
    spec: FigureSpec,
    clock: number,
    /** Seconds into its move. */
    into: number,
    out: Float32Array,
  ) {
    const move = moveOf(spec.move ?? "idle");
    let t: number;
    const seconds = move.seconds ?? 2.8;
    if (move.once) t = this.calm ? 1 : Math.min(1, into / seconds) ** 2;
    else if (this.calm) t = spec.hold ?? (spec.motion === "reps" ? 0.5 : 0);
    else if (move.cycle)
      t = spec.motion === "reps" ? (clock / seconds) % 1 : 0.12;
    else if (spec.motion === "reps") t = repCurve(clock / seconds);
    else if (move.seconds)
      t = 0.5 - 0.5 * Math.cos((clock / seconds) * Math.PI * 2);
    else t = (spec.hold ?? 0) + 0.012 * Math.sin(clock * 1.7);
    const p: Pose = move.at(t);
    for (let i = 0; i < POSE_SIZE; i++) out[i] = p[POSE_KEYS[i] as keyof Pose];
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
        ["hot", room.hot],
        ["hotter", room.hotter],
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
      go(a.x, 6.5, 0.9);
      go(a.z, 6.5, 0.9);
      go(a.yaw, 6, 0.85);
      go(a.spin, 7, 0.75);
      go(a.scale, a.leaving ? 11 : 9, a.leaving ? 1 : 0.62);
      go(a.lift, 6, 0.7);
      if (a.leaving && a.scale.v < 0.03) {
        this.actors.delete(id);
        continue;
      }
      a.settle = Math.min(1, a.settle + dt * 1.7);
      this.target(a.spec, a.clock, a.clock - a.since, this.want);
      const k = jump ? 1 : 1 - Math.exp(-dt * lerp(5, 26, a.settle * a.settle));
      for (let i = 0; i < POSE_SIZE; i++)
        a.pose[i] =
          (a.pose[i] as number) +
          ((this.want[i] as number) - (a.pose[i] as number)) * k;
      if (a.settle < 1) busy = true;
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
    const near = Math.max(0.3, dist - 9);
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

  paint() {
    const { gl, rehearsal } = this;
    this.rehearsal = null;
    if (!gl) return;
    if (this.actors.size > 0) {
      if (!this.ensureMesh()) return;
      return this.draw(gl, [...this.actors.values()]);
    }
    if (this.pendingWarm) {
      if (this.meshFailed) {
        this.pendingWarm = null;
        return;
      }
      if (!this.ensureMesh()) return;
      const person = this.pendingWarm;
      this.pendingWarm = null;
      try {
        this.getRenderer(gl)?.prepare(person.figure);
      } catch {}
      return;
    }
    if (!rehearsal || !this.renderer) return;
    // One pixel in a corner, gone with the next frame.
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 1, 1);
    try {
      const spec = { id: "", person: rehearsal, at: [0, 0] } as const;
      this.draw(gl, [this.enter(spec, 0, true)]);
    } catch {}
    gl.disable(gl.SCISSOR_TEST);
    this.warming = true;
    this.request();
  }

  private draw(gl: WebGL2RenderingContext, actors: readonly Actor[]) {
    const r = this.getRenderer(gl);
    if (!r) return;
    this.drawn = true;
    this.camera();
    const placed = actors.map((a) => ({
      a,
      w: this.solve(a),
    }));
    const { colors } = this;
    r.begin({
      vp: this.vp,
      eye: this.eye,
      wall: colors.wall,
      shadow: colors.shadow,
      ink: colors.ink,
      hot: colors.hot,
      hotter: colors.hotter,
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
    for (const { a } of placed) {
      const { ring } = a.spec;
      if (ring && !a.leaving) {
        const color = ring.tone === "heat" ? colors.hot : colors.ink;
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
          hot: heatOn(colors.hot, colors.hotter, person.rgb),
          zones: person.zones,
          throat: throatOf(person),
          select: -1,
          ghost: 0,
          map: false,
          face: person.face,
          shadowAt,
        });
        r.drawHead(person, a.world[BONE.head] as Mat4, shadowAt);
        const move = moveOf(a.spec.move ?? "idle");
        const busyWithBar = a.settle > 0.35 || a.spec.motion === "reps";
        if (move.prop && busyWithBar && !a.leaving)
          this.props(r, move.prop, w, a.rig as Rig, shadowAt, a.spec);
      }
    // Last, so everyone else shows through the gaps.
    for (const { a } of placed) {
      if (!a.spec.ghost) continue;
      r.drawGhost((ghost) => {
        r.drawBody({
          figure: a.spec.person.figure,
          bones: a.bones,
          heat: a.glow,
          hot: colors.hot,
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
  }

  /** Just enough equipment for a lift to read. Hands decide where the bar is. */
  private props(
    r: Renderer,
    usual: NonNullable<Prop>,
    w: Mat4,
    rig: Rig,
    shadowAt: number | null,
    { tool, load = LIGHT, person }: FigureSpec,
  ) {
    const ink = this.colors.ink;
    const wall = this.colors.wall;
    const steel: Rgb = [
      lerp(ink[0], wall[0], 0.35),
      lerp(ink[1], wall[1], 0.35),
      lerp(ink[2], wall[2], 0.35),
    ];
    // Rubber stays dark in both themes, a little lighter on a dark screen so it shows.
    const pad: Rgb =
      ink[0] > wall[0]
        ? [0.3, 0.31, 0.33]
        : [
            lerp(ink[0], wall[0], 0.12),
            lerp(ink[1], wall[1], 0.12),
            lerp(ink[2], wall[2], 0.12),
          ];
    const put = (name: "cylinder" | "box" | "ball", local: Mat4, color: Rgb) =>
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
    /** A cylinder between two points. */
    const slant = (a: Vec3, b: Vec3, radius: number, color: Rgb) => {
      const way = v3.sub(b, a);
      const length = Math.hypot(...way);
      put("cylinder", axesAlong(v3.norm(way))(a, radius, length), color);
    };
    /** Hangs from a hand: `along` is how its handle lies, `down` where it pulls. */
    const kettlebell = (hand: Vec3, along: Vec3, down: Vec3) => {
      const size = 0.07 + 0.045 * load.heavy;
      const wide = 0.055 + 0.02 * load.heavy;
      const top = (s: number) => v3.add(hand, v3.scale(along, s * wide));
      const c = v3.add(hand, v3.scale(down, size + 0.055));
      slant(top(-1), top(1), 0.015, steel);
      for (const s of [-1, 1])
        slant(top(s), v3.add(c, v3.scale(along, s * wide)), 0.013, steel);
      put(
        "ball",
        basis([size, 0, 0], [0, size, 0], [0, 0, size], c),
        hex(load.color),
      );
    };
    const { handL, handR, gripL, gripR } = rig;
    const mid: Vec3 = [
      (handL[0] + handR[0]) / 2,
      (handL[1] + handR[1]) / 2,
      (handL[2] + handR[2]) / 2,
    ];
    const prop = swapTool(usual, tool);
    if (prop === "bench" || prop === "benchBar" || prop === "benchDumbbells") {
      box([0, 0.375, -0.2], [0.3, 0.09, 1.15], pad);
      box([0, 0.17, -0.2], [0.1, 0.34, 0.8], steel);
    }
    if (prop === "seat" || prop === "pulley") {
      box([0, 0.4, -0.14], [0.4, 0.09, 0.4], pad);
      box([0, 0.18, -0.14], [0.12, 0.36, 0.2], steel);
    }
    // The bar on a cable that runs up out of view.
    if (prop === "pulley" || prop === "handle")
      rod(mid, 0.014, prop === "handle" ? 0.52 : 1.05, steel);
    if (prop === "pulley")
      box([mid[0], mid[1] + 0.6, mid[2]], [0.014, 1.2, 0.014], steel);
    if (prop === "bar" || prop === "benchBar") {
      const out = (x: number, y = 0): Vec3 => [mid[0] + x, mid[1] + y, mid[2]];
      let end = COLLAR;
      for (const p of load.plates) {
        for (const s of [-1, 1])
          rod(out(s * (end + p.t / 2)), p.r, p.t, hex(p.color));
        end += p.t + 0.003;
      }
      const reach = Math.max(0.78, end + 0.06);
      if (load.ez)
        for (const s of [-1, 1]) {
          EZ.slice(1).forEach(([x, y], i) => {
            const [x0, y0] = EZ[i] as readonly [number, number];
            slant(out(s * x0, y0), out(s * x, y), 0.015, steel);
          });
          slant(out(s * 0.4), out(s * reach), 0.015, steel);
        }
      else rod(mid, 0.014, reach * 2, steel);
    }
    if (prop === "low") rod(mid, 0.016, 1.3, steel);
    if (prop === "parallel")
      for (const h of [handL, handR]) {
        const x = Math.sign(h[0]) * 0.3;
        put(
          "cylinder",
          new Float32Array([
            0.018,
            0,
            0,
            0,
            0,
            0,
            0.8,
            0,
            0,
            -0.018,
            0,
            0,
            x,
            h[1],
            -0.4,
            1,
          ]),
          steel,
        );
        for (const z of [-0.36, 0.36])
          box([x, h[1] / 2, z], [0.03, h[1], 0.03], steel);
      }
    if (prop === "high" || prop === "band")
      rod([0, 2.09, 0.03], 0.016, 1.3, steel);
    if (prop === "band")
      for (const [a, b] of bandPath(rig, person.figure))
        slant(a, b, 0.009, hex(load.band ?? "#1F8A4C"));
    if (prop === "dumbbells" || prop === "benchDumbbells")
      for (const [h, along] of [
        [handL, gripL],
        [handR, gripR],
      ] as const) {
        // They lie the way the hand holds them.
        const turn = axesAlong(along);
        const piece = (from: number, length: number, r: number, c: Rgb) =>
          put("cylinder", turn(v3.add(h, v3.scale(along, from)), r, length), c);
        const size = 0.045 + 0.05 * load.heavy;
        piece(-0.09, 0.18, 0.014, steel);
        piece(-0.06 - size * 1.4, size * 1.4, size, pad);
        piece(0.06, size * 1.4, size, pad);
      }
    if (prop === "kettlebells") {
      kettlebell(handL, gripL, [0, -1, 0]);
      kettlebell(handR, gripR, [0, -1, 0]);
    }
    if (prop === "kettlebell") kettlebell(handL, gripL, armsPoint(rig, handL));
  }
}

/** The people on screen. The director draws them. */
export const people = new StageEngine();
