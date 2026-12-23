// Draws bodies, their shadows, the floor and a few plain shapes with one small
// WebGL 2 program each. No 3D library: a figure is a single draw call.
import { figureMesh, STRIDE } from "./figure-mesh";
import type { Mat4, Rgb, Vec3 } from "./math";
import { HEADS, type HeadShape } from "./people";

type GL = WebGL2RenderingContext;

const FIGURE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
layout(location=2) in float aMuscle;
layout(location=3) in vec2 aBones;
layout(location=4) in float aWeight;
layout(location=5) in float aShade;
layout(location=6) in vec2 aPetal;
uniform mat4 uVP;
uniform vec4 uBones[42];
uniform float uHeat[18];
uniform float uPump[18];
uniform float uSelect;
uniform vec4 uShadow; // light xz slope, floor height, on
out vec3 vNor;
out vec3 vPos;
out float vHeat;
out float vShade;
out vec2 vPetal;
out float vRegion;
out float vSelect;
void main() {
  int m = int(aMuscle + 0.5) & 31;
  float near = 1.0 - smoothstep(0.0, 1.15, length(aPetal) / 50.0);
  // A worked muscle fills out from its peak. Nothing ever shrinks below rest.
  vec4 p = vec4(aPos / 16000.0 + aNor / 127.0 * (uPump[m] * near * 0.03), 1.0);
  vec4 n = vec4(aNor / 127.0, 0.0);
  int a = int(aBones.x + 0.5) * 3;
  int b = int(aBones.y + 0.5) * 3;
  float w = aWeight / 255.0;
  vec4 r0 = uBones[a] * w + uBones[b] * (1.0 - w);
  vec4 r1 = uBones[a + 1] * w + uBones[b + 1] * (1.0 - w);
  vec4 r2 = uBones[a + 2] * w + uBones[b + 2] * (1.0 - w);
  vec3 world = vec3(dot(r0, p), dot(r1, p), dot(r2, p));
  vNor = vec3(dot(r0, n), dot(r1, n), dot(r2, n));
  if (uShadow.w > 0.5) {
    float h = max(0.0, world.y - uShadow.z);
    world = vec3(world.x + uShadow.x * h, uShadow.z + 0.002, world.z + uShadow.y * h);
  }
  vPos = world;
  vHeat = uHeat[m];
  vShade = aShade / 255.0;
  vPetal = aPetal / 50.0;
  vRegion = aMuscle;
  vSelect = abs(float(m) - uSelect) < 0.5 ? 1.0 : 0.0;
  gl_Position = uVP * vec4(world, 1.0);
}`;

const FIGURE_FS = `#version 300 es
precision highp float;
in vec3 vNor;
in vec3 vPos;
in float vHeat;
in float vShade;
in vec2 vPetal;
in float vRegion;
in float vSelect;
uniform vec3 uBody;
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
void main() {
  if (uShadow.w > 0.5) {
    if (uGhost > 0.5) discard;
    color = vec4(uShadowColor, 1.0);
    return;
  }
  vec3 n = normalize(vNor);
  vec3 v = normalize(uEye - vPos);
  if (uGhost > 1.5) {
    color = vec4(0.0);
    return;
  }
  if (uGhost > 0.5) {
    // Not here yet: only the outline, hatched.
    float edge = 1.0 - max(0.0, dot(n, v));
    float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 13.0));
    if (edge < 0.62 && hatch < 0.5) discard;
    color = vec4(mix(uWall, uInk, edge < 0.62 ? 0.16 : 0.75), 1.0);
    return;
  }
  vec3 c = uBody;
  float h = clamp(vHeat, 0.0, 1.0);
  // Work fills a muscle from its middle outward: a dot, then a petal, then all
  // of it. How much is a size, so it reads without colour.
  // A triangle between two petals belongs to neither.
  float vPeak = fwidth(vRegion) > 0.01 ? 9.0 : length(vPetal);
  float px = fwidth(length(vPetal)) * 0.8;
  float fill = mix(0.55, 1.0, h);
  float in_ = (1.0 - smoothstep(fill - px, fill + px, vPeak)) * step(0.02, h);
  c = mix(c, uHot, in_);
  float core = (h - 0.3) * 0.75;
  c = mix(c, uHotter, in_ * (1.0 - smoothstep(core - px, core + px, vPeak)) * step(0.05, core));
  vec3 key = normalize(vec3(-0.45, 0.85, 0.62));
  float d = dot(n, key) * 0.5 + 0.5;
  d = d * d;
  vec3 shade = mix(vec3(0.34), uWall, 0.28);
  vec3 lit = c * mix(shade, vec3(1.12), smoothstep(0.05, 0.8, d));
  lit *= mix(0.5, 1.0, vShade);
  float rim = pow(1.0 - max(0.0, dot(n, v)), 3.0);
  lit += (uWall * 0.35 + 0.08) * rim * (0.35 + 0.65 * d);
  vec3 hv = normalize(key + v);
  lit += 0.1 * pow(max(0.0, dot(n, hv)), 22.0);
  // Where you can touch, drawn faintly round every petal.
  float rim2 = smoothstep(1.0 - px, 1.0 + px, vPeak) * (1.0 - smoothstep(1.07 - px, 1.07 + px, vPeak));
  lit = mix(lit, uInk, rim2 * 0.3 * uMap);
  // The muscle under your finger gets a hard ring at the petal's edge.
  if (vSelect > 0.5) {
    float sel = smoothstep(1.0 - px, 1.0 + px, vPeak) * (1.0 - smoothstep(1.12 - px, 1.12 + px, vPeak));
    lit = mix(lit, uInk, sel);
  }
  color = vec4(lit, 1.0);
}`;

const SHAPE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
uniform mat4 uVP;
uniform mat4 uModel;
uniform vec4 uShadow;
out vec3 vNor;
out vec3 vPos;
out vec2 vLocal;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vec3 world = w.xyz;
  if (uShadow.w > 0.5) {
    float h = max(0.0, world.y - uShadow.z);
    world = vec3(world.x + uShadow.x * h, uShadow.z + 0.002, world.z + uShadow.y * h);
  }
  vNor = mat3(uModel) * aNor;
  vPos = world;
  vLocal = aPos.xz;
  gl_Position = uVP * vec4(world, 1.0);
}`;

const SHAPE_FS = `#version 300 es
precision highp float;
in vec3 vNor;
in vec3 vPos;
in vec2 vLocal;
uniform vec3 uColor;
uniform vec3 uWall;
uniform vec3 uEye;
uniform vec4 uShadow;
uniform vec3 uShadowColor;
uniform vec4 uFlat; // kind (0 lit, 1 disc, 2 ring), inner radius, progress, alpha
uniform float uGhost;
uniform vec3 uInk;
out vec4 color;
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
  if (uGhost > 1.5) {
    color = vec4(0.0);
    return;
  }
  if (uGhost > 0.5) {
    // Not here yet: only the outline, hatched.
    float edge = 1.0 - max(0.0, dot(n, v));
    float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 13.0));
    if (edge < 0.62 && hatch < 0.5) discard;
    color = vec4(mix(uWall, uInk, edge < 0.62 ? 0.16 : 0.75), 1.0);
    return;
  }
  vec3 key = normalize(vec3(-0.45, 0.85, 0.62));
  float d = dot(n, key) * 0.5 + 0.5;
  d = d * d;
  vec3 shade = mix(vec3(0.34), uWall, 0.28);
  vec3 lit = uColor * mix(shade, vec3(1.12), smoothstep(0.05, 0.8, d));
  float rim = pow(1.0 - max(0.0, dot(n, v)), 3.0);
  lit += (uWall * 0.35 + 0.08) * rim * (0.35 + 0.65 * d);
  lit += 0.1 * pow(max(0.0, dot(n, normalize(key + v))), 22.0);
  color = vec4(lit, 1.0);
}`;

function program(gl: GL, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram();
  if (!p) throw new Error("no program");
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type);
    if (!s) throw new Error("no shader");
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(p) ?? "link");
  return p;
}

/** 0 a real body, 1 its hatched outline, 2 only its depth. */
export type GhostPass = 0 | 1 | 2;
export type ShapeName = "disc" | "cylinder" | "box" | HeadShape;

interface Shape {
  vao: WebGLVertexArrayObject;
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

function headSoup(shape: HeadShape): Soup {
  const TAU = Math.PI * 2;
  if (shape === "ring")
    return sphereish(
      (u, v) => {
        // An upright hoop, open to the front.
        const a = v * TAU;
        const b = -u * TAU;
        const r = 0.096 + Math.cos(b) * 0.042;
        return [Math.sin(a) * r, 0.132 + Math.cos(a) * r, Math.sin(b) * 0.046];
      },
      16,
      36,
    );
  const [rx, ry, rz, square] = {
    ball: [0.125, 0.128, 0.125, 1],
    block: [0.112, 0.118, 0.11, 0.42],
    egg: [0.105, 0.158, 0.112, 1],
    drop: [0.12, 0.122, 0.12, 1],
    pebble: [0.158, 0.1, 0.128, 0.85],
  }[shape] as [number, number, number, number];
  return sphereish((u, v) => {
    const a = u * TAU;
    const b = v * Math.PI;
    const s = spow(Math.sin(b), square);
    let y = spow(Math.cos(b), square) * ry;
    let pinch = 1;
    if (shape === "drop" && y > 0) {
      pinch = 1 - 0.32 * (y / ry) ** 1.5;
      y *= 1.62;
    }
    return [
      spow(Math.sin(a), square) * s * rx * pinch,
      0.128 + y + (shape === "egg" ? 0.024 : 0),
      spow(Math.cos(a), square) * s * rz * pinch + 0.004,
    ];
  });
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
  private readonly body: WebGLVertexArrayObject;
  private readonly bodyCount: number;
  private readonly shapes = new Map<ShapeName, Shape>();
  private look: FrameLook | null = null;
  private current: WebGLProgram | null = null;

  private readonly gl: GL;

  constructor(gl: GL) {
    this.gl = gl;
    this.figure = program(gl, FIGURE_VS, FIGURE_FS);
    this.shape = program(gl, SHAPE_VS, SHAPE_FS);
    for (const n of [
      "uVP",
      "uBones",
      "uHeat",
      "uPump",
      "uSelect",
      "uShadow",
      "uBody",
      "uWall",
      "uHot",
      "uHotter",
      "uInk",
      "uEye",
      "uShadowColor",
      "uGhost",
      "uMap",
      "uMap",
    ])
      this.fu[n] = gl.getUniformLocation(this.figure, n);
    for (const n of [
      "uVP",
      "uModel",
      "uShadow",
      "uColor",
      "uWall",
      "uEye",
      "uShadowColor",
      "uFlat",
      "uGhost",
      "uInk",
    ])
      this.su[n] = gl.getUniformLocation(this.shape, n);

    const mesh = figureMesh();
    this.bodyCount = mesh.indices.length;
    this.body = this.vao(mesh.vertices, mesh.indices, () => {
      const at = (loc: number, size: number, type: number, offset: number) => {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, type, false, STRIDE, offset);
      };
      at(0, 3, gl.SHORT, 0);
      at(1, 3, gl.BYTE, 6);
      at(2, 1, gl.UNSIGNED_BYTE, 9);
      at(3, 2, gl.UNSIGNED_BYTE, 10);
      at(4, 1, gl.UNSIGNED_BYTE, 12);
      at(5, 1, gl.UNSIGNED_BYTE, 13);
      at(6, 2, gl.BYTE, 14);
    });
    const soups: [ShapeName, Soup][] = [
      ["disc", discSoup()],
      ["cylinder", cylinderSoup()],
      ["box", boxSoup()],
      ...HEADS.map((h): [ShapeName, Soup] => [h, headSoup(h)]),
    ];
    for (const [name, soup] of soups) {
      const vao = this.vao(
        new Float32Array(soup.data),
        new Uint16Array(soup.index),
        () => {
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
          gl.enableVertexAttribArray(1);
          gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
        },
      );
      this.shapes.set(name, { vao, count: soup.index.length });
    }
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    // Alpha stays 1, or a browser would let the page show through soft edges.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
  }

  private vao(
    data: Uint8Array | Float32Array,
    index: Uint16Array,
    layout: () => void,
  ) {
    const { gl } = this;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("no vertex array");
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    layout();
    gl.bindVertexArray(null);
    return vao;
  }

  begin(look: FrameLook) {
    const { gl } = this;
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
      gl.uniform3fv(u.uHot as WebGLUniformLocation, look.hot);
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

  drawBody(o: {
    /** Three rows per bone. */
    bones: Float32Array;
    heat: Float32Array;
    pump: Float32Array;
    color: Rgb;
    select: number;
    ghost: GhostPass;
    map: boolean;
    /** Floor height to cast onto, or null to draw the body itself. */
    shadowAt: number | null;
  }) {
    const { gl, fu } = this;
    this.bind(this.figure);
    gl.uniform4fv(fu.uBones as WebGLUniformLocation, o.bones);
    gl.uniform1fv(fu.uHeat as WebGLUniformLocation, o.heat);
    gl.uniform1fv(fu.uPump as WebGLUniformLocation, o.pump);
    gl.uniform1f(fu.uSelect as WebGLUniformLocation, o.select);
    gl.uniform1f(fu.uGhost as WebGLUniformLocation, o.ghost);
    gl.uniform1f(fu.uMap as WebGLUniformLocation, o.map ? 1 : 0);
    gl.uniform3fv(fu.uBody as WebGLUniformLocation, o.color);
    gl.uniform4f(
      fu.uShadow as WebGLUniformLocation,
      ...SHADOW_SLOPE,
      o.shadowAt ?? 0,
      o.shadowAt === null ? 0 : 1,
    );
    if (o.shadowAt !== null) gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.body);
    gl.drawElements(gl.TRIANGLES, this.bodyCount, gl.UNSIGNED_SHORT, 0);
    if (o.shadowAt !== null) gl.enable(gl.CULL_FACE);
  }

  drawShape(
    name: ShapeName,
    model: Mat4,
    color: Rgb,
    o: {
      shadowAt?: number | null;
      ghost?: GhostPass;
      flat?: { ring?: { inner: number; progress: number }; alpha?: number };
    } = {},
  ) {
    const { gl, su } = this;
    const shape = this.shapes.get(name);
    if (!shape) return;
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
    gl.drawElements(gl.TRIANGLES, shape.count, gl.UNSIGNED_SHORT, 0);
    if (flat) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    if (flat || shadowAt !== null) gl.enable(gl.CULL_FACE);
  }
}
