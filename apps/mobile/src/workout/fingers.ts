interface Finger {
  identifier: number;
}

/**
 * The fingers still on the lift after a touch event, given those `held` before
 * it. A browser's touch lists aren't arrays, so they have no `map` or `some`.
 */
export function fingersLeft(
  held: readonly Finger["identifier"][],
  event: { touches: ArrayLike<Finger>; changedTouches: ArrayLike<Finger> },
  down: boolean,
): Finger["identifier"][] {
  const ids = (list: ArrayLike<Finger>) =>
    Array.from(list, (t) => t.identifier);
  const onScreen = ids(event.touches);
  return [...held, ...(down ? ids(event.changedTouches) : [])].filter((id) =>
    onScreen.includes(id),
  );
}
