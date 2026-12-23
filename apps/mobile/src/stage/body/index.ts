// The human figure, and all the rest of the app knows about it. Nothing outside
// this folder imports from inside it, so another model replaces it by exporting
// the same things:
//
// - figureMesh: the skinned body, 16 bytes a vertex (figure-data.ts has the layout).
//   Each vertex names its muscle, in the order of core's MUSCLES.
// - ANCHORS: a point on each muscle, for labels.
// - pose, solveRig and the bones: joint angles in, bone matrices out. The moves
//   in ../moves.ts are written in these angles.
// - HEADS: the head shapes people are told apart by.
//
// This one is a placeholder from the redesign it came with.
export { ANCHORS } from "./figure-data";
export { figureMesh, STRIDE } from "./figure-mesh";
export {
  ANKLE,
  BONE,
  BONES,
  POSE_KEYS,
  POSE_SIZE,
  type Pose,
  pose,
  type Rig,
  solveRig,
} from "./skeleton";

export const HEADS = [
  "ball",
  "block",
  "egg",
  "drop",
  "pebble",
  "ring",
] as const;
export type HeadShape = (typeof HEADS)[number];
