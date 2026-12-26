// A small WebGL2 renderer for the stage: one lit shader, one floor shader.
// It sticks to calls expo-gl has supported for years, so the same code runs on
// a phone and in the web preview.
import { type MeshData, STRIDE } from "./geometry";
import type { M4, V3 } from "./math";

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
layout(location=2) in vec3 aCol;
layout(location=3) in vec2 aMat;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec3 vPos;
out vec3 vNor;
out vec3 vCol;
out vec2 vMat;
void main() {
  vec4 p = uModel * vec4(aPos, 1.0);
  vPos = p.xyz;
  vNor = mat3(uModel) * aNor;
  vCol = aCol;
  vMat = aMat;
  gl_Position = uViewProj * p;
}`;

// The room is a formula, not a texture: a long tube light overhead, a window
// to the left and a floor. Metal reflects it, paint picks up its light.
// y points down on screen, so "up" is negative y.
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vPos;
in vec3 vNor;
in vec3 vCol;
in vec2 vMat;
uniform vec3 uEye;
uniform vec3 uGround;
uniform vec4 uTint;
uniform float uDark;
uniform float uFade;
out vec4 outColor;

float band(float x, float half_, float blur) {
  return 1.0 - smoothstep(half_ - blur, half_ + blur, abs(x));
}

vec3 room(vec3 r, float rough) {
  float blur = 0.03 + rough * 0.7;
  float up = -r.y;
  vec3 wall = mix(vec3(0.62, 0.66, 0.70), vec3(0.055, 0.06, 0.07), uDark);
  vec3 floorC = mix(vec3(0.20, 0.21, 0.22), vec3(0.012), uDark);
  vec3 c = mix(floorC, wall, smoothstep(-0.25 - blur, 0.25 + blur, up));
  float tube = band(r.x - 0.12, 0.16, blur) * smoothstep(0.45 - blur, 0.6 + blur, up);
  c += tube * mix(vec3(1.7), vec3(2.6, 2.45, 2.2), uDark) / (1.0 + rough * 1.6);
  float window_ = band(r.y + 0.1, 0.42, blur) * smoothstep(0.5 - blur, 0.72 + blur, -r.x);
  c += window_ * mix(vec3(0.9, 1.0, 1.1), vec3(0.42, 0.52, 0.66), uDark);
  float edge = band(r.y, 0.55, blur) * smoothstep(0.72 - blur, 0.86 + blur, r.x);
  c += edge * mix(vec3(0.35), vec3(0.5, 0.42, 0.34), uDark);
  return c;
}

void main() {
  vec3 v = normalize(uEye - vPos);
  vec3 n = normalize(vNor);
  if (dot(n, v) < 0.0) n = -n;
  float metal = vMat.x;
  float rough = vMat.y;
  vec3 base = mix(vCol, uTint.rgb, uTint.a);

  vec3 key = normalize(vec3(-0.35, -0.8, 0.62));
  vec3 fill = normalize(vec3(0.8, 0.1, 0.5));
  float kd = max(dot(n, key), 0.0);
  float fd = max(dot(n, fill), 0.0);
  vec3 light = mix(vec3(0.30, 0.32, 0.35), vec3(0.19, 0.20, 0.225), uDark)
    + kd * mix(vec3(0.92, 0.90, 0.86), vec3(0.95, 0.89, 0.80), uDark)
    + fd * mix(vec3(0.12), vec3(0.42, 0.45, 0.52), uDark);

  float nv = max(dot(n, v), 0.0);
  float fres = pow(1.0 - nv, 5.0) * 0.7;
  vec3 f0 = mix(vec3(0.045), base, metal);
  vec3 f = f0 + (max(vec3(1.0 - rough), f0) - f0) * fres;
  vec3 spec = room(reflect(-v, n), rough) * f;
  vec3 c = base * (1.0 - metal) * light + spec;

  // Far things sink into the room.
  float depth = clamp(-vPos.z / 1500.0, 0.0, 1.0);
  c = mix(c, uGround, depth * depth * 0.85);
  c = c / (1.0 + c * 0.16);
  outColor = vec4(pow(c, vec3(1.0 / 2.2)) * uFade, uFade);
}`;

const SHADOW_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = uViewProj * uModel * vec4(aPos.x, 0.0, aPos.y, 1.0);
}`;

const SHADOW_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform float uStrength;
out vec4 outColor;
void main() {
  float d = length(vUv);
  float a = 1.0 - smoothstep(0.0, 1.0, d);
  outColor = vec4(0.0, 0.0, 0.0, a * a * uStrength);
}`;

export interface GpuMesh {
  vao: WebGLVertexArrayObject;
  count: number;
  /** Gives its memory back. */
  free(): void;
}

export function uploadMesh(
  gl: WebGL2RenderingContext,
  data: MeshData,
): GpuMesh {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffers = [gl.createBuffer(), gl.createBuffer()] as const;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0]);
  gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
  const bytes = STRIDE * 4;
  for (const [loc, size, offset] of [
    [0, 3, 0],
    [1, 3, 12],
    [2, 3, 24],
    [3, 2, 36],
  ] as const) {
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, bytes, offset);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[1]);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return {
    vao: vao as WebGLVertexArrayObject,
    count: data.indices.length,
    free: () => {
      gl.deleteVertexArray(vao);
      for (const b of buffers) gl.deleteBuffer(b);
    },
  };
}

export interface DrawItem {
  mesh: GpuMesh;
  model: M4;
  /** Linear colour and how much of it covers the surface. */
  tint: V3 | null;
  tintAmount: number;
  /** 0 to 1. */
  fade: number;
}

export interface ShadowItem {
  model: M4;
  strength: number;
}

export interface Frame {
  viewProj: M4;
  eye: V3;
  dark: number;
  /** The screen's background in sRGB 0 to 1. */
  ground: V3;
  shadows: readonly ShadowItem[];
  items: readonly DrawItem[];
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

export class Renderer {
  private readonly lit: WebGLProgram;
  private readonly litU: Uniforms;
  private readonly shadow: WebGLProgram;
  private readonly shadowU: Uniforms;
  private readonly quad: Pick<GpuMesh, "vao" | "count">;

  private readonly gl: WebGL2RenderingContext;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.lit = program(gl, VERTEX, FRAGMENT);
    this.litU = uniforms(gl, this.lit, [
      "uViewProj",
      "uModel",
      "uEye",
      "uGround",
      "uTint",
      "uDark",
      "uFade",
    ]);
    this.shadow = program(gl, SHADOW_VERTEX, SHADOW_FRAGMENT);
    this.shadowU = uniforms(gl, this.shadow, [
      "uViewProj",
      "uModel",
      "uStrength",
    ]);
    this.quad = this.makeQuad();
  }

  upload(data: MeshData): GpuMesh {
    return uploadMesh(this.gl, data);
  }

  draw(frame: Frame): void {
    const { gl } = this;
    const [r, g, b] = frame.ground;
    // The figures draw in the same context and leave culling on.
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (frame.shadows.length > 0) {
      gl.disable(gl.DEPTH_TEST);
      // biome-ignore lint/correctness/useHookAtTopLevel: a GL call, not a hook
      gl.useProgram(this.shadow);
      gl.uniformMatrix4fv(
        this.shadowU.uViewProj ?? null,
        false,
        frame.viewProj,
      );
      gl.bindVertexArray(this.quad.vao);
      for (const s of frame.shadows) {
        gl.uniformMatrix4fv(this.shadowU.uModel ?? null, false, s.model);
        gl.uniform1f(this.shadowU.uStrength ?? null, s.strength);
        gl.drawElements(gl.TRIANGLES, this.quad.count, gl.UNSIGNED_SHORT, 0);
      }
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // biome-ignore lint/correctness/useHookAtTopLevel: a GL call, not a hook
    gl.useProgram(this.lit);
    const u = this.litU;
    gl.uniformMatrix4fv(u.uViewProj ?? null, false, frame.viewProj);
    gl.uniform3f(u.uEye ?? null, ...frame.eye);
    gl.uniform3f(u.uGround ?? null, r ** 2.2, g ** 2.2, b ** 2.2);
    gl.uniform1f(u.uDark ?? null, frame.dark);
    for (const item of frame.items) {
      if (item.fade <= 0.004) continue;
      gl.uniformMatrix4fv(u.uModel ?? null, false, item.model);
      const t = item.tint ?? ([0, 0, 0] as const);
      gl.uniform4f(u.uTint ?? null, t[0], t[1], t[2], item.tintAmount);
      gl.uniform1f(u.uFade ?? null, item.fade);
      gl.bindVertexArray(item.mesh.vao);
      gl.drawElements(gl.TRIANGLES, item.mesh.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  }

  private makeQuad(): Pick<GpuMesh, "vao" | "count"> {
    const { gl } = this;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      new Uint16Array([0, 1, 2, 0, 2, 3]),
      gl.STATIC_DRAW,
    );
    gl.bindVertexArray(null);
    return { vao: vao as WebGLVertexArrayObject, count: 6 };
  }
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const make = (type: number, source: string) => {
    const s = gl.createShader(type) as WebGLShader;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    // No answer at all means the context is gone. A new one is on its way.
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS) === false)
      throw new Error(`stage shader: ${gl.getShaderInfoLog(s) ?? "failed"}`);
    return s;
  };
  const p = gl.createProgram() as WebGLProgram;
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (gl.getProgramParameter(p, gl.LINK_STATUS) === false)
    throw new Error(`stage program: ${gl.getProgramInfoLog(p) ?? "failed"}`);
  return p;
}

function uniforms(
  gl: WebGL2RenderingContext,
  p: WebGLProgram,
  names: readonly string[],
): Uniforms {
  return Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
}
