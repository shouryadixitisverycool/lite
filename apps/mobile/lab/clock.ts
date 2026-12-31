// Import this before anything that could read the time.
import { labState } from "./state";

/** The clock starts at `now` and runs on from there. */
const RealDate = Date;
const shift = new RealDate(labState().now).getTime() - RealDate.now();

class LabDate extends RealDate {
  constructor(...args: [] | [number]) {
    if (args.length === 0) super(RealDate.now() + shift);
    else super(...args);
  }
  static override now() {
    return RealDate.now() + shift;
  }
}
if (Number.isFinite(shift)) globalThis.Date = LabDate as DateConstructor;
