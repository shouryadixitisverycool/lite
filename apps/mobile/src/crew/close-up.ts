import { useEffect, useMemo } from "react";
import type { CameraSpec } from "@/stage/engine";
import { stage } from "@/stage/stage";
import { muscleIndex } from "./heat";

/** Steps in to a chosen muscle, turning the body if it's on the other side. Back out when it's cleared. */
export function useCloseUp(
  id: string,
  muscle: string | null,
  camera: CameraSpec,
): CameraSpec {
  const m = muscle === null ? -1 : muscleIndex(muscle);
  useEffect(() => {
    if (m >= 0 && stage.muscleAt(id, m)?.seen === false) stage.flip(id);
  }, [id, m]);
  return useMemo(() => {
    const spot = m < 0 ? null : stage.muscleAt(id, m);
    if (!spot) return camera;
    return {
      ...camera,
      at: [camera.at[0], Math.max(0.5, Math.min(1.5, spot.y)), camera.at[2]],
      height: 1.2,
      width: 0.95,
    };
  }, [camera, id, m]);
}
