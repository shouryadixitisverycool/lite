import { describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import { useEffect, useRef } from "react";
import { type LoaderProps, useLoader } from "./loader";
import { stage } from "./stage";

const BOX = { width: 360, height: 300 };

function Shelf(p: Pick<LoaderProps, "ownGrams" | "onLive">) {
  const origin = useRef({ x: 0, y: 0 });
  const { nodes, controls } = useLoader({
    exerciseId: "curl",
    id: "set",
    equipment: "dumbbell",
    kind: "weightReps",
    unit: "kg",
    grams: 20_000,
    lastGrams: null,
    racked: false,
    box: BOX,
    origin,
    onWeight: async () => true,
    ...p,
  });
  useEffect(() => stage.set(nodes), [nodes]);
  return controls;
}

describe("loading a weight", () => {
  it("keeps the weight under a finger when a sync adds one to the shelf", async () => {
    const onLive = jest.fn();
    const view = await render(<Shelf ownGrams={[]} onLive={onLive} />);
    let at = 0;
    let last = 200;
    const touch = (x: number) => {
      at += 16;
      const from = last;
      last = x;
      return {
        nativeEvent: { pageX: x, pageY: 150, touches: [{}] },
        touchHistory: {
          touchBank: [
            {
              touchActive: true,
              startPageX: 200,
              startPageY: 150,
              startTimeStamp: 0,
              previousPageX: from,
              previousPageY: 150,
              previousTimeStamp: at - 16,
              currentPageX: x,
              currentPageY: 150,
              currentTimeStamp: at,
            },
          ],
          numberActiveTouches: 1,
          indexOfSingleActiveTouch: 0,
          mostRecentTimeStamp: at,
        },
      };
    };
    const area = () => screen.getByLabelText("Weight").props;
    await act(async () => {
      area().onStartShouldSetResponder(touch(200));
      area().onResponderGrant(touch(200));
      for (const x of [230, 280, 330]) area().onResponderMove(touch(x));
    });
    const picked = onLive.mock.lastCall?.[0] as number;
    expect(picked).toBeLessThan(20_000);
    await view.rerender(<Shelf ownGrams={[1_300]} onLive={onLive} />);
    await act(async () => area().onResponderRelease(touch(330)));
    expect(onLive.mock.lastCall).toEqual([picked]);
    expect(area().accessibilityValue.text).toBe(`${picked / 1000} kg`);
  });
});
