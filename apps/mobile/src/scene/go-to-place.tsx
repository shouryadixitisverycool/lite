import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import type { Place } from "./space-screen";

/**
 * History, routines and friends are places in the space, not screens. Their
 * old paths still work: each goes home and points the camera.
 */
export function GoToPlace({ at }: { at: Place }) {
  const router = useRouter();
  const { added } = useLocalSearchParams<{ added?: string }>();
  const went = useRef(false);
  useEffect(() => {
    if (went.current) return;
    went.current = true;
    router.dismissTo({
      pathname: "/",
      params: { at, n: String(Date.now()), ...(added && { added }) },
    });
  }, [router, at, added]);
  return null;
}
