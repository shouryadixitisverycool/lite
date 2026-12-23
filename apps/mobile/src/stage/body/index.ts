// The body behind the figures: its shape, bones, hair and face. The rest of
// the app only knows what is exported here, so another body can replace it.
export { type FaceLook, NO_WARP, plainFace } from "./face";
export { PAINT, WARP } from "./face-glsl";
export type { Figure } from "./figure-data";
export {
  bytes,
  corners,
  figureMesh,
  STRIDE,
  unpack,
} from "./figure-mesh";
export { HAIR_INDICES, HAIR_PARTS, HAIR_VERTICES } from "./hair-data";
export { HEADS, type HeadShape } from "./heads";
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
