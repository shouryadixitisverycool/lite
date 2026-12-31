import type { ViewInstance } from "react-native";

/**
 * The size of a view right after React placed it, before anything is drawn. Null where that
 * can't be read. Don't ask while a transform is on it, which this would count.
 */
export function sizeOf(
  view: ViewInstance | null | undefined,
): { width: number; height: number } | null {
  const box = view?.getBoundingClientRect?.();
  return box && box.height > 0 ? box : null;
}
