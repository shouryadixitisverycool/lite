// The equipment. A screen says which objects exist and where, and the stage
// springs each one there from wherever it is now. An object keeps its place as
// long as it keeps its id. Free of React Native, so vitest runs it in Node.

import type { Layer } from "@/stage/director";
import type { V3 } from "./math";
import {
  compose,
  type M4,
  rollX,
  type Spring,
  screenProjection,
  stepSpring,
} from "./math";
import { buildModel, type Model, modelKey } from "./models";
import {
  type DrawItem,
  type GpuMesh,
  Renderer,
  type ShadowItem,
} from "./renderer";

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
  /** In layout pixels. */
  pos: V3;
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
  /** The moment a new object lands. For a haptic or sound only: without a GL view it may never come. */
  onSeat?: (() => void) | undefined;
}

/** Models kept on the GPU. More than fits on a stage, so walking the shelf back and forth builds nothing twice. */
export const KEPT = 64;

interface Node {
  spec: NodeSpec;
  springs: Spring[];
  held: Partial<Pose> | null;
  leaving: boolean;
  seated: boolean;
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

export class Stage implements Layer {
  private nodes = new Map<string, Node>();
  private meshes = new Map<string, GpuMesh>();
  private renderer: Pick<Renderer, "upload" | "draw"> | null = null;
  request: () => void = () => {};
  private awake = false;
  private last = 0;
  private ground: V3 = [0.8, 0.8, 0.8];
  private dark = 0;
  width = 390;
  height = 844;
  private still = false;

  /** "Remove animations": everything lands at once, also what is already on its way. */
  set reduced(on: boolean) {
    this.still = on;
    if (!on) return;
    for (const [id, node] of this.nodes) {
      if (node.leaving) this.nodes.delete(id);
      else this.land(node);
    }
    this.wake();
  }

  attach(gl: WebGL2RenderingContext): void {
    this.use(new Renderer(gl));
  }

  /** Split out so tests can hand in a renderer that draws nothing. */
  use(renderer: Pick<Renderer, "upload" | "draw">): void {
    this.renderer = renderer;
    this.meshes.clear();
    this.wake();
  }

  detach(): void {
    this.renderer = null;
    this.meshes.clear();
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

  /** Replaces what's on stage. Objects with a known id move, new ones enter, missing ones leave. Without `enter`, new ones are just there. */
  set(specs: readonly NodeSpec[], enter = true): void {
    const wanted = new Set<string>();
    for (const spec of specs) {
      wanted.add(spec.id);
      const old = this.nodes.get(spec.id);
      if (old) {
        if (old.leaving) old.seated = true;
        // A plate carried by hand lands too, the first time a screen gives it a seat.
        if (spec.onSeat && !old.spec.onSeat) old.seated = false;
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
      this.aim(node);
    }
    if (this.still) for (const n of this.nodes.values()) this.land(n);
    this.wake();
  }

  /** Empties the floor, for the next screen. */
  reset(): void {
    this.nodes.clear();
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
    if (!this.renderer) return;
    if (!this.awake) {
      this.awake = true;
      this.last = 0;
    }
    this.request();
  }

  step(now: number): { draw: boolean; again: boolean } {
    if (!this.awake) return { draw: false, again: false };
    const gap = this.last === 0 ? 16 : now - this.last;
    this.last = now;
    // On a slow phone things take bigger steps, and still get there in time.
    const state = this.advance(Math.min(0.25, Math.max(0.001, gap / 1000)));
    this.awake = state !== "still";
    return { draw: true, again: this.awake };
  }

  /** Steps every spring. Public so tests can drive time. */
  advance(dt: number): "moving" | "still" {
    let moving = false;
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

  private worldOf(node: Node): M4 {
    const x = (i: number) => (node.springs[i] as Spring).x;
    return rollX(
      compose([x(0), x(1), x(2)], [x(3), x(4), x(5)], Math.max(0.0001, x(6))),
      x(8),
    );
  }

  private fadeOf(node: Node): number {
    return Math.min(1, Math.max(0, (node.springs[7] as Spring).x));
  }

  paint(): void {
    const { renderer } = this;
    if (!renderer) return;
    const items: DrawItem[] = [];
    const shadows: ShadowItem[] = [];
    for (const n of this.nodes.values()) {
      const key = modelKey(n.spec.model);
      let mesh = this.meshes.get(key);
      mesh ??= renderer.upload(buildModel(n.spec.model));
      // Moved to the end, so the ones used longest ago come first.
      this.meshes.delete(key);
      this.meshes.set(key, mesh);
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
        const floor = s.y;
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
    for (const [key, mesh] of this.meshes) {
      if (this.meshes.size <= Math.max(KEPT, this.nodes.size)) break;
      mesh.free();
      this.meshes.delete(key);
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
