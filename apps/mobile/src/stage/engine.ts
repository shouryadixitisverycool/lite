// The one stage every screen shares. A screen says who should be where and
// doing what, and the stage springs from wherever things are now to that, so
// moving between screens is the same bodies walking to new places. Every value
// can be redirected halfway.

import { ironPack, loadIron } from "../iron/pack";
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
import type { FigureLoad } from "./figure-load";
import { distanceFor, type Reach, reachOf } from "./framing";
import { heatOn } from "./heat-color";
import { heldWeights } from "./held";
import {
  basis,
  clamp,
  hex,
  identity,
  lerp,
  type Mat4,
  multiply,
  type Rgb,
  smooth,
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
import { type Hold, short, sideSeen, Turn, Watchers } from "./turn";

export const HEAT_SLOTS = 18;
export type Heat = readonly number[];

export type { FigureLoad } from "./figure-load";

export interface FigureSpec {
  id: string;
  person: Person;
  /** The exercise. Another one takes back how a finger turned them. */
  about?: string | undefined;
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
  /**
   * What it's about, like the exercise. A turn by hand lasts as long as this
   * stays the same. Left out, that's as long as the stage is this screen's.
   */
  subject?: string | undefined;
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
    s.subject,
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
  /** Turned by hand on its own, on a floor with more people. */
  turn: Turn;
  heat: Float32Array;
  pump: Float32Array;
  /** Temporary heat shown ahead of a scene commit (e.g. during a swipe). */
  preview: Heat | null;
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
const FOCAL = 1 / Math.tan(FOV / 2);
/** From how far below and above a finger can look, in radians. Higher and lower the figure is only a head or two soles. */
export const LOWEST = -0.5;
export const HIGHEST = 1.25;
/** Someone with a weight, turned among others, comes this far forward, so a long bar passes in front of them. */
const FORWARD = 0.9;
/** Turned this far from the start, in radians, nothing may be cropped. */
const LEFT_START = 0.35;
/** The floor fades as the eye comes down to it, over these metres, so you never see it from below. */
const FLOOR_FADE = 0.35;
/** Breathing stops this long after the last touch or change, to save the battery. */
const QUIET_MS = 10_000;
/** Someone training keeps going longer than that, as long as a phone is likely to be looked at. */
const TRAINING_QUIET_MS = 120_000;

/** Between two frames of a rep: every one at 60 a second, half of them at 120. */
const REP_MS = 14;

/** Slot 0..17 is the left side, 18..35 the right, which follows the left unless it has its own. */
const heatAt = (heat: Heat | undefined, slot: number): number =>
  heat?.[slot] ?? heat?.[slot % HEAT_SLOTS] ?? 0;

const LIGHT: FigureLoad = {
  plates: [],
  heavy: 0.3,
  color: "#6B3FA0",
  label: "",
};

export class StageEngine implements Layer {
  private actors = new Map<string, Actor>();
  private gl: WebGL2RenderingContext | null = null;
  /** Made for the first person on stage. Many screens only have equipment. */
  private renderer: Renderer | null = null;
  private requestedIron = false;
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
  private dirty = false;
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
  /** Everyone turned by hand together, around the middle of the view. */
  private readonly watchers = new Watchers();
  readonly turn = this.newTurn();
  /** What the figures reach, for the scene it was worked out for. */
  private reach: {
    scene: Scene;
    of: string;
    each: { spec: FigureSpec; points: Reach[] }[];
  } | null = null;
  /** How much farther away the eye went to keep a turned figure in view, as a power of e. */
  private extra = 0;
  /** Another exercise needs another distance. This is what's left of the old one. */
  private slack = spring(0);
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
  /** Optional deterministic seed for actor idle/rep phases (used by capture scripts and tests). */
  seed: string | null = null;

  request: (urgent?: boolean) => void = () => {};

  attach(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.requestedIron = false;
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
    this.dirty = false;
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
    this.turn.forget();
    this.reach = null;
    this.extra = 0;
    this.slack = spring(0);
    this.actors.clear();
    this.look = "";
    this.dirty = false;
    this.pendingWarm = null;
    this.clearRetryTimer();
    this.request();
  }

  private applyHeat(a: Actor, heat: Heat | undefined): boolean {
    let changed = false;
    for (let m = 0; m < HEAT_SLOTS * 2; m++) {
      // Compare in float32 precision so 0.85 / 0.2 match what Float32Array stores.
      const to = Math.fround(heatAt(heat, m));
      if (a.heat[m] !== to) changed = true;
      a.heat[m] = to;
      a.pump[m] = to * 0.4;
    }
    return changed;
  }

  /**
   * Shows another set of lit muscles on the current figure right away, such as
   * once a swipe passes its threshold. Null restores the scene's own heat.
   */
  previewHeat(heat: Heat | null, id?: string) {
    const target = id ?? this.scene?.figures.find((f) => !f.ghost)?.id;
    if (!target) return;
    const a = this.actors.get(target);
    if (!a) return;
    a.preview = heat;
    if (!this.applyHeat(a, heat === null ? a.spec.heat : heat)) return;
    this.dirty = true;
    this.wake(true);
  }

  setScene(scene: Scene) {
    const first = this.scene === null;
    if (this.scene && this.scene.subject !== scene.subject) this.turn.home();
    this.scene = scene;
    const look = lookOf(scene);
    const sameLook = look === this.look;
    const seen = new Set<string>();
    let heatChanged = false;
    for (const spec of scene.figures) {
      seen.add(spec.id);
      let a = this.actors.get(spec.id);
      if (!a) {
        a = this.enter(spec, facing(spec, scene), first);
        this.actors.set(spec.id, a);
        heatChanged = true;
      }
      a.leaving = false;
      if (a.spec.move !== spec.move) a.since = a.clock;
      if (a.spec.about !== spec.about) a.turn.home();
      if (a.spec.move !== spec.move || a.spec.motion !== spec.motion)
        a.settle = 0;
      a.spec = spec;
      // An identical re-read while a preview is active must not clobber the preview.
      if (!sameLook || a.preview === null) {
        a.preview = null;
        if (this.applyHeat(a, spec.heat)) heatChanged = true;
      }
      a.x.to = spec.at[0];
      a.z.to = spec.at[1];
      this.face(a);
      a.scale.to = spec.scale ?? 1;
      a.lift.to = spec.lift ?? 0;
    }
    for (const [id, a] of this.actors)
      if (!seen.has(id)) {
        a.leaving = true;
        a.preview = null;
        if (this.applyHeat(a, undefined)) heatChanged = true;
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
    this.watchers.tell();
    if (first) this.room = null;
    if (sameLook && !heatChanged) return;
    this.look = look;
    this.dirty = true;
    this.wake(!first && heatChanged);
  }

  /** Someone looks the way the scene has them, the short way round. Not once a finger has turned them. */
  private face(a: Actor) {
    if (!this.scene || this.turn.touched || a.turn.touched) return;
    const yaw = facing(a.spec, this.scene);
    a.yaw.to = yaw + Math.round((a.yaw.v - yaw) / (2 * Math.PI)) * 2 * Math.PI;
  }

  private newTurn() {
    return new Turn(
      () => this.turned(),
      () => this.watchers.tell(),
    );
  }

  private turned() {
    this.wake();
    this.watchers.tell();
  }

  private enter(spec: FigureSpec, yaw: number, instantly: boolean): Actor {
    const pose = new Float32Array(POSE_SIZE);
    const seed = this.seed ?? readStageSeed();
    const clock =
      seed !== null ? deterministicClock(spec.id, seed) : Math.random() * 3;
    this.target(spec, 0, 0, pose);
    const a: Actor = {
      spec,
      pose,
      settle: 1,
      x: spring(spec.at[0]),
      z: spring(spec.at[1]),
      // They turn towards where they'll face as they come in.
      yaw: { ...spring(yaw), v: yaw - (instantly ? 0 : 1.4) },
      scale: spring(instantly ? (spec.scale ?? 1) : 0.02),
      lift: spring(instantly ? (spec.lift ?? 0) : 0),
      turn: this.newTurn(),
      heat: Float32Array.from({ length: HEAT_SLOTS * 2 }, (_, i) =>
        heatAt(spec.heat, i),
      ),
      pump: Float32Array.from(
        { length: HEAT_SLOTS * 2 },
        (_, i) => heatAt(spec.heat, i) * 0.4,
      ),
      preview: null,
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
    // The angle you chose stays, also when you stand up to rest.
    if (!this.turn.touched) {
      cam.pitch.to = this.pitchOf(scene);
      this.turn.limit(LOWEST - cam.pitch.to, HIGHEST - cam.pitch.to);
    }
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

  private pitchOf(scene: Scene): number {
    return scene.camera.pitch ?? loneMove(scene)?.pitch ?? 0.1;
  }

  /**
   * Lets a finger turn everyone together, or with an id only that person. One
   * person only goes round, because everyone shares how high you look from.
   */
  hold(id?: string): Hold {
    const held = () => (id ? this.actors.get(id)?.turn : this.turn);
    const tilt = (up: number) => (id ? 0 : up);
    return {
      by: (yaw, up) => held()?.by(yaw, tilt(up)),
      let: (yaw, up) => held()?.let(yaw, tilt(up)),
      stop: () => held()?.stop(),
      home: () => {
        held()?.home();
        // What it kept from changing while it was turned catches up.
        if (this.scene) this.aim(this.scene, false);
        for (const a of this.actors.values()) this.face(a);
        this.turned();
      },
      seen: () => {
        const one = id ?? this.scene?.figures.find((f) => !f.ghost)?.id ?? "";
        return sideSeen(
          this.angleOf(one) ?? 0,
          this.cam.pitch.to + this.turn.to.tilt,
        );
      },
      watch: this.watchers.add,
    };
  }

  /** How far someone is turned away from facing you, in radians. Null when they aren't there. */
  angleOf(id: string): number | null {
    const a = this.actors.get(id);
    return a ? a.yaw.to + a.turn.to.yaw + this.turn.to.yaw : null;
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

  wake(urgent = false) {
    this.lively = Date.now();
    if (!this.awake) {
      this.awake = true;
      this.last = 0;
    }
    this.request(urgent);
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
    const dirty = this.dirty;
    this.dirty = false;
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
      dirty || busy || this.calm || now - this.lastDraw >= (live ? REP_MS : 30);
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
    go(this.slack, 7.5, 1);
    if (this.turn.step(dt, jump)) busy = true;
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
      if (a.turn.step(dt, jump)) busy = true;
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
    }
    return busy;
  }

  private camera() {
    const { cam, size } = this;
    const aspect = size.width / size.height;
    const f = FOCAL;
    const pitch = cam.pitch.v + this.turn.tilt;
    const dist = this.distance(pitch);
    const cp = Math.cos(pitch);
    const at: Vec3 = [cam.x.v, cam.y.v, cam.z.v];
    this.eye = [
      at[0] + Math.sin(cam.yaw.v) * cp * dist,
      at[1] + Math.sin(pitch) * dist,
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

  /** One of several, with a weight that needs more room as they turn. */
  private crowds(a: Actor): boolean {
    return this.actors.size > 1 && !!moveOf(a.spec.move ?? "idle").prop;
  }

  /** Where someone stands, with every turn in it. */
  private spot(a: Actor): { x: number; z: number; yaw: number } {
    const { cam } = this;
    const out = this.crowds(a)
      ? FORWARD * smooth(Math.abs(short(a.turn.yaw)) / 0.8)
      : 0;
    const [x, z] = this.around(a.x.v, a.z.v + out);
    return {
      x: x + cam.x.v,
      z: z + cam.z.v,
      yaw: a.yaw.v + a.turn.yaw + this.turn.yaw,
    };
  }

  /** A place on the floor from the middle of the view, turned by hand. */
  private around(x: number, z: number): [number, number] {
    const [c, n] = [Math.cos(this.turn.yaw), Math.sin(this.turn.yaw)];
    const [dx, dz] = [x - this.cam.x.v, z - this.cam.z.v];
    return [c * dx + n * dz, c * dz - n * dx];
  }

  /**
   * How far away the eye is. At the start that's what the scene asks for. A
   * turn that needs more room to keep everything in view takes it.
   */
  private distance(pitch: number): number {
    const start = (Math.exp(this.cam.height.v) / 2) * FOCAL;
    const { scene } = this;
    if (!scene) return start;
    const actors = [...this.actors.values()];
    // Someone who only stands there turns in their own place, above their name.
    const wide = actors.filter((a) => actors.length === 1 || this.crowds(a));
    const turned = !this.turn.still || wide.some((a) => !a.turn.still);
    if (!turned) {
      this.extra = 0;
      return start * Math.exp(this.slack.v);
    }
    let { reach } = this;
    let fresh = false;
    if (reach?.scene !== scene) {
      const of = JSON.stringify(
        scene.figures.map((f) => [
          f.id,
          f.move,
          f.motion,
          f.hold,
          f.tool,
          f.load,
          f.person.figure,
        ]),
      );
      const old = reach?.of === of ? reach.each : null;
      fresh = !old;
      reach = {
        scene,
        of,
        each: scene.figures.map((spec, i) => ({
          spec,
          points: old?.[i]?.points ?? reachOf(spec, LIGHT),
        })),
      };
      this.reach = reach;
    }
    const { each } = reach;
    const { cam } = this;
    /** The points as the camera sees them. `home` leaves every turn by hand out. */
    function* seen(engine: StageEngine, home: boolean): Generator<Reach> {
      for (const { spec, points } of each) {
        const a = engine.actors.get(spec.id);
        if (!a) continue;
        const at = home
          ? { x: spec.at[0], z: spec.at[1], yaw: facing(spec, scene as Scene) }
          : engine.spot(a);
        const k = spec.scale ?? 1;
        const yaw = at.yaw - cam.yaw.v;
        const [c, n] = [Math.cos(yaw) * k, Math.sin(yaw) * k];
        // The camera can look from the side too, so the floor turns the other way.
        const [cc, cn] = [Math.cos(cam.yaw.v), Math.sin(cam.yaw.v)];
        const [dx, dz] = [at.x - cam.x.v, at.z - cam.z.v];
        const x0 = cc * dx - cn * dz;
        const z0 = cc * dz + cn * dx;
        const y0 = (spec.lift ?? 0) - cam.y.v;
        for (const [x, y, z, r] of points)
          yield [x0 + c * x + n * z, y0 + y * k, z0 + c * z - n * x, r * k];
      }
    }
    const { width: W, height: H } = this.size;
    const i = scene.inset ?? {};
    const lens = {
      focal: FOCAL,
      aspect: W / H,
      freeW: Math.max(80, W - (i.left ?? 0) - (i.right ?? 0)) / W,
      freeH: Math.max(80, H - (i.top ?? 0) - (i.bottom ?? 0)) / H,
    };
    const need = distanceFor(seen(this, false), pitch, lens);
    const home = distanceFor(seen(this, true), this.pitchOf(scene), lens);
    // The start may crop a little on purpose. Turned further, all of it shows.
    const most = Math.max(
      Math.hypot(short(this.turn.yaw), this.turn.tilt),
      ...wide.map((a) => Math.abs(short(a.turn.yaw))),
    );
    const crop = Math.min(1, start / home);
    const fits = crop + (1 - crop) * smooth(most / LEFT_START);
    const extra = Math.log(Math.max(1, (need * fits) / start));
    if (fresh && !this.calm) {
      this.slack.v += this.extra - extra;
      this.slack.to = 0;
      if (this.slack.v !== 0) this.wake();
    }
    this.extra = extra;
    return start * Math.exp(extra + this.slack.v);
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
    const { x, z, yaw } = this.spot(a);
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
      x,
      a.lift.v,
      z,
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
      at: this.spot(a),
    }));
    // From below there is no floor, and nothing on it.
    const seen = smooth(this.eye[1] / FLOOR_FADE);
    const fade = (c: Rgb): Rgb =>
      c.map((v, i) =>
        lerp(this.colors.wall[i] as number, v, seen),
      ) as unknown as Rgb;
    const colors = {
      ...this.colors,
      floor: fade(this.colors.floor),
      shadow: fade(this.colors.shadow),
    };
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
    if (f.r.v > 0.01 && seen > 0) {
      const [x, z] = this.around(f.x.v, f.z.v);
      const { cam } = this;
      r.drawShape(
        "disc",
        place(x + cam.x.v, 0, z + cam.z.v, f.r.v),
        colors.floor,
        { flat: {} },
      );
    }
    const now = Date.now();
    for (const { a, at } of placed) {
      const { ring } = a.spec;
      if (ring && !a.leaving && seen > 0) {
        const color = ring.tone === "heat" ? colors.hot : colors.ink;
        const y = a.lift.v + 0.004;
        if (ring.pulse) {
          const u = this.calm ? 0.3 : (now / 1800) % 1;
          const rad = 0.42 + u * 0.42;
          r.drawShape("disc", place(at.x, y, at.z, rad), color, {
            flat: {
              ring: { inner: 1 - 0.09 * (1 - u), progress: 1 },
              alpha: (1 - u) * seen,
            },
          });
          r.drawShape("disc", place(at.x, y, at.z, 0.42), color, {
            flat: { ring: { inner: 0.9, progress: 1 }, alpha: seen },
          });
        } else {
          r.drawShape("disc", place(at.x, y, at.z, 0.78), colors.shadow, {
            flat: { ring: { inner: 0.88, progress: 1 }, alpha: 0.6 * seen },
          });
          r.drawShape("disc", place(at.x, y + 0.002, at.z, 0.78), color, {
            flat: {
              ring: { inner: 0.88, progress: ring.progress },
              alpha: seen,
            },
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
    for (const { a, at } of placed)
      if (a.lift.v > 0.01) {
        const m = place(at.x, 0, at.z, 0.36, a.lift.v, 0.36);
        if (seen > 0) r.drawShape("cylinder", m, block, { shadowAt: 0 });
        r.drawShape("cylinder", m, block);
      }
    for (const pass of ["shadow", "body"] as const)
      for (const { a, w } of placed) {
        const shadowAt = pass === "shadow" ? a.lift.v : null;
        const { person } = a.spec;
        if (a.spec.ghost || (pass === "shadow" && seen === 0)) continue;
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
    const { handL, handR } = rig;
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
    if (prop === "pulley") {
      // Long enough that its end stays out of view from above too. Its shadow would only cross the floor.
      const up = shadowAt === null ? 3.2 : 1.2;
      box([mid[0], mid[1] + up / 2, mid[2]], [0.014, up, 0.014], steel);
    }
    heldWeights(prop, rig, load, (piece, local) => {
      // A portrait or a bodyweight lift never needs the equipment pack.
      if (!this.requestedIron && !ironPack()) {
        this.requestedIron = true;
        void loadIron().then(
          () => {
            if (this.renderer === r && this.actors.size) this.wake();
          },
          (error) => console.warn("[stage] using built-in weights:", error),
        );
      }
      r.drawEquipment(
        piece.kind === "handWeight" && this.room?.dark
          ? { ...piece, dark: true }
          : piece,
        multiply(new Float32Array(16), w, local),
        shadowAt,
      );
    });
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
      for (const [a, b] of bandPath(rig, person.figure)) {
        const diff = v3.sub(b, a);
        const along = v3.norm(diff);
        const side = v3.norm(v3.cross(along, [0, 0, 1]));
        const depth = v3.cross(side, along);
        const center = v3.scale(v3.add(a, b), 0.5);
        const black = load.band === "#1D1F21";
        const strip = (width: number, thickness: number, color: Rgb) =>
          put(
            "box",
            basis(
              v3.scale(side, width),
              diff,
              v3.scale(depth, thickness),
              center,
            ),
            color,
          );
        if (black) strip(0.043, 0.005, hex("#B6BDC7"));
        strip(
          black ? 0.021 : 0.03,
          0.007,
          black && this.room?.dark ? pad : hex(load.band ?? "#1F8A4C"),
        );
      }
  }
}

/** FNV-1a hash mapped to [0, 3) seconds so seeded captures start every figure in the same phase. */
export function deterministicClock(id: string, seed: string): number {
  const input = `${seed}:${id}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 0x1_0000_0000) * 3;
}

function readStageSeed(): string | null {
  const search =
    typeof window !== "undefined" ? window.location?.search : undefined;
  if (!search) return null;
  const seed = new URLSearchParams(search).get("seed")?.trim();
  return seed ? seed : null;
}

/** The people on screen. The director draws them. */
export const people = new StageEngine();
