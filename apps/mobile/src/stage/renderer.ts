// Draws bodies, their shadows, the floor and a few plain shapes with one small
// WebGL 2 program each. No 3D library: a figure is a single draw call.
import { buildModel, type HeldModel, modelKey } from "../iron/models";
import { ironPack } from "../iron/pack";
import { type GpuMesh, uploadMesh } from "../iron/renderer";
import {
  BONES,
  corners,
  type FaceLook,
  type Figure,
  figureMesh,
  getBodyBinary,
  HAIR_PARTS,
  type HeadShape,
  NO_WARP,
  PAINT,
  STRIDE,
  unpack,
  unpackVertices,
  WARP,
} from "./body";
import type { Mat4, Rgb, Vec3 } from "./math";
import type { Person } from "./people";

type GL = WebGL2RenderingContext;

const FIGURE_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 aPos;
layout(location=1) in vec2 aNor;
layout(location=2) in vec4 aBones;
layout(location=3) in vec4 aWeights;
layout(location=4) in vec2 aPart; // muscle (+32 on the right), zone
layout(location=5) in vec3 aArea; // hill over the muscle, distance to its edge, shade
uniform mat4 uVP;
uniform vec4 uBones[${BONES * 3}];
uniform vec4 uHeat[18]; // heat left, right, pump left, right
uniform float uSelect;
uniform vec3 uZones[5];
uniform vec3 uThroat;
uniform vec4 uShadow; // light xz slope, floor height, on
uniform float uFaced;
out vec3 vRest;
flat out float vFace; // on skin of a head that has a face
out vec3 vNor;
out vec3 vPos;
out vec3 vArea;
flat out vec3 vColor;
flat out vec3 vMuscle; // heat, picked, is a muscle
${WARP}
void main() {
  int part = int(aPart.x + 0.5);
  int m = part & 31;
  vec4 heat = uHeat[m];
  bool right = part > 31;
  // Normals are stored as a point on an unfolded octahedron.
  vec3 q = vec3(aNor, 1.0 - abs(aNor.x) - abs(aNor.y));
  float fold = max(-q.z, 0.0);
  q.xy += vec2(q.x >= 0.0 ? -fold : fold, q.y >= 0.0 ? -fold : fold);
  q = normalize(q);
  // A worked muscle fills out from its middle. Nothing ever shrinks below rest.
  float pump = right ? heat.w : heat.z;
  vec3 rest = aPos / 16000.0;
  vRest = rest;
  vFace = uFaced * step(1.5, rest.y) * (1.0 - step(0.5, aPart.y));
  if (vFace > 0.5) {
    vec3 moved = warp(rest);
    q = warpNormal(rest, moved, q);
    rest = moved;
  }
  vec4 p = vec4(rest + q * (pump * sqrt(aArea.x) * 0.022), 1.0);
  ivec4 b = ivec4(aBones + 0.5) * 3;
  vec4 r0 = uBones[b.x] * aWeights.x + uBones[b.y] * aWeights.y + uBones[b.z] * aWeights.z + uBones[b.w] * aWeights.w;
  vec4 r1 = uBones[b.x + 1] * aWeights.x + uBones[b.y + 1] * aWeights.y + uBones[b.z + 1] * aWeights.z + uBones[b.w + 1] * aWeights.w;
  vec4 r2 = uBones[b.x + 2] * aWeights.x + uBones[b.y + 2] * aWeights.y + uBones[b.z + 2] * aWeights.z + uBones[b.w + 2] * aWeights.w;
  vec3 world = vec3(dot(r0, p), dot(r1, p), dot(r2, p));
  vNor = vec3(dot(r0.xyz, q), dot(r1.xyz, q), dot(r2.xyz, q));
  if (uShadow.w > 0.5) {
    float h = max(0.0, world.y - uShadow.z);
    world = vec3(world.x + uShadow.x * h, uShadow.z + 0.002, world.z + uShadow.y * h);
  }
  vPos = world;
  vArea = aArea;
  vColor = uZones[int(aPart.y + 0.5)];
  // The neck, which a headscarf covers.
  if (aPart.y < 0.5 && rest.y > 1.36 && rest.y < 1.55 && abs(rest.x) < 0.15) vColor = uThroat;
  vMuscle = vec3(right ? heat.y : heat.x, abs(float(m) - uSelect) < 0.5 ? 1.0 : 0.0, m < 17 ? 1.0 : 0.0);
  gl_Position = uVP * vec4(world, 1.0);
}`;

/** Light and ghosts, the same for bodies and things. */
const LIGHT = `
const vec3 KEY = vec3(-0.394, 0.744, 0.543);
vec3 light(vec3 c, vec3 n, vec3 v, float open, vec3 wall) {
  float d = dot(n, KEY) * 0.5 + 0.5;
  d *= d;
  vec3 shade = mix(vec3(0.34), wall, 0.28);
  vec3 lit = c * mix(shade, vec3(1.12), smoothstep(0.05, 0.8, d)) * mix(0.45, 1.0, open);
  float rim = pow(1.0 - max(0.0, dot(n, v)), 3.0);
  lit += (wall * 0.35 + 0.08) * rim * (0.35 + 0.65 * d) * open;
  return lit + 0.07 * pow(max(0.0, dot(n, normalize(KEY + v))), 22.0) * open;
}
vec4 ghost(vec3 n, vec3 v, vec3 wall, vec3 ink) {
  // Not here yet: only the outline, hatched.
  float edge = 1.0 - max(0.0, dot(n, v));
  float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 13.0));
  if (edge < 0.62 && hatch < 0.5) discard;
  return vec4(mix(wall, ink, edge < 0.62 ? 0.16 : 0.75), 1.0);
}`;

const FIGURE_FS = `#version 300 es
precision highp float;
in vec3 vNor;
in vec3 vPos;
in vec3 vArea;
flat in vec3 vColor;
flat in vec3 vMuscle;
in vec3 vRest;
flat in float vFace;
uniform vec3 uWall;
uniform vec3 uHot;
uniform vec3 uHotter;
uniform vec3 uInk;
uniform vec3 uEye;
uniform vec4 uShadow;
uniform vec3 uShadowColor;
uniform float uGhost;
uniform float uMap;
out vec4 color;
${LIGHT}
${PAINT}
void main() {
  // Taken here, since a derivative inside a branch is undefined.
  vec2 dx = dFdx(vRest.xy);
  vec2 dy = dFdy(vRest.xy);
  if (uShadow.w > 0.5) { color = vec4(uShadowColor, 1.0); return; }
  vec3 n = normalize(vNor);
  vec3 v = normalize(uEye - vPos);
  if (uGhost > 1.5) { color = vec4(0.0); return; }
  if (uGhost > 0.5) { color = ghost(n, v, uWall, uInk); return; }
  float h = clamp(vMuscle.x, 0.0, 1.0);
  // Work fills a muscle from its middle outward until all of it glows. How much
  // is a size, so it reads without colour.
  float out_ = 1.0 - sqrt(max(vArea.x, 0.0));
  float px = fwidth(out_) + 0.001;
  float fill = mix(0.5, 1.02, h);
  // Millimetres to the edge of the muscle. Neighbours keep a thin gap.
  float mm = vArea.y * 31.875;
  float mx = fwidth(mm) + 0.001;
  float gap = max(1.1, mx * 0.55);
  float in_ = (1.0 - smoothstep(fill - px, fill + px, out_)) * smoothstep(gap - mx * 0.5, gap + mx * 0.5, mm) * step(0.02, h) * vMuscle.z;
  vec3 c = mix(vColor, uHot, in_);
  float core = (h - 0.3) * 0.8;
  c = mix(c, uHotter, in_ * (1.0 - smoothstep(core - 0.3, core + 0.25, out_)) * step(0.05, core));
  if (vFace > 0.5 && vRest.y > 1.54 && vRest.z > 0.03) c = paint(c, vRest, dx, dy);
  vec3 lit = light(c, n, v, vArea.z, uWall);
  // Where you can touch, drawn faintly round every muscle.
  float line = (1.0 - smoothstep(gap, gap + mx, mm)) * vMuscle.z;
  lit = mix(lit, uInk, line * 0.3 * uMap);
  // The muscle under your finger gets a hard line all round.
  float ring = (1.0 - smoothstep(gap * 2.4, gap * 2.4 + mx, mm)) * vMuscle.y;
  color = vec4(mix(lit, uInk, ring), 1.0);
}`;

const SHAPE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
layout(location=2) in vec3 aFinish;
uniform bool uEquipment;
out vec3 vFinish;
uniform mat4 uVP;
uniform mat4 uModel;
uniform vec4 uShadow;
out vec3 vNor;
out vec3 vPos;
out vec2 vLocal;
uniform float uFaced;
${WARP}
void main() {
  vec3 at = uFaced > 0.5 ? warp(aPos) : aPos;
  vec4 w = uModel * vec4(at, 1.0);
  vec3 world = w.xyz;
  if (uShadow.w > 0.5) {
    float h = max(0.0, world.y - uShadow.z);
    world = vec3(world.x + uShadow.x * h, uShadow.z + 0.002, world.z + uShadow.y * h);
  }
  vNor = mat3(uModel) * (uFaced > 0.5 ? warpNormal(aPos, at, aNor) : aNor);
  vFinish = vec3(0.0);
  if (uEquipment) {
    // Sleeve length and plate thickness can change without scaling the bore.
    vNor = transpose(inverse(mat3(uModel))) * aNor;
    vFinish = pow(aFinish, vec3(1.0 / 2.2));
  }
  vPos = world;
  vLocal = aPos.xz;
  gl_Position = uVP * vec4(world, 1.0);
}`;

const SHAPE_FS = `#version 300 es
precision highp float;
in vec3 vNor;
in vec3 vPos;
in vec2 vLocal;
in vec3 vFinish;
uniform bool uEquipment;
uniform vec3 uColor;
uniform vec3 uWall;
uniform vec3 uEye;
uniform vec4 uShadow;
uniform vec3 uShadowColor;
uniform vec4 uFlat; // kind (0 lit, 1 disc, 2 ring), inner radius, progress, alpha
uniform float uGhost;
uniform vec3 uInk;
out vec4 color;
${LIGHT}
void main() {
  if (uShadow.w > 0.5) { color = vec4(uShadowColor, 1.0); return; }
  if (uFlat.x > 0.5) {
    float r = length(vLocal);
    float aa = fwidth(r);
    float a = 1.0 - smoothstep(1.0 - aa * 1.5, 1.0, r);
    if (uFlat.x > 1.5) {
      a *= smoothstep(uFlat.y, uFlat.y + aa * 1.5, r);
      // Clockwise from the back, like a clock seen from the front.
      float turn = fract(atan(vLocal.x, -vLocal.y) / 6.2831853 + 1.0);
      a *= step(turn, uFlat.z);
    }
    color = vec4(uColor, a * uFlat.w);
    return;
  }
  vec3 n = normalize(vNor);
  vec3 v = normalize(uEye - vPos);
  if (uGhost > 1.5) { color = vec4(0.0); return; }
  if (uGhost > 0.5) { color = ghost(n, v, uWall, uInk); return; }
  if (uEquipment && dot(n,v) < 0.0) n = -n;
  color = vec4(light(uEquipment ? vFinish : uColor, n, v, 1.0, uWall), 1.0);
}`;

/** Asks for a program without waiting for it. On a phone it's made on another thread. */
function program(gl: GL, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram() as WebGLProgram;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type) as WebGLShader;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  return p;
}

/** Waits for a program, and throws if this GPU can't make it. */
function check(gl: GL, p: WebGLProgram): void {
  // No answer at all means the context is gone. A new one is on its way, so
  // only a real "no" is an error.
  if (gl.getProgramParameter(p, gl.LINK_STATUS) !== false) return;
  const why = (gl.getAttachedShaders(p) ?? [])
    .map((s) => gl.getShaderInfoLog(s))
    .filter(Boolean);
  throw new Error(why.join("\n") || gl.getProgramInfoLog(p) || "shader");
}

/** 0 a real body, 1 its hatched outline, 2 only its depth. */
export type GhostPass = 0 | 1 | 2;
export type ShapeName =
  "disc" | "cylinder" | "box" | HeadShape | `${HeadShape} hat`;

interface Shape {
  vao: WebGLVertexArrayObject;
  /** Bytes before the first index. */
  from: number;
  count: number;
}

/** Position and normal per vertex, six floats, plus triangles. */
type Soup = { data: number[]; index: number[] };

function sphereish(
  point: (u: number, v: number) => Vec3,
  nu = 28,
  nv = 20,
): Soup {
  const data: number[] = [];
  const index: number[] = [];
  const e = 0.004;
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const u = i / nu;
      const v = j / nv;
      const p = point(u, v);
      const a = point(u + e, v);
      const a0 = point(u - e, v);
      const b = point(u, Math.min(1, v + e));
      const b0 = point(u, Math.max(0, v - e));
      const du: Vec3 = [a[0] - a0[0], a[1] - a0[1], a[2] - a0[2]];
      const dv: Vec3 = [b[0] - b0[0], b[1] - b0[1], b[2] - b0[2]];
      let n: Vec3 = [
        du[2] * dv[1] - du[1] * dv[2],
        du[0] * dv[2] - du[2] * dv[0],
        du[1] * dv[0] - du[0] * dv[1],
      ];
      const l = Math.hypot(...n);
      // The poles have no sideways, so they point up and down.
      n = l < 1e-9 ? [0, v < 0.5 ? 1 : -1, 0] : [n[0] / l, n[1] / l, n[2] / l];
      data.push(...p, ...n);
    }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      index.push(a, a + nu + 1, a + 1, a + 1, a + nu + 1, a + nu + 2);
    }
  return { data, index };
}

const spow = (v: number, e: number) => Math.sign(v) * Math.abs(v) ** e;

let hair: { at: Int16Array; index: Uint8Array } | null = null;

/** Hair and a hat, already in their place on the modelled head. */
function hairSoup(name: HeadShape): Soup {
  if (!hair) {
    const bin = getBodyBinary();
    hair = {
      at: new Int16Array(unpackVertices(bin.hairVertices, 10, 5).buffer),
      index: bin.hairIndices,
    };
  }
  const [first, count, from, indices, hat] = HAIR_PARTS[name];
  const { at, index } = hair;
  const data: number[] = [];
  for (let i = first; i < first + count; i++) {
    const v = (k: number) => at[i * 5 + k] as number;
    data.push(v(0) / 16000, v(1) / 16000, v(2) / 16000);
    data.push(...unpack(v(3), v(4)));
  }
  return {
    data,
    index: Array.from(corners(index, from, indices + hat)),
  };
}

function discSoup(): Soup {
  return {
    data: [
      -1, 0, -1, 0, 1, 0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
      0,
    ],
    index: [0, 2, 1, 1, 2, 3],
  };
}

/** Radius 1, from y = 0 to 1, closed at both ends, with a small bevel. */
function cylinderSoup(n = 40): Soup {
  const data: number[] = [];
  const index: number[] = [];
  const rows: [number, number, number, number][] = [
    [0, 0, 0, -1],
    [1, 0, 0, -1],
    [1, 0, 1, 0],
    [1, 0.985, 1, 0],
    [0.985, 1, 0, 1],
    [0, 1, 0, 1],
  ];
  for (const [r, y, nr, ny] of rows)
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      data.push(
        Math.sin(a) * r,
        y,
        Math.cos(a) * r,
        Math.sin(a) * nr,
        ny,
        Math.cos(a) * nr,
      );
    }
  for (let j = 0; j < rows.length - 1; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      index.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1);
    }
  return { data, index };
}

/** A unit box around the origin with softened edges. */
function boxSoup(): Soup {
  return sphereish(
    (u, v) => {
      const a = u * Math.PI * 2;
      const b = v * Math.PI;
      const s = spow(Math.sin(b), 0.16);
      return [
        spow(Math.sin(a), 0.16) * s * 0.5,
        spow(Math.cos(b), 0.16) * 0.5,
        spow(Math.cos(a), 0.16) * s * 0.5,
      ];
    },
    40,
    24,
  );
}

export interface FrameLook {
  vp: Mat4;
  eye: Vec3;
  wall: Rgb;
  shadow: Rgb;
  ink: Rgb;
  hot: Rgb;
  hotter: Rgb;
}

const SHADOW_SLOPE: [number, number] = [0.42, -0.5];

export class Renderer {
  private readonly figure: WebGLProgram;
  private readonly shape: WebGLProgram;
  private readonly fu: Record<string, WebGLUniformLocation | null> = {};
  private readonly su: Record<string, WebGLUniformLocation | null> = {};
  private readonly bodies = new Map<Figure, WebGLVertexArrayObject>();
  private readonly bodyIndex: WebGLBuffer | null;
  private readonly bodyCount: number;
  private readonly shadowCount: number;
  private readonly shapes = new Map<ShapeName, Shape>();
  private readonly equipment = new Map<string, GpuMesh>();
  private look: FrameLook | null = null;
  private current: WebGLProgram | null = null;
  private finished = false;

  private readonly gl: GL;

  constructor(gl: GL) {
    this.gl = gl;
    this.figure = program(gl, FIGURE_VS, FIGURE_FS);
    this.shape = program(gl, SHAPE_VS, SHAPE_FS);
    const { indices, shadow } = figureMesh("male");
    this.bodyCount = indices.length;
    this.shadowCount = shadow.length;
    // The shadow's triangles follow the body's in one buffer, for both bodies.
    const both = new Uint16Array(this.bodyCount + this.shadowCount);
    both.set(indices);
    both.set(shadow, this.bodyCount);
    this.bodyIndex = this.indexBuffer(both);
    const soups: [ShapeName, Soup][] = [
      ["disc", discSoup()],
      ["cylinder", cylinderSoup()],
      ["box", boxSoup()],
    ];
    for (const [name, soup] of soups)
      this.shapes.set(name, {
        vao: this.soupArray(soup),
        from: 0,
        count: soup.index.length,
      });
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    // Alpha stays 1, or a browser would let the page show through soft edges.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
  }

  /** Unpacks a body the first time somebody has it. */
  /** Loads a body before it's needed. */
  prepare(figure: Figure) {
    this.bodyArray(figure);
  }

  private bodyArray(figure: Figure): WebGLVertexArrayObject {
    const done = this.bodies.get(figure);
    if (done) return done;
    const { gl } = this;
    const at = (
      loc: number,
      size: number,
      type: number,
      offset: number,
      unit = false,
    ) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, unit, STRIDE, offset);
    };
    const vao = this.vao(figureMesh(figure).vertices, this.bodyIndex, () => {
      at(0, 3, gl.SHORT, 0);
      at(1, 2, gl.SHORT, 6, true);
      at(2, 4, gl.UNSIGNED_BYTE, 10);
      at(3, 4, gl.UNSIGNED_BYTE, 14, true);
      at(4, 2, gl.UNSIGNED_BYTE, 18);
      at(5, 3, gl.UNSIGNED_BYTE, 20, true);
    });
    this.bodies.set(figure, vao);
    return vao;
  }

  private soupArray(soup: Soup) {
    const { gl } = this;
    return this.vao(
      new Float32Array(soup.data),
      this.indexBuffer(new Uint16Array(soup.index)),
      () => {
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      },
    );
  }

  /** Unpacks a hair style the first time somebody wears it. Hair and hat are one mesh in two colours. */
  private hairShape(name: ShapeName): Shape | undefined {
    const head = name.replace(" hat", "") as HeadShape;
    const parts = HAIR_PARTS[head];
    if (!parts) return undefined;
    const [, , , count, hat] = parts;
    const vao = this.soupArray(hairSoup(head));
    this.shapes.set(head, { vao, from: 0, count });
    this.shapes.set(`${head} hat`, { vao, from: count * 2, count: hat });
    return this.shapes.get(name);
  }

  private indexBuffer(index: Uint16Array) {
    const { gl } = this;
    const buffer = gl.createBuffer();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    return buffer;
  }

  private vao(
    data: Uint8Array | Float32Array,
    index: WebGLBuffer | null,
    layout: () => void,
  ) {
    const { gl } = this;
    const vao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    layout();
    gl.bindVertexArray(null);
    return vao;
  }

  /** The first frame needs the programs, so here it waits for them. */
  private finish() {
    const { gl } = this;
    check(gl, this.figure);
    check(gl, this.shape);
    for (const n of [
      "uVP",
      "uBones",
      "uHeat",
      "uSelect",
      "uShadow",
      "uZones",
      "uWall",
      "uHot",
      "uHotter",
      "uInk",
      "uEye",
      "uShadowColor",
      "uGhost",
      "uMap",
      "uFaced",
      "uWarp",
      "uFace",
      "uIris",
      "uThroat",
      "uHairInk",
    ])
      this.fu[n] = gl.getUniformLocation(this.figure, n);
    for (const n of [
      "uVP",
      "uModel",
      "uEquipment",
      "uShadow",
      "uColor",
      "uWall",
      "uEye",
      "uShadowColor",
      "uFlat",
      "uFaced",
      "uWarp",
      "uGhost",
      "uInk",
    ])
      this.su[n] = gl.getUniformLocation(this.shape, n);
    this.finished = true;
  }

  begin(look: FrameLook) {
    const { gl } = this;
    if (!this.finished) this.finish();
    this.look = look;
    this.current = null;
    // The equipment draws in the same context, so nothing it set can be relied on.
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
  }

  private bind(p: WebGLProgram) {
    const { gl, look } = this;
    if (this.current === p || !look) return;
    this.current = p;
    // biome-ignore lint/correctness/useHookAtTopLevel: a WebGL call, not a hook.
    gl.useProgram(p);
    const u = p === this.figure ? this.fu : this.su;
    gl.uniformMatrix4fv(u.uVP as WebGLUniformLocation, false, look.vp);
    gl.uniform3fv(u.uWall as WebGLUniformLocation, look.wall);
    gl.uniform3fv(u.uEye as WebGLUniformLocation, look.eye);
    gl.uniform3fv(u.uShadowColor as WebGLUniformLocation, look.shadow);
    gl.uniform3fv(u.uInk as WebGLUniformLocation, look.ink);
    if (p === this.figure) {
      gl.uniform3fv(u.uHotter as WebGLUniformLocation, look.hotter);
    }
  }

  /**
   * An empty spot: the whole body goes into the depth buffer first, so only the
   * nearest surface is hatched and limbs don't show through each other.
   */
  drawGhost(draw: (pass: GhostPass) => void) {
    const { gl } = this;
    gl.colorMask(false, false, false, false);
    draw(2);
    gl.colorMask(true, true, true, true);
    gl.depthFunc(gl.LEQUAL);
    draw(1);
    gl.depthFunc(gl.LESS);
  }

  /** Hair and hat, where the head bone puts them. */
  drawHead(
    p: Pick<Person, "head" | "hairRgb" | "hatRgb" | "face" | "zones">,
    head: Mat4,
    shadowAt: number | null,
  ) {
    const o = { shadowAt, warp: p.face?.warp };
    // Skin shows through hair this short.
    const thin = p.head === "buzz" ? 0.3 : 0;
    const hair = p.hairRgb.map(
      (c, i) => c + ((p.zones[i] as number) - c) * thin,
    ) as unknown as Rgb;
    this.drawShape(p.head, head, hair, o);
    this.drawShape(`${p.head} hat`, head, p.hatRgb, o);
  }

  drawBody(o: {
    figure: Figure;
    /** Three rows per bone. */
    bones: Float32Array;
    /** Heat left and right, pump left and right, for each muscle. */
    heat: Float32Array;
    /** The colour of a worked muscle on this body. */
    hot: Rgb;
    /** Colours of skin, shorts, top, shoes and soles, three numbers each. */
    zones: Float32Array;
    /** Colour of the neck: skin, or cloth under a headscarf. */
    throat: Rgb;
    select: number;
    ghost: GhostPass;
    map: boolean;
    /** Null leaves the head plain. */
    face: FaceLook | null;
    /** Floor height to cast onto, or null to draw the body itself. */
    shadowAt: number | null;
  }) {
    const { gl, fu } = this;
    this.bind(this.figure);
    gl.uniform4fv(fu.uBones as WebGLUniformLocation, o.bones);
    gl.uniform4fv(fu.uHeat as WebGLUniformLocation, o.heat);
    gl.uniform3fv(fu.uHot as WebGLUniformLocation, o.hot);
    gl.uniform1f(fu.uSelect as WebGLUniformLocation, o.select);
    gl.uniform1f(fu.uGhost as WebGLUniformLocation, o.ghost);
    gl.uniform1f(fu.uMap as WebGLUniformLocation, o.map ? 1 : 0);
    gl.uniform3fv(fu.uZones as WebGLUniformLocation, o.zones);
    gl.uniform3fv(fu.uThroat as WebGLUniformLocation, o.throat);
    gl.uniform1f(fu.uFaced as WebGLUniformLocation, o.face ? 1 : 0);
    if (o.face) {
      gl.uniform4fv(fu.uWarp as WebGLUniformLocation, o.face.warp);
      gl.uniform4fv(fu.uFace as WebGLUniformLocation, o.face.paint);
      gl.uniform3fv(fu.uIris as WebGLUniformLocation, o.face.iris);
      gl.uniform3fv(fu.uHairInk as WebGLUniformLocation, o.face.hair);
    }
    gl.uniform4f(
      fu.uShadow as WebGLUniformLocation,
      ...SHADOW_SLOPE,
      o.shadowAt ?? 0,
      o.shadowAt === null ? 0 : 1,
    );
    if (o.shadowAt !== null) gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.bodyArray(o.figure));
    if (o.shadowAt === null)
      gl.drawElements(gl.TRIANGLES, this.bodyCount, gl.UNSIGNED_SHORT, 0);
    else
      gl.drawElements(
        gl.TRIANGLES,
        this.shadowCount,
        gl.UNSIGNED_SHORT,
        this.bodyCount * 2,
      );
    if (o.shadowAt !== null) gl.enable(gl.CULL_FACE);
  }

  /** Share a buffer across hands, repeated plates, shadows and rep frames. */
  drawEquipment(piece: HeldModel, model: Mat4, shadowAt: number | null) {
    const { gl, su } = this;
    const key = (ironPack() ? "" : "fallback:") + modelKey(piece);
    let mesh = this.equipment.get(key);
    if (!mesh) {
      mesh = uploadMesh(gl, buildModel(piece));
      if (this.equipment.size >= 64) {
        const first = this.equipment.keys().next().value as string;
        this.equipment.get(first)?.free();
        this.equipment.delete(first);
      }
    } else this.equipment.delete(key);
    this.equipment.set(key, mesh);
    this.bind(this.shape);
    gl.uniform1i(su.uEquipment as WebGLUniformLocation, 1);
    gl.uniform1f(su.uFaced as WebGLUniformLocation, 0);
    gl.uniform1f(su.uGhost as WebGLUniformLocation, 0);
    gl.uniform4f(su.uFlat as WebGLUniformLocation, 0, 0, 0, 1);
    gl.uniformMatrix4fv(su.uModel as WebGLUniformLocation, false, model);
    gl.uniform4f(
      su.uShadow as WebGLUniformLocation,
      ...SHADOW_SLOPE,
      shadowAt ?? 0,
      shadowAt === null ? 0 : 1,
    );
    // Sleeves and heads share a mirrored template.
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    gl.enable(gl.CULL_FACE);
    gl.uniform1i(su.uEquipment as WebGLUniformLocation, 0);
  }

  drawShape(
    name: ShapeName,
    model: Mat4,
    color: Rgb,
    o: {
      shadowAt?: number | null;
      ghost?: GhostPass;
      /** Hair follows the shape of the head under it. */
      warp?: Float32Array | undefined;
      flat?: { ring?: { inner: number; progress: number }; alpha?: number };
    } = {},
  ) {
    const { gl, su } = this;
    const shape = this.shapes.get(name) ?? this.hairShape(name);
    if (!shape?.count) return;
    this.bind(this.shape);
    const shadowAt = o.shadowAt ?? null;
    gl.uniformMatrix4fv(su.uModel as WebGLUniformLocation, false, model);
    gl.uniform3fv(su.uColor as WebGLUniformLocation, color);
    gl.uniform4f(
      su.uShadow as WebGLUniformLocation,
      ...SHADOW_SLOPE,
      shadowAt ?? 0,
      shadowAt === null ? 0 : 1,
    );
    gl.uniform1f(su.uFaced as WebGLUniformLocation, o.warp ? 1 : 0);
    gl.uniform4fv(su.uWarp as WebGLUniformLocation, o.warp ?? NO_WARP);
    gl.uniform1f(su.uGhost as WebGLUniformLocation, o.ghost ?? 0);
    const { flat } = o;
    gl.uniform4f(
      su.uFlat as WebGLUniformLocation,
      flat ? (flat.ring ? 2 : 1) : 0,
      flat?.ring?.inner ?? 0,
      flat?.ring?.progress ?? 1,
      flat?.alpha ?? 1,
    );
    if (flat) {
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
    } else if (shadowAt !== null) gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(shape.vao);
    gl.drawElements(gl.TRIANGLES, shape.count, gl.UNSIGNED_SHORT, shape.from);
    if (flat) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    if (flat || shadowAt !== null) gl.enable(gl.CULL_FACE);
  }
}
