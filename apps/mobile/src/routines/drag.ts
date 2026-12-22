// Pure rules for dragging a routine into a folder. Free of React Native so vitest runs them
// in Node. The "worklet" ones also run on the UI thread, once per frame of a drag.
import type { RoutineFolderView, RoutineSummary, Uuid } from "@lite/core";

/** A section of the list a card can be dropped on: a folder's id, or `UNFILED`. */
export type SectionKey = string;

/** The "My routines" section. Folder ids are UUIDs, so this can't clash with one. */
export const UNFILED: SectionKey = "unfiled";

export const sectionOf = (folderId: Uuid | null): SectionKey =>
  folderId ?? UNFILED;

/** Where a section sits in the list's content. Scrolling doesn't change it. */
export interface SectionBox {
  y: number;
  height: number;
}

/**
 * The section under the finger, or null. `fingerY` is measured from the top of
 * the visible list, so a finger over the header or the tab bar hits nothing.
 */
export function sectionAt(
  boxes: Readonly<Record<SectionKey, SectionBox>>,
  fingerY: number,
  scrollY: number,
  viewportHeight: number,
): SectionKey | null {
  "worklet";
  if (fingerY < 0 || fingerY > viewportHeight) return null;
  const y = fingerY + scrollY;
  for (const key in boxes) {
    const box = boxes[key];
    if (box && y >= box.y && y <= box.y + box.height) return key;
  }
  return null;
}

/** How close to an edge the finger must be before the list scrolls, in points. */
export const EDGE = 88;
/** Points per second with the finger at the edge or past it. */
export const MAX_SCROLL_SPEED = 900;

/**
 * How fast the list scrolls with the finger at `fingerY`, in points per
 * second. Negative is up. It speeds up towards the edge.
 */
export function edgeScrollSpeed(
  fingerY: number,
  viewportHeight: number,
): number {
  "worklet";
  // A short list, like in split screen, keeps a middle where nothing scrolls.
  const edge = Math.min(EDGE, viewportHeight / 4);
  if (edge <= 0) return 0;
  const up = Math.min(1, (edge - fingerY) / edge);
  if (up > 0) return -MAX_SCROLL_SPEED * up * up;
  const down = Math.min(1, (fingerY - (viewportHeight - edge)) / edge);
  if (down > 0) return MAX_SCROLL_SPEED * down * down;
  return 0;
}

/** Keeps a scroll offset between the top and the end of the content. */
export function clampScroll(
  y: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  "worklet";
  return Math.max(0, Math.min(y, contentHeight - viewportHeight));
}

interface ListData {
  folders: readonly Pick<RoutineFolderView, "id">[];
  routines: readonly Pick<RoutineSummary, "id" | "folderId">[];
}

/** The section a routine is listed under, or null if it's gone. A missing folder reads as unfiled. */
export function sectionOfRoutine(
  data: ListData,
  routineId: Uuid,
): SectionKey | null {
  const routine = data.routines.find((r) => r.id === routineId);
  if (!routine) return null;
  const inFolder = data.folders.some((f) => f.id === routine.folderId);
  return inFolder ? sectionOf(routine.folderId) : UNFILED;
}

export type Drop = { kind: "move"; folderId: Uuid | null } | { kind: "back" };

/**
 * What letting go does. `data` is the list as it is now, not as it was at
 * pick-up, because a sync may have moved or deleted either side since.
 */
export function decideDrop(
  data: ListData,
  routineId: Uuid,
  target: SectionKey | null,
): Drop {
  const from = sectionOfRoutine(data, routineId);
  if (from === null || target === null || target === from)
    return { kind: "back" };
  if (target === UNFILED) return { kind: "move", folderId: null };
  const folder = data.folders.find((f) => f.id === target);
  return folder ? { kind: "move", folderId: folder.id } : { kind: "back" };
}
