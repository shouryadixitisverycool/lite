// The recorded movements. Each one is only read when someone first does it.
import { MOTION_DATA } from "./data";
import { decodeMotion, type Form, type Motion, sampleTrack } from "./format";

export { MOTION_LICENSE } from "./data";
export { poseAt } from "./play";

export type MotionName = keyof typeof MOTION_DATA;
export interface MotionSpec {
  name: MotionName;
  /** A form's id. Left out, it's the correct one. */
  form?: string | undefined;
}

const read = new Map<MotionName, Motion>();

export function motionOf(name: MotionName): Motion {
  let m = read.get(name);
  if (!m) {
    m = decodeMotion(
      Uint8Array.from(atob(MOTION_DATA[name]), (c) => c.charCodeAt(0)),
    );
    read.set(name, m);
  }
  return m;
}

/** The form asked for, or the correct one. */
export const formOf = (motion: Motion, id: string | undefined): Form =>
  motion.forms.find((f) => f.id === id) ?? (motion.forms[0] as Form);

/** The moment that shows a form best: where a mistake is furthest from the correct one, or else the far end of the rep. */
export function tellingMoment(motion: Motion, form: Form): number {
  const good = motion.forms[0] as Form;
  const [a, b] = [good, form].map((f) => new Float32Array(f.moves.width)) as [
    Float32Array,
    Float32Array,
  ];
  let best = 0.5;
  let most = 0;
  if (form !== good)
    for (let i = 0; i < 40; i++) {
      sampleTrack(good.moves, i / 40, a);
      sampleTrack(form.moves, i / 40, b);
      const far = a.reduce((sum, v, c) => sum + (v - (b[c] ?? v)) ** 2, 0);
      if (far > most) {
        most = far;
        best = i / 40;
      }
    }
  return best;
}
