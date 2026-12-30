import { expect, it } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import { Dimensions, StyleSheet } from "react-native";
import { DeltaStrip } from "./components";

it("shows a plain 0 and says it as no change", async () => {
  await render(
    <DeltaStrip
      items={[
        { label: "Sets", value: "0", trend: 0 },
        { label: "Reps", value: "+4", trend: 1 },
        { label: "Change", value: "0%", trend: 0 },
      ]}
    />,
  );
  expect(screen.getByText("0")).toBeTruthy();
  expect(screen.getByLabelText("Sets, no change")).toBeTruthy();
  expect(screen.getByLabelText("Reps +4")).toBeTruthy();
  expect(screen.getByLabelText("Change 0%")).toBeTruthy();
});

it("wraps with large text, and stays on one line at the normal size", async () => {
  const before = Dimensions.get("window");
  const wrap = () =>
    StyleSheet.flatten(
      screen.getByLabelText("Volume +120 kg").parent?.props.style,
    ).flexWrap;
  try {
    await act(() => Dimensions.set({ window: { ...before, fontScale: 1 } }));
    await render(
      <DeltaStrip items={[{ label: "Volume", value: "+120 kg", trend: 1 }]} />,
    );
    expect(wrap()).toBeUndefined();
    await act(() => Dimensions.set({ window: { ...before, fontScale: 2 } }));
    expect(wrap()).toBe("wrap");
  } finally {
    await act(() => Dimensions.set({ window: before }));
  }
});
