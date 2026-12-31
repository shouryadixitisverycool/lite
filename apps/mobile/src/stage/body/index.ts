// The body behind the figures: its shape, bones, hair and face. The rest of
// the app only knows what is exported here, so another body can replace it.
export {
  getBodyBinary,
  isBodyBinaryLoaded,
  loadBodyBinary,
  unpackVertices,
} from "./body-binary";
export { type FaceLook, NO_WARP, plainFace } from "./face";
export { PAINT, WARP } from "./face-glsl";
export type { Figure } from "./figure-data";
export {
  corners,
  figureMesh,
  STRIDE,
  unpack,
} from "./figure-mesh";
export { HAIR_PARTS } from "./hair-data";
export { HEADS, type HeadShape } from "./heads";
export {
  ANKLE,
  archOf,
  BONE,
  BONES,
  joints,
  POSE_KEYS,
  POSE_SIZE,
  type Pose,
  pose,
  type Rig,
  solveRig,
} from "./skeleton";
