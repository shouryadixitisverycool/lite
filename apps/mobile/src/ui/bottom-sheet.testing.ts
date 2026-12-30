import { act, screen } from "@testing-library/react-native";
import { createGestureController } from "react-native-gesture-handler/jest-utils";

/**
 * Drags the open sheet down by `dy` and lets go at `velocity`, in points a
 * second. Nothing happens on a sheet that doesn't drag, as on a phone. It
 * can't see who wins a touch, so what a drag shares with a list or a text
 * field needs a phone.
 */
export async function dragSheet(
  dy: number,
  { velocity = 0, cancel = false } = {},
) {
  const finger = createGestureController("sheet-drag");
  await act(async () => {
    finger.begin({});
    finger.activate({ translationY: 0, velocityY: 0 });
    finger.update({ translationY: dy, velocityY: velocity });
    if (cancel) finger.cancel({ translationY: dy, velocityY: velocity });
    else finger.end({ translationY: dy, velocityY: velocity });
  });
}

/** Whether the open sheet shows that it drags. */
export const sheetDrags = () =>
  screen.queryByTestId("sheet-grabber", { includeHiddenElements: true }) !==
  null;
