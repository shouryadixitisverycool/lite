// The equipment. A screen says which objects exist and where, and the stage
// springs each one there from wherever it is now. An object keeps its place as
// long as it keeps its id. Free of React Native, so vitest runs it in Node.

import type { Layer } from "@/stage/director";
import { type Hold, short, Turn, turnSeen, Watchers } from "../stage/turn";
import type { V3 } from "./math";
import {
  compose,
  type M4,
  multiply,
  type Spring,
  screenProjection,
  stepSpring,
} from "./math";
import { buildModel, type Model, modelKey } from "./models";
import { ironPack, loadIron } from "./pack";
import {
  type DrawItem,
  type GpuMesh,
  Renderer,
  type ShadowItem,
} from "./renderer";
import type { Slider } from "./slider";
import {
  anglesOf,
  FITS,
  type Fit,
  fitTurn,
  plain,
  type Turntable,
  type View,
  viewOf,
} from "./turntable";

/** The eye sits this many layout pixels in front of the screen. */
export const EYE = 1150;
/** How far below and above its start a finger can look at the equipment, in radians. */
const LOWEST = -0.8;
const HIGHEST = 1.2;
/** From this far below its start, in radians, a shadow is gone. There's no floor from there. */
const NO_FLOOR = 0.25;

export interface Pose {
  pos: V3;
  rot: V3;
  /** Layout pixels per model unit. A 20 kg plate at 80 is 160 px across. */
  size: number;
  fade: number;
}

/** A place on something that slides, like a weight on the shelf. */
export interface Track {
  slider: Slider;
  index: number;
  /**
   * Where it is, `d` places from the front. Null when that's out of view.
   * `shadow` is how much of its shadow shows, and `turn` how much of a turn by
   * hand it follows, around its own middle.
   */
  at: (d: number) => (Pose & { shadow: number; turn?: number }) | null;
}

export interface NodeSpec extends Partial<Omit<Pose, "pos">> {
  id: string;
  model: Model;
  /** In layout pixels. */
  pos: V3;
  /** It stands on this, so a finger can turn it. */
  turntable?: Turntable | undefined;
  /** It rides on this. Its own pose is then added to the one from here. */
  track?: Track | undefined;
  /** Where it comes from when it's new. Missing fields match the target. */
  from?: Partial<Pose> | undefined;
  /** Where it goes when a screen stops asking for it. */
  exit?: Partial<Pose> | undefined;
  /** Its exit is a place on the screen, like the tray, and doesn't turn with the turntable. */
  exitsOff?: boolean | undefined;
  /** 0 to 1. Heavy things start slowly, land hard and don't bounce much. */
  heft?: number | undefined;
  tint?: V3 | null | undefined;
  tintAmount?: number | undefined;
  /** A soft shadow on the floor at this screen height, `w` px wide. */
  shadow?: { y: number; w: number; strength?: number } | undefined;
  /** The moment a new object lands. For a haptic or sound only: without a GL view it may never come. */
  onSeat?: (() => void) | undefined;
}

/** Models kept on the GPU. More than fits on a stage, so walking the shelf back and forth builds nothing twice. */
export const KEPT = 64;
/** Building a model takes a phone several milliseconds, so past this many a frame leaves the rest to the next. */
const BUILD_MS = 6;

interface Node {
  spec: NodeSpec;
  springs: Spring[];
  held: Partial<Pose> | null;
  leaving: boolean;
  seated: boolean;
  /** Its springs are in turned space, on the turntable. A plate in your hand or on its way out isn't. */
  onTable: boolean;
}

const full = (s: NodeSpec): Pose => ({
  pos: s.pos,
  rot: s.rot ?? [0, 0, 0],
  size: s.size ?? 1,
  fade: s.fade ?? 1,
});

const channels = (p: Pose): number[] => [...p.pos, ...p.rot, p.size, p.fade];

export class Stage implements Layer {
  private nodes = new Map<string, Node>();
  private meshes = new Map<string, GpuMesh>();
  private stale = new Set<string>();
  private needsPack = false;
  private renderer: Pick<Renderer, "upload" | "draw"> | null = null;
  request: () => void = () => {};
  private awake = false;
  private last = 0;
  private ground: V3 = [0.8, 0.8, 0.8];
  private dark = 0;
  width = 390;
  height = 844;
  private still = false;
  /** How far a finger has turned the equipment. */
  readonly turn = new Turn(
    () => {
      this.wake();
      this.watchers.tell();
    },
    () => this.watchers.tell(),
  );
  private readonly watchers = new Watchers();
  private table: Turntable | null = null;
  /** What's left of the last table's place, so a load that needs another size doesn't jump on a turned stage. */
  private slack: Spring[] = [];
  private fits = new WeakMap<Turntable, { angle: string; fit: Fit }>();

  /** "Remove animations": everything lands at once, also what is already on its way. */
  set reduced(on: boolean) {
    this.still = on;
    if (!on) return;
    for (const [id, node] of this.nodes) {
      if (node.leaving) this.nodes.delete(id);
      else this.land(node);
      node.spec.track?.slider.land();
    }
    this.slack = [];
    this.wake();
  }

  constructor() {
    this.turn.limit(LOWEST, HIGHEST);
  }

  attach(gl: WebGL2RenderingContext): void {
    this.use(new Renderer(gl));
    this.needsPack = true;
    this.ensurePack();
  }

  /** A StageBox also mounts this layer for portraits and bodyweight lifts. */
  private ensurePack() {
    const renderer = this.renderer;
    if (!this.needsPack || !renderer || !this.nodes.size) return;
    this.needsPack = false;
    if (ironPack()) return;
    void loadIron().then(
      () => {
        if (this.renderer !== renderer) return;
        // Replace provisional meshes within the usual per-frame budget. Keep
        // drawing each old mesh up to the frame its replacement is ready.
        this.stale = new Set(this.meshes.keys());
        this.wake();
      },
      (error) => console.warn("[iron] using built-in equipment:", error),
    );
  }

  /** Split out so tests can hand in a renderer that draws nothing. */
  use(renderer: Pick<Renderer, "upload" | "draw">): void {
    this.renderer = renderer;
    this.needsPack = false;
    this.meshes.clear();
    this.stale.clear();
    this.wake();
  }

  detach(): void {
    this.renderer = null;
    this.meshes.clear();
    this.stale.clear();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.wake();
  }

  theme(dark: boolean, ground: string): void {
    const n = Number.parseInt(ground.slice(1), 16);
    this.ground = [
      ((n >> 16) & 255) / 255,
      ((n >> 8) & 255) / 255,
      (n & 255) / 255,
    ];
    this.dark = dark ? 1 : 0;
    this.wake();
  }

  /** For a finger, or a button that does the same. */
  readonly turning: Hold = {
    by: (round, up) => this.turn.by(round, up),
    let: (round, up) => this.turn.let(round, up),
    stop: () => this.turn.stop(),
    home: () => this.turn.home(),
    seen: () => turnSeen(this.turn.to.yaw, this.turn.to.tilt),
    watch: this.watchers.add,
  };

  private fitOf(t: Turntable): Fit {
    const { yaw, tilt } = this.turn;
    const angle = `${yaw} ${tilt}`;
    const known = this.fits.get(t);
    if (known?.angle === angle) return known.fit;
    const fit = fitTurn(t, short(yaw), tilt, EYE);
    this.fits.set(t, { angle, fit });
    return fit;
  }

  /** Pivot, shift and size of the table, with what's left of the last one. */
  private placeOf(t: Turntable) {
    const fit = this.fitOf(t);
    const left = (i: number) => this.slack[i]?.x ?? 0;
    return {
      pivot: [
        t.pivot[0] + left(0),
        t.pivot[1] + left(1),
        t.pivot[2] + left(2),
      ] as V3,
      fit: {
        x: fit.x + left(3),
        y: fit.y + left(4),
        scale: fit.scale * Math.exp(left(5)),
      },
    };
  }

  /** How the turntable stands now. Places from the scene go through it to where you see them, and back. */
  view(): View {
    const { table, turn } = this;
    if (!table || turn.still) return plain;
    const { pivot, fit } = this.placeOf(table);
    return viewOf(pivot, turn.yaw, turn.tilt, fit);
  }

  /** Another load can need another size. */
  private setTable(next: Turntable | null) {
    const old = this.table;
    if (old && next && old.subject !== next.subject) this.turn.home();
    const numbers = (t: Turntable) => {
      const { pivot, fit } = this.placeOf(t);
      return [...pivot, fit.x, fit.y, Math.log(fit.scale)];
    };
    const before =
      old && next && old !== next && !this.turn.still && !this.still
        ? numbers(old)
        : null;
    this.table = next;
    if (!next || this.turn.still || this.still) this.slack = [];
    if (before && next) {
      this.slack = [];
      const after = numbers(next);
      this.slack = before.map((x, i) => ({
        x: x - (after[i] as number),
        v: 0,
        to: 0,
      }));
    }
  }

  /** Puts a node on the turntable or takes it off, without moving it on the screen. */
  private move(node: Node, onTable: boolean, view: View) {
    // The shelf turns its own by how far they're off it.
    if (node.spec.track || node.onTable === onTable) return;
    node.onTable = onTable;
    if (view === plain) return;
    // Where a finger carried it was a place on the screen, and now it has its seat.
    if (onTable) node.held = null;
    const x = (i: number) => (node.springs[i] as Spring).x;
    const pos: V3 = [x(0), x(1), x(2)];
    const now = compose([0, 0, 0], [x(3), x(4), x(5)], 1);
    const like = full(node.spec);
    const exit = node.leaving ? node.spec.exit : undefined;
    let m = view.matrix.map((v) => v / view.scale);
    m.set([0, 0, 0, 1], 12);
    if (onTable)
      m = new Float32Array([
        m[0],
        m[4],
        m[8],
        0,
        m[1],
        m[5],
        m[9],
        0,
        m[2],
        m[6],
        m[10],
        0,
        0,
        0,
        0,
        1,
      ] as number[]);
    const next = channels({
      pos: onTable ? view.unturned(pos) : view.turned(pos),
      rot: anglesOf(multiply(m, now), exit?.rot ?? like.rot),
      size: onTable ? x(6) / view.scale : x(6) * view.scale,
      fade: x(7),
    });
    node.springs.forEach((s, i) => {
      s.x = next[i] as number;
      s.v = 0;
    });
  }

  /** Replaces what's on stage. Objects with a known id move, new ones enter, missing ones leave. Without `enter`, new ones are just there. */
  set(specs: readonly NodeSpec[], enter = true): void {
    const view = this.view();
    this.setTable(specs.find((s) => s.turntable)?.turntable ?? null);
    const wanted = new Set<string>();
    for (const spec of specs) {
      wanted.add(spec.id);
      const old = this.nodes.get(spec.id);
      if (old) {
        if (old.leaving) old.seated = true;
        // A plate carried by hand lands too, the first time a screen gives it a seat.
        if (spec.onSeat && !old.spec.onSeat) old.seated = false;
        // A finger still has it until it lets go.
        this.move(old, spec.turntable !== undefined, view);
        old.spec = spec;
        old.leaving = false;
        this.aim(old);
        continue;
      }
      const target = full(spec);
      const start = channels(enter ? { ...target, ...spec.from } : target);
      const end = channels(target);
      const node: Node = {
        spec,
        springs: end.map((to, i) => ({ x: start[i] as number, v: 0, to })),
        held: null,
        leaving: false,
        seated: !enter || !spec.from,
        onTable: spec.turntable !== undefined,
      };
      this.nodes.set(spec.id, node);
    }
    for (const [id, node] of this.nodes) {
      if (wanted.has(id)) continue;
      if (this.still || !this.renderer) {
        this.nodes.delete(id);
        continue;
      }
      node.leaving = true;
      node.held = null;
      // The rest goes the way it's turned, so nothing swings round on its way out.
      if (node.spec.exitsOff || !this.table) this.move(node, false, view);
      this.aim(node);
    }
    if (this.still) for (const n of this.nodes.values()) this.land(n);
    this.ensurePack();
    this.wake();
  }

  /** Every slider that something on stage rides on. */
  private sliders(): Set<Slider> {
    const all = new Set<Slider>();
    for (const { spec } of this.nodes.values())
      if (spec.track) all.add(spec.track.slider);
    return all;
  }

  /** Empties the floor, for the next screen. */
  reset(): void {
    this.nodes.clear();
    this.turn.forget();
    this.table = null;
    this.slack = [];
    this.watchers.tell();
  }

  private aim(node: Node): void {
    const base = full(node.spec);
    const t = channels(
      node.leaving
        ? { ...base, fade: 0, ...node.spec.exit }
        : { ...base, ...node.held },
    );
    node.springs.forEach((s, i) => {
      s.to = t[i] as number;
    });
  }

  private land(node: Node): void {
    for (const s of node.springs) {
      s.x = s.to;
      s.v = 0;
    }
    this.settle(node);
  }

  private settle(node: Node): void {
    // In your hand it hasn't landed yet.
    if (node.seated || node.held) return;
    node.seated = true;
    const { onSeat } = node.spec;
    // Outside the frame, so a mistake in a screen isn't taken for broken 3D.
    if (onSeat) queueMicrotask(onSeat);
  }

  /** A finger has it: follow these values closely instead of the screen's. */
  hold(id: string, pose: Partial<Pose>): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.held = { ...n.held, ...pose };
    this.aim(n);
    if (this.still) this.land(n);
    this.wake();
  }

  /** Let go. It springs back to where the screen wants it. */
  release(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.held = null;
    this.aim(n);
    if (this.still) this.land(n);
    this.wake();
  }

  has(id: string): boolean {
    const n = this.nodes.get(id);
    return n !== undefined && !n.leaving;
  }

  /** Where an object is right now, for tests and for picking. Null when it isn't there or its track has it out of view. */
  pose(id: string): Pose | null {
    const n = this.nodes.get(id);
    return n ? this.poseOf(n) : null;
  }

  private poseOf(n: Node): (Pose & { shadow: number; turn?: number }) | null {
    const x = (i: number) => (n.springs[i] as Spring).x;
    const own: Pose = {
      pos: [x(0), x(1), x(2)],
      rot: [x(3), x(4), x(5)],
      size: x(6),
      fade: x(7),
    };
    const { track } = n.spec;
    if (!track) return { ...own, shadow: 1 };
    const on = track.at(track.index - track.slider.x);
    if (!on) return null;
    const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    return {
      pos: add(on.pos, own.pos),
      rot: add(on.rot, own.rot),
      size: on.size * own.size,
      fade: on.fade * own.fade,
      shadow: on.shadow,
      turn: on.turn ?? 0,
    };
  }

  wake(): void {
    if (!this.renderer) {
      // Nothing draws, so nothing would ever move them.
      for (const s of this.sliders()) s.land();
      this.turn.step(0, true);
      return;
    }
    if (!this.awake) {
      this.awake = true;
      this.last = 0;
    }
    this.request();
  }

  step(now: number): { draw: boolean; again: boolean } {
    if (!this.awake) {
      // Nothing moves, so there's time to build what comes into view next.
      const next = this.unbuilt();
      if (next) this.build(next);
      return { draw: false, again: next !== null };
    }
    const gap = this.last === 0 ? 16 : now - this.last;
    this.last = now;
    // On a slow phone things take bigger steps, and still get there in time.
    const state = this.advance(Math.min(0.25, Math.max(0.001, gap / 1000)));
    this.awake = state !== "still";
    return { draw: true, again: this.awake || this.unbuilt() !== null };
  }

  /** What still needs a model, the nearest to the front first. */
  private unbuilt(inView = false): Model | null {
    let best: Model | null = null;
    let nearest = Number.POSITIVE_INFINITY;
    for (const n of this.nodes.values()) {
      const { spec } = n;
      const { track } = spec;
      const d = track ? Math.abs(track.index - track.slider.x) : 0;
      if (d >= nearest) continue;
      const key = modelKey(spec.model);
      if (this.meshes.has(key) && !this.stale.has(key)) continue;
      if (inView && !this.poseOf(n)) continue;
      best = spec.model;
      nearest = d;
    }
    return best;
  }

  /** The last frame ran out of time for some of its models. */
  private late = false;

  private build(model: Model): GpuMesh | null {
    const mesh = this.renderer?.upload(buildModel(model)) ?? null;
    if (mesh) {
      const key = modelKey(model);
      if (this.stale.delete(key)) this.meshes.get(key)?.free();
      this.meshes.set(key, mesh);
    }
    return mesh;
  }

  /** Steps every spring. Public so tests can drive time. */
  advance(dt: number): "moving" | "still" {
    let moving = false;
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    for (const s of this.sliders()) {
      if (this.still) s.land();
      else if (s.step(dt)) moving = true;
    }
    if (this.turn.step(dt, this.still)) moving = true;
    if (this.slack.length > 0) {
      let left = 0;
      for (const s of this.slack) {
        s.x *= Math.exp(-dt * 10);
        left = Math.max(left, Math.abs(s.x));
      }
      if (left < 0.002) this.slack = [];
      moving = true;
    }
    for (const [id, node] of this.nodes) {
      const heft = node.spec.heft ?? 0.3;
      // What's leaving goes quickly, so it isn't in the way of the next screen.
      const k = node.held ? 900 : (290 - 170 * heft) * (node.leaving ? 2 : 1);
      const d = node.held ? 60 : 2 * Math.sqrt(k) * (0.62 + 0.16 * heft);
      let busy = false;
      node.springs.forEach((s, i) => {
        if (s.x === s.to && s.v === 0) return;
        for (let j = 0; j < steps; j++) stepSpring(s, k, d, h);
        const scale = i < 3 ? 0.15 : 0.0015;
        if (Math.abs(s.to - s.x) < scale && Math.abs(s.v) < scale * 12) {
          s.x = s.to;
          s.v = 0;
        } else busy = true;
      });
      if (!node.seated && !node.leaving) {
        const [x, y, z] = node.springs as [Spring, Spring, Spring];
        const far = Math.hypot(x.to - x.x, y.to - y.x, z.to - z.x);
        if (far < 6) this.settle(node);
      }
      if (node.leaving && (!busy || (node.springs[7] as Spring).x < 0.01)) {
        this.nodes.delete(id);
        moving = true;
        continue;
      }
      moving ||= busy;
    }
    return moving ? "moving" : "still";
  }

  whole(): boolean {
    return !this.late;
  }

  private worldOf({ pos, rot, size }: Pose): M4 {
    return compose(pos, rot, Math.max(0.0001, size));
  }

  /** What a turn by hand does to a node. Something from the shelf turns around its own middle. */
  private turnOf(n: Node, pose: Pose & { turn?: number }, view: View): View {
    const { turntable, track } = n.spec;
    if (!turntable || !n.onTable || view === plain) return plain;
    if (!track) {
      if (turntable === this.table) return view;
      const { yaw, tilt } = this.turn;
      return viewOf(turntable.pivot, yaw, tilt, this.fitOf(turntable));
    }
    const part = pose.turn ?? 0;
    if (part === 0) return plain;
    const fit = this.fitOf(turntable);
    const mix = (a: number, b: number) => a + (b - a) * part;
    return viewOf(
      pose.pos,
      short(this.turn.yaw) * part,
      this.turn.tilt * part,
      {
        x: mix(FITS.x, fit.x),
        y: mix(FITS.y, fit.y),
        scale: mix(FITS.scale, fit.scale),
      },
    );
  }

  paint(): void {
    const { renderer } = this;
    this.late = false;
    if (!renderer) return;
    const items: DrawItem[] = [];
    const shadows: ShadowItem[] = [];
    const view = this.view();
    const floor = Math.max(0, Math.min(1, 1 + this.turn.tilt / NO_FLOOR));
    const start = performance.now();
    // At least one a frame, so everything gets there.
    let next = this.unbuilt(true);
    while (next) {
      next = this.build(next) && this.unbuilt(true);
      if (performance.now() - start > BUILD_MS) {
        this.late = next !== null;
        break;
      }
    }
    for (const n of this.nodes.values()) {
      const pose = this.poseOf(n);
      if (!pose) continue;
      const key = modelKey(n.spec.model);
      const mesh = this.meshes.get(key);
      if (!mesh) continue;
      // Moved to the end, so the ones used longest ago come first.
      this.meshes.delete(key);
      this.meshes.set(key, mesh);
      const fade = Math.min(1, Math.max(0, pose.fade));
      const turned = this.turnOf(n, pose, view);
      const onStage = (m: M4) =>
        turned === plain ? m : multiply(turned.matrix, m);
      items.push({
        mesh,
        model: onStage(this.worldOf(pose)),
        tint: n.spec.tint ?? null,
        tintAmount: n.spec.tint ? (n.spec.tintAmount ?? 1) : 0,
        fade,
      });
      const s = n.spec.shadow;
      const shown = pose.shadow * (turned === plain ? 1 : floor);
      if (s && shown > 0) {
        const [px, py, pz] = pose.pos;
        // Higher off the floor means wider and fainter.
        const lift = Math.min(1, Math.max(0, (s.y - py) / 500));
        const w = s.w * (0.5 + lift * 0.25);
        const m = compose([px, s.y, pz], [0, 0, 0], 1);
        m[0] = w;
        m[10] = w * 0.42;
        shadows.push({
          model: onStage(m),
          strength:
            (s.strength ?? (this.dark ? 0.75 : 0.42)) *
            fade *
            shown *
            (1 - lift * 0.5),
        });
      }
    }
    // The next frame draws the ones that had to wait.
    if (next) this.wake();
    for (const [key, mesh] of this.meshes) {
      if (this.meshes.size <= Math.max(KEPT, this.nodes.size)) break;
      mesh.free();
      this.meshes.delete(key);
      this.stale.delete(key);
    }
    // Solid things first, so what fades blends over them.
    items.sort((a, b) => b.fade - a.fade);
    renderer.draw({
      viewProj: screenProjection(this.width, this.height, EYE),
      eye: [this.width / 2, this.height / 2, EYE],
      dark: this.dark,
      ground: this.ground,
      shadows,
      items,
    });
  }
}

export const stage = new Stage();
