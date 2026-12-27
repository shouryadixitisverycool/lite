// The recorded movements. Each one is only read when someone first does it.
import { MOTION_DATA } from "./data";
import { decodeMotion, type Form, type Motion } from "./format";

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
