// The shader half of a face. `warp` moves the head's rest positions, so one head
// can be many. `paint` draws eyes, brows, mouth and beard on the front of it.
// Every line is a cubic curve over a width, given by four heights. That is also a
// cubic Bezier in SVG, so face.ts draws the picker's tiles from the same numbers.

import { FACE } from "./figure-data";

const f = (n: number) => n.toFixed(4);
const NOSE = FACE.noseTip[1];

/** vec4s in uFace and in uWarp. face.ts packs both. */
export const FACE_SIZE = 13;
export const WARP_SIZE = 2;

/** For vertex shaders. Position in, position out, all in rest metres. */
export const WARP = `
uniform vec4 uWarp[${WARP_SIZE}]; // jaw, chin, cheeks, length / nose: length, width, height, head width
vec3 warp(vec3 p) {
  float front = smoothstep(-0.01, 0.07, p.z);
  // Nothing below the jaw may move, or the neck would tear away from the body.
  float head = smoothstep(1.535, 1.575, p.y);
  float jaw = (1.0 - smoothstep(1.59, 1.665, p.y)) * head * front;
  float cheek = exp(-pow((p.y - 1.648) / 0.026, 2.0)) * front;
  float nose = exp(-pow(p.x / 0.017, 2.0)) * smoothstep(${f(NOSE - 0.034)}, ${f(NOSE + 0.001)}, p.y)
    * (1.0 - smoothstep(${f(NOSE + 0.007)}, ${f(NOSE + 0.05)}, p.y)) * smoothstep(${f(FACE.noseTip[2] - 0.042)}, ${f(FACE.noseTip[2] - 0.012)}, p.z);
  vec3 o = p;
  o.x *= 1.0 + uWarp[0].x * 0.17 * jaw + uWarp[0].z * 0.09 * cheek;
  o.x *= 1.0 + uWarp[1].w * 0.07 * head;
  o.x *= 1.0 + uWarp[1].y * 0.45 * nose;
  o.z += uWarp[1].z * 0.010 * nose;
  o.y -= uWarp[1].x * 0.008 * nose;
  o.y -= uWarp[0].y * 0.013 * (1.0 - smoothstep(1.565, 1.64, p.y)) * head * front;
  o.y += uWarp[0].w * 0.06 * max(0.0, p.y - 1.62);
  return o;
}
/** The same move for a normal, from two short steps along the surface. */
vec3 warpNormal(vec3 p, vec3 moved, vec3 n) {
  vec3 a = normalize(abs(n.y) < 0.9 ? cross(n, vec3(0.0, 1.0, 0.0)) : cross(n, vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(n, a);
  vec3 c = cross(warp(p + a * 0.002) - moved, warp(p + b * 0.002) - moved);
  return normalize(c);
}`;

/** For the figure's fragment shader. `rest` is the place before `warp`. */
export const PAINT = `
uniform vec4 uFace[${FACE_SIZE}];
uniform vec3 uIris;
uniform vec3 uHairInk; // brows and beard
float cubic(vec4 c, float t) {
  float s = 1.0 - t;
  return s * s * s * c.x + 3.0 * s * s * t * c.y + 3.0 * s * t * t * c.z + t * t * t * c.w;
}
float slope(vec4 c, float t) {
  float s = 1.0 - t;
  return 3.0 * (s * s * (c.y - c.x) + 2.0 * s * t * (c.z - c.y) + t * t * (c.w - c.z));
}
float cover(float d, float px) { return clamp(0.5 - d / px, 0.0, 1.0); }
/** A line of half width w. Under a pixel it gets fainter, not thinner, so it can't flicker. */
float stroke(float d, float w, float px) {
  float least = max(w, px * 0.5);
  return cover(d - least, px) * w / least;
}
/** Distance to a curve over [-1, 1] of half width hw. */
float curve(vec2 p, vec4 c, float hw) {
  float t = clamp(p.x / hw * 0.5 + 0.5, 0.0, 1.0);
  float k = slope(c, t) / (2.0 * hw);
  float dy = (p.y - cubic(c, t)) / sqrt(1.0 + k * k);
  return length(vec2(max(abs(p.x) - hw, 0.0), dy));
}
/** Distance to the space between two curves, negative inside. */
float band(vec2 p, vec4 up, vec4 low, float hw) {
  float t = clamp(p.x / hw * 0.5 + 0.5, 0.0, 1.0);
  float ku = slope(up, t) / (2.0 * hw);
  float kl = slope(low, t) / (2.0 * hw);
  float d = max((p.y - cubic(up, t)) / sqrt(1.0 + ku * ku), (cubic(low, t) - p.y) / sqrt(1.0 + kl * kl));
  float side = abs(p.x) - hw;
  return side > 0.0 ? length(vec2(side, max(d, 0.0))) : d;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 paint(vec3 skin, vec3 rest, vec2 dx, vec2 dy) {
  vec2 q = vec2(atan(rest.x, rest.z - 0.05) * 95.0, (rest.y - ${f(FACE.eye[1])}) * 1000.0);
  float px = max(0.05, max(length(dx), length(dy)) * 1000.0);
  float x = abs(q.x);
  float side = q.x < 0.0 ? -1.0 : 1.0;
  vec3 c = skin;
  vec3 deep = skin * vec3(0.62, 0.45, 0.42);
  vec3 ink = mix(vec3(0.055, 0.035, 0.035), uHairInk, 0.25);
  vec4 marks = uFace[12];

  // Blush and freckles.
  c = mix(c, skin * vec3(1.06, 0.72, 0.68), marks.y * 0.4 * (1.0 - smoothstep(4.0, 17.0, length((q - vec2(side * 41.0, -31.0)) * vec2(0.8, 1.0)))));
  if (marks.x > 0.0) {
    vec2 g = (q + 3.0 * vec2(sin(q.y * 0.31), sin(q.x * 0.27))) / 5.4;
    vec2 id = floor(g);
    vec2 at = fract(g) - 0.5 - (vec2(hash(id), hash(id + 7.3)) - 0.5) * 0.7;
    float zone = (1.0 - smoothstep(20.0, 48.0, x)) * (1.0 - smoothstep(8.0, 15.0, abs(q.y + 27.0)));
    float on = step(hash(id + 3.1) + 0.06, zone * 0.62);
    c = mix(c, deep, on * marks.x * 0.62 * cover(length(at) * 5.4 - 0.55 - 0.6 * hash(id + 5.7), px));
  }
  // Hair cut to the skin, from the forehead round behind the ears.
  if (marks.w > 0.0) {
    float edge = mix(60.0, 6.0, smoothstep(48.0, 104.0, x)) - 62.0 * smoothstep(150.0, 200.0, x);
    c = mix(c, uHairInk, marks.w * cover(edge - q.y, max(px, 2.5)) * (0.9 + 0.1 * hash(floor(q * 1.3))));
  }
  // Under the nose, so the middle of the face holds together from far away.
  float under = length(vec2(max(abs(x - uFace[7].w) - 2.0, 0.0), q.y + ${f((FACE.eye[1] - NOSE) * 1000 + 15)}));
  c = mix(c, deep, marks.z * 0.75 * stroke(under, 1.5, max(px, 1.0)));

  // Beard: moustache, chin and cheeks each have their own strength.
  vec4 beard = uFace[11];
  vec4 mouth = uFace[8];
  float my = q.y - mouth.x;
  if (beard.x + beard.y + beard.z + beard.w > 0.0) {
    float soft = max(px, 1.4);
    float t = clamp(x / 27.0, 0.0, 1.0);
    float lip = band(vec2(x * 2.0 - 27.0, my), vec4(12.5, 13.0, 9.0, -7.0), vec4(4.5, 4.5, 0.0, -11.0), 27.0);
    float tash = cover(lip, soft);
    // Down to the jaw's edge, then out before the neck starts.
    float neck = smoothstep(-134.0, -120.0, q.y);
    float top = mix(-7.0, 44.0, smoothstep(26.0, 122.0, x));
    float chin = cover(max(x - 25.0, my + 9.0 - 3.0 * smoothstep(4.0, 12.0, x)), soft) * neck;
    float cheeks = cover(my - top, soft * 1.5) * smoothstep(21.0, 24.0, x) * (1.0 - smoothstep(116.0, 128.0, x)) * neck;
    float full = max(max(tash * beard.y, chin * beard.z), cheeks * beard.w);
    float shadow = max(max(tash, chin), cheeks) * beard.x;
    float grain = 0.86 + 0.14 * hash(floor(q * 1.6)) * step(px, 1.0);
    c = mix(c, mix(skin, uHairInk, 0.42 * grain), shadow);
    c = mix(c, uHairInk, full * 0.96);
  }

  // Mouth. t runs from the middle to the corner.
  {
    float hw = mouth.y;
    float t = min(x / hw, 1.0);
    vec4 lips = uFace[10];
    float line = cubic(uFace[9], t);
    float off = max(x - hw, 0.0);
    float body = pow(max(1.0 - t * t, 0.0), 0.6);
    float bow = lips.z * exp(-pow(x / (hw * 0.17), 2.0));
    float up = line + (lips.x - bow) * body;
    float low = line - (lips.y + mouth.z) * body;
    vec3 red = mix(skin, skin * vec3(0.86, 0.46, 0.46) + vec3(0.03, 0.0, 0.01), lips.w);
    float in_ = cover(max(max(my - up, low - my), off), px) * step(x, hw + px);
    c = mix(c, red, in_ * step(0.01, lips.w));
    float gap = mouth.z * body;
    float open = cover(max(max(my - line, line - gap - my), off), px) * step(0.2, mouth.z);
    float bite = cover(line - gap * mouth.w - my, px);
    c = mix(c, mix(vec3(0.24, 0.055, 0.06), vec3(0.95, 0.94, 0.91), bite), open);
    float d = length(vec2(off, my - line));
    c = mix(c, deep * 0.62, stroke(d, mix(1.0, 0.55, t), px) * (1.0 - open * 0.6));
  }

  // Eyes. Mirrored, so both share one drawing. The gaze isn't.
  {
    vec4 eye = uFace[0];
    vec4 line = uFace[3];
    vec4 iris = uFace[4];
    vec2 e = vec2(x - eye.x, q.y - eye.y);
    vec4 low = uFace[2];
    vec4 up = mix(uFace[1], low, iris.w);
    float t = clamp(e.x / eye.z * 0.5 + 0.5, 0.0, 1.0);
    float d = band(e, up, low, eye.z) - eye.w * (1.0 - iris.w);
    float in_ = cover(d, px);
    if (in_ > 0.0) {
      vec2 g = vec2(e.x * side - iris.y, e.y - iris.z);
      float r = length(g);
      vec3 ball = mix(vec3(0.97, 0.96, 0.94), vec3(0.72, 0.70, 0.72), smoothstep(-4.5, 0.5, e.y - cubic(up, t)) * 0.75);
      vec3 ring = mix(uIris * 1.25, uIris * 0.5, smoothstep(0.55, 1.0, r / iris.x));
      ball = mix(ball, ring, cover(r - iris.x, px));
      ball = mix(ball, vec3(0.03, 0.025, 0.03), cover(r - iris.x * 0.5, px));
      ball = mix(ball, vec3(1.0), 0.95 * cover(length(g - iris.x * vec2(-0.34, 0.4)) - iris.x * 0.25, px));
      c = mix(c, ball, in_);
    }
    float lid = curve(e - vec2(0.0, eye.w * (1.0 - iris.w)), up, eye.z + eye.w * 0.6);
    c = mix(c, ink, stroke(lid, mix(line.x, line.y, t), px));
    if (line.z > 0.0) {
      float fold = curve(e - vec2(0.6, eye.w + line.z), up, eye.z * 0.92);
      c = mix(c, deep, 0.75 * stroke(fold, 0.5, px));
    }
    if (line.w > 0.0) {
      float under = curve(e + vec2(0.0, eye.w), low, eye.z);
      c = mix(c, deep, 0.8 * stroke(under, line.w, px));
    }
  }
  // Brows, thickest where their three widths say.
  {
    vec4 brow = uFace[5];
    vec4 wide = uFace[7];
    vec2 b = vec2(x - brow.x, q.y - brow.y);
    float t = clamp(b.x / brow.z * 0.5 + 0.5, 0.0, 1.0);
    float w = t < 0.4 ? mix(wide.x, wide.y, t / 0.4) : mix(wide.y, wide.z, (t - 0.4) / 0.6);
    c = mix(c, mix(uHairInk, ink, 0.3), brow.w * stroke(curve(b, uFace[6], brow.z), w, px));
  }
  return c;
}`;
