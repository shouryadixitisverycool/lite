// The one 3D scene behind every screen. Screens say which objects exist and
// where; the stage springs each one from wherever it is now. An object that
// keeps its id from one screen to the next travels there, which is how the app
// does shared transitions. Free of React Native, so vitest runs it in Node.
import type { V3 } from "./math";
import {
  compose,
  type M4,
  multiply,
  rollX,
  type Spring,
  screenProjection,
  stepSpring,
} from "./math";
import { buildModel, type Model, modelKey } from "./models";
import type { DrawItem, GpuMesh, Renderer, ShadowItem } from "./renderer";

/** The eye sits this many layout pixels in front of the screen. */
export const EYE = 1150;

export interface Pose {
  pos: V3;
  rot: V3;
  /** Layout pixels per model unit. A 20 kg plate at 80 is 160 px across. */
  size: number;
  fade: number;
  /** Around the model's own X axis, for bars and dumbbells. */
  roll: number;
}

export interface NodeSpec extends Partial<Omit<Pose, "pos">> {
  id: string;
  model: Model;
  /** In layout pixels, or in the parent's model units when it has one. */
  pos: V3;
  parent?: string | undefined;
  /** Where it comes from when it's new. Missing fields match the target. */
  from?: Partial<Pose> | undefined;
  /** Where it goes when a screen stops asking for it. */
  exit?: Partial<Pose> | undefined;
  /** 0 to 1. Heavy things start slowly, land hard and don't bounce much. */
  heft?: number | undefined;
  tint?: V3 | null | undefined;
  tintAmount?: number | undefined;
  /** A soft shadow on the floor at this screen height, `w` px wide. */
  shadow?: { y: number; w: number; strength?: number } | undefined;
  /** Runs every frame while set, on top of the springs. Seconds since it started. */
  drive?:
    | ((t: number) => { pos?: V3; rot?: V3; roll?: number } | null)
    | undefined;
  /** Epoch ms when `drive` has settled for good, so the stage can stop drawing. */
  driveUntil?: number | undefined;
  /** Fires once, the moment a new object lands. */
  onSeat?: (() => void) | undefined;
}

interface Node {
  spec: NodeSpec;
  springs: Spring[];
  held: Partial<Pose> | null;
  leaving: boolean;
  seated: boolean;
  driveT: number;
  world: M4 | null;
}

const full = (s: NodeSpec): Pose => ({
  pos: s.pos,
  rot: s.rot ?? [0, 0, 0],
  size: s.size ?? 1,
  fade: s.fade ?? 1,
  roll: s.roll ?? 0,
});

const channels = (p: Pose): number[] => [
  ...p.pos,
  ...p.rot,
  p.size,
  p.fade,
  p.roll,
];

export interface Kick {
  pos?: V3;
  rot?: V3;
  roll?: number;
}

type FrameFn = (cb: (ms: number) => void) => number;

export class Stage {
  private nodes = new Map<string, Node>();
  private meshes = new Map<string, GpuMesh>();
  private renderer: Renderer | null = null;
  private present: () => void = () => {};
  private requested = false;
  private last = 0;
  private skip = false;
  /** When the last frame came in, drawn or skipped. */
  private beat = 0;
  private shown: readonly NodeSpec[] = [];
  private ground: V3 = [0.8, 0.8, 0.8];
  private dark = 0;
  width = 390;
  height = 844;
  /** Everything lands at once and nothing loops. */
  reduced = false;
  frames = 0;
  private scrolled = 0;
  private readonly raf: FrameFn;

  constructor(raf: FrameFn = (cb) => requestAnimationFrame(cb)) {
    this.raf = raf;
  }

  attach(renderer: Renderer, present: () => void): () => void {
    this.renderer = renderer;
    this.present = present;
    this.meshes.clear();
    this.wake();
    return () => {
      if (this.renderer !== renderer) return;
      this.renderer = null;
      this.meshes.clear();
    };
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

  /** The page moved: everything on the floor goes with it and fades as it leaves. */
  scroll(y: number): void {
    if (y === this.scrolled) return;
    this.scrolled = y;
    this.wake();
  }

  /** Replaces what's on stage. Objects with a known id move, new ones enter, missing ones leave. */
  set(specs: readonly NodeSpec[]): void {
    this.shown = specs;
    const wanted = new Set<string>();
    for (const spec of specs) {
      wanted.add(spec.id);
      const old = this.nodes.get(spec.id);
      if (old) {
        // A different parent means different coordinates, so it can't glide there.
        const moved = old.spec.parent !== spec.parent;
        if (old.leaving) old.seated = true;
        // A plate carried by hand lands too, the first time a screen gives it a seat.
        if (spec.onSeat && !old.spec.onSeat) old.seated = false;
        if (!spec.drive || !old.spec.drive) old.driveT = 0;
        old.spec = spec;
        old.leaving = false;
        this.aim(old);
        if (moved) this.snap(old);
        continue;
      }
      const target = full(spec);
      const start = channels({ ...target, ...spec.from });
      const end = channels(target);
      const node: Node = {
        spec,
        springs: end.map((to, i) => ({ x: start[i] as number, v: 0, to })),
        held: null,
        leaving: false,
        seated: !spec.from,
        driveT: 0,
        world: null,
      };
      this.nodes.set(spec.id, node);
      if (this.still) this.snap(node);
    }
    for (const [id, node] of this.nodes) {
      if (wanted.has(id)) continue;
      const parentStays =
        node.spec.parent === undefined || wanted.has(node.spec.parent);
      if (this.still || !parentStays) {
        // Its parent is leaving, so it goes along until the parent is gone.
        if (!this.still && this.nodes.has(node.spec.parent ?? ""))
          node.leaving = true;
        else this.nodes.delete(id);
        continue;
      }
      node.leaving = true;
      node.held = null;
      this.aim(node);
    }
    if (this.still) for (const n of this.nodes.values()) this.settle(n);
    this.wake();
  }

  /** Clears the floor, unless something else has been put on since. */
  clear(specs: readonly NodeSpec[]): void {
    if (this.shown === specs) this.set([]);
  }

  private get still() {
    return this.reduced || this.renderer === null;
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
    if (this.still) this.snap(node);
  }

  private snap(node: Node): void {
    for (const s of node.springs) {
      s.x = s.to;
      s.v = 0;
    }
  }

  private settle(node: Node): void {
    if (node.seated) return;
    node.seated = true;
    node.spec.onSeat?.();
  }

  /** A finger has it: follow these values closely instead of the screen's. */
  hold(id: string, pose: Partial<Pose>): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.held = { ...n.held, ...pose };
    this.aim(n);
    this.wake();
  }

  /** Let go. It springs back to where the screen wants it, keeping `kick` as speed. */
  release(id: string, kick?: Kick): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.held = null;
    this.aim(n);
    this.push(id, kick);
  }

  /** Shoves an object. Units per second. */
  push(id: string, kick?: Kick): void {
    const n = this.nodes.get(id);
    if (!n || this.still) return;
    kick?.pos?.forEach((v, i) => {
      (n.springs[i] as Spring).v += v;
    });
    kick?.rot?.forEach((v, i) => {
      (n.springs[3 + i] as Spring).v += v;
    });
    if (kick?.roll) (n.springs[8] as Spring).v += kick.roll;
    this.wake();
  }

  has(id: string): boolean {
    const n = this.nodes.get(id);
    return n !== undefined && !n.leaving;
  }

  /** Where an object is right now, for tests and for picking. */
  pose(id: string): Pose | null {
    const n = this.nodes.get(id);
    if (!n) return null;
    const x = (i: number) => (n.springs[i] as Spring).x;
    return {
      pos: [x(0), x(1), x(2)],
      rot: [x(3), x(4), x(5)],
      size: x(6),
      fade: x(7),
      roll: x(8),
    };
  }

  wake(): void {
    if (this.requested || !this.renderer) return;
    this.requested = true;
    this.raf(this.tick);
  }

  private tick = (ms: number): void => {
    this.requested = false;
    const gap = this.last === 0 ? 16 : ms - this.last;
    const fast = this.beat !== 0 && ms - this.beat < 12;
    this.beat = ms;
    // Only a loop is running (the rest plate): a 120 Hz screen draws it at 60 to save battery.
    if (this.skip) {
      this.skip = false;
      this.wake();
      return;
    }
    this.last = ms;
    const moving = this.advance(Math.min(0.05, Math.max(0.001, gap / 1000)));
    this.render();
    if (moving === "still") {
      this.last = 0;
      this.beat = 0;
      return;
    }
    this.skip = fast && moving === "loop";
    this.wake();
  };

  /** Steps every spring. Public so tests can drive time. */
  advance(dt: number): "moving" | "loop" | "still" {
    let moving = false;
    let looping = false;
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    for (const [id, node] of this.nodes) {
      const heft = node.spec.heft ?? 0.3;
      // What's leaving goes quickly, so it isn't in the way of the next screen.
      const k = node.held ? 900 : (290 - 170 * heft) * (node.leaving ? 2 : 1);
      const d = node.held ? 60 : 2 * Math.sqrt(k) * (0.62 + 0.16 * heft);
      let busy = false;
      node.springs.forEach((s, i) => {
        for (let j = 0; j < steps; j++) stepSpring(s, k, d, h);
        const scale = i < 3 && node.spec.parent === undefined ? 0.15 : 0.0015;
        if (Math.abs(s.to - s.x) < scale && Math.abs(s.v) < scale * 12) {
          s.x = s.to;
          s.v = 0;
        } else busy = true;
      });
      if (!node.seated && !node.leaving) {
        const [x, y, z] = node.springs as [Spring, Spring, Spring];
        const far = Math.hypot(x.to - x.x, y.to - y.x, z.to - z.x);
        if (far < (node.spec.parent === undefined ? 6 : 0.05))
          this.settle(node);
      }
      if (node.leaving && (!busy || (node.springs[7] as Spring).x < 0.01)) {
        this.nodes.delete(id);
        for (const [cid, c] of this.nodes)
          if (c.spec.parent === id) this.nodes.delete(cid);
        moving = true;
        continue;
      }
      const { drive, driveUntil = Number.POSITIVE_INFINITY } = node.spec;
      if (drive && !this.reduced && Date.now() < driveUntil) {
        node.driveT += dt;
        looping = true;
      }
      moving ||= busy;
    }
    return moving ? "moving" : looping ? "loop" : "still";
  }

  private worldOf(node: Node): M4 {
    if (node.world) return node.world;
    const x = (i: number) => (node.springs[i] as Spring).x;
    const extra = node.spec.drive?.(this.reduced ? 0 : node.driveT);
    const p = extra?.pos ?? [0, 0, 0];
    const r = extra?.rot ?? [0, 0, 0];
    const local = rollX(
      compose(
        [
          x(0) + p[0],
          x(1) + p[1] - (node.spec.parent === undefined ? this.scrolled : 0),
          x(2) + p[2],
        ],
        [x(3) + r[0], x(4) + r[1], x(5) + r[2]],
        Math.max(0.0001, x(6)),
      ),
      x(8) + (extra?.roll ?? 0),
    );
    const parent = node.spec.parent
      ? this.nodes.get(node.spec.parent)
      : undefined;
    node.world = parent ? multiply(this.worldOf(parent), local) : local;
    return node.world;
  }

  private fadeOf(node: Node): number {
    const own = Math.min(1, Math.max(0, (node.springs[7] as Spring).x));
    const parent = node.spec.parent
      ? this.nodes.get(node.spec.parent)
      : undefined;
    if (parent) return own * this.fadeOf(parent);
    return own * Math.min(1, Math.max(0, 1.5 - Math.abs(this.scrolled) / 260));
  }

  private render(): void {
    const { renderer } = this;
    if (!renderer) return;
    this.frames++;
    for (const n of this.nodes.values()) n.world = null;
    const items: DrawItem[] = [];
    const shadows: ShadowItem[] = [];
    for (const n of this.nodes.values()) {
      if (n.spec.parent && !this.nodes.has(n.spec.parent)) continue;
      const key = modelKey(n.spec.model);
      let mesh = this.meshes.get(key);
      if (!mesh) {
        mesh = renderer.upload(buildModel(n.spec.model));
        this.meshes.set(key, mesh);
      }
      const fade = this.fadeOf(n);
      items.push({
        mesh,
        model: this.worldOf(n),
        tint: n.spec.tint ?? null,
        tintAmount: n.spec.tint ? (n.spec.tintAmount ?? 1) : 0,
        fade,
      });
      const s = n.spec.shadow;
      if (s) {
        const px = (n.springs[0] as Spring).x;
        const py = (n.springs[1] as Spring).x;
        const floor = s.y - this.scrolled;
        const pz = (n.springs[2] as Spring).x;
        // Higher off the floor means wider and fainter.
        const lift = Math.min(1, Math.max(0, (s.y - py) / 500));
        const w = s.w * (0.5 + lift * 0.25);
        const m = compose([px, floor, pz], [0, 0, 0], 1);
        m[0] = w;
        m[10] = w * 0.42;
        shadows.push({
          model: m,
          strength:
            (s.strength ?? (this.dark ? 0.75 : 0.42)) * fade * (1 - lift * 0.5),
        });
      }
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
    this.present();
  }
}

export const stage = new Stage();
