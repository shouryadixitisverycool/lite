// How an exercise moves, and nothing else: no body, no equipment. A form is a
// handful of key moments of a rep, and a curve runs through them and back to
// the start. Every number is a 16-bit integer, in ten-thousandths.
//
// Bones are stored as the directions they point in, so they fit a body of any
// size. What a body has to change to keep its hands on the bar is in `fits`.

/** The middle of the body, in radians: hips, then how far the chest and the head turn from what's below them. */
const MIDDLE = 8;
/** One side: thigh, shin, foot, upper arm, forearm, thumb and fingers as directions, and where the ankle stands. */
export const SIDE = 24;
export const ONE_SIDED = MIDDLE + SIDE;
export const TWO_SIDED = MIDDLE + SIDE * 2;
export const LEFT = MIDDLE;
/** Grip from the middle, then two that `hands` explains, extra lean in radians, and the back's thickness. */
export const FIT = 5;
export const UNIT = 10_000;

/** What carries the body. */
export const STANDS = ["floor", "bench", "bar"] as const;
/**
 * Where the hands are.
 * - `shoulders`: on a bar that rests on the back. The fit is its place on the chest.
 * - `bar`: on a bar that moves. The fit is its height and how far in front it is.
 * - `fixed`: on a bar that doesn't move. The fit is where the hips hang.
 * - `free`: wherever the arms put them. The fit is how far they move over, up and forward.
 */
export const HANDS = ["shoulders", "bar", "fixed", "free"] as const;

/** Numbers that change over a rep. `keys` are moments out of `steps`, the first is 0. */
export interface Track {
  width: number;
  steps: number;
  keys: Uint8Array;
  /** One moment after another. */
  values: Float32Array;
}

export interface Form {
  id: string;
  moves: Track;
  fits: { male: Track; female: Track };
}

export interface Motion {
  stand: (typeof STANDS)[number];
  hands: (typeof HANDS)[number];
  seconds: number;
  /** The first one is how it should look. */
  forms: Form[];
}

const VERSION = 1;

/** A value that never changes is stored once. */
function writeTrack(out: number[], t: Track) {
  const count = t.keys.length;
  out.push(t.width, t.steps, count, ...t.keys);
  const at = (k: number, c: number) =>
    Math.round((t.values[k * t.width + c] as number) * UNIT);
  const still = Array.from({ length: t.width }, (_, c) =>
    t.keys.every((_, k) => at(k, c) === at(0, c)),
  );
  for (let c = 0; c < t.width; c += 8)
    out.push(
      still
        .slice(c, c + 8)
        .reduce((bits, on, i) => bits | (on ? 1 << i : 0), 0),
    );
  for (let c = 0; c < t.width; c++) {
    let last = 0;
    for (let k = 0; k < (still[c] ? 1 : count); k++) {
      const v = at(k, c);
      if (v < -32768 || v > 32767) throw new Error(`${v} doesn't fit`);
      const d = (v - last) & 0xffff;
      out.push(d & 255, d >> 8);
      last = v;
    }
  }
}

export function encodeMotion(m: Motion): Uint8Array {
  const ms = Math.round(m.seconds * 1000);
  const out = [
    VERSION,
    STANDS.indexOf(m.stand),
    HANDS.indexOf(m.hands),
    ms & 255,
    ms >> 8,
    m.forms.length,
  ];
  for (const f of m.forms) {
    out.push(f.id.length, ...[...f.id].map((c) => c.charCodeAt(0)));
    writeTrack(out, f.moves);
    writeTrack(out, f.fits.male);
    writeTrack(out, f.fits.female);
  }
  return Uint8Array.from(out);
}

export function decodeMotion(bytes: Uint8Array): Motion {
  let o = 0;
  const byte = () => {
    const b = bytes[o++];
    if (b === undefined) throw new Error("The motion is cut short.");
    return b;
  };
  const track = (widths: readonly number[]): Track => {
    const width = byte();
    const steps = byte();
    const count = byte();
    if (!widths.includes(width) || count === 0 || steps === 0)
      throw new Error("The motion is broken.");
    const keys = Uint8Array.from({ length: count }, byte);
    if (keys.some((k, i) => (i === 0 ? k !== 0 : k <= (keys[i - 1] as number))))
      throw new Error("The motion's moments are out of order.");
    if ((keys[count - 1] as number) >= steps)
      throw new Error("The motion's moments are out of order.");
    const still = Array.from({ length: Math.ceil(width / 8) }, byte);
    const values = new Float32Array(width * count);
    for (let c = 0; c < width; c++) {
      const once = ((still[c >> 3] as number) >> (c & 7)) & 1;
      let v = 0;
      for (let k = 0; k < count; k++) {
        if (k === 0 || !once) v = ((v + byte() + byte() * 256) << 16) >> 16;
        values[k * width + c] = v / UNIT;
      }
    }
    return { width, steps, keys, values };
  };
  if (byte() !== VERSION)
    throw new Error("The motion is from another version.");
  const stand = STANDS[byte()];
  const hands = HANDS[byte()];
  const seconds = (byte() + byte() * 256) / 1000;
  if (!stand || !hands || seconds === 0)
    throw new Error("The motion is broken.");
  const forms = Array.from({ length: byte() }, (): Form => {
    const id = String.fromCharCode(...Array.from({ length: byte() }, byte));
    return {
      id,
      moves: track([ONE_SIDED, TWO_SIDED]),
      fits: { male: track([FIT]), female: track([FIT]) },
    };
  });
  if (forms.length === 0 || o !== bytes.length)
    throw new Error("The motion is broken.");
  return { stand, hands, seconds, forms };
}

/**
 * The numbers at `u` of the rep, 0 to 1 and around again. The curve goes
 * through every key without a corner, also where the rep starts over.
 */
export function sampleTrack(t: Track, u: number, out: Float32Array) {
  const { keys, steps, values, width } = t;
  const n = keys.length;
  const at = (u - Math.floor(u)) * steps;
  let i = n - 1;
  while (i > 0 && (keys[i] as number) > at) i--;
  const key = (k: number) =>
    (keys[((k % n) + n) % n] as number) + Math.floor(k / n) * steps;
  const row = (k: number) => (((k % n) + n) % n) * width;
  const [t0, t1, t2, t3] = [key(i - 1), key(i), key(i + 1), key(i + 2)];
  const [r0, r1, r2, r3] = [row(i - 1), row(i), row(i + 1), row(i + 2)];
  const h = t2 - t1;
  const s = (at - t1) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  for (let c = 0; c < width; c++) {
    const a = values[r1 + c] as number;
    const b = values[r2 + c] as number;
    const da = ((b - (values[r0 + c] as number)) / (t2 - t0)) * h;
    const db = (((values[r3 + c] as number) - a) / (t3 - t1)) * h;
    out[c] =
      (2 * s3 - 3 * s2 + 1) * a +
      (s3 - 2 * s2 + s) * da +
      (3 * s2 - 2 * s3) * b +
      (s3 - s2) * db;
  }
}
