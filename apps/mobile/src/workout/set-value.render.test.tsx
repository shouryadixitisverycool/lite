import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import { strayColors } from "@/ui/theme-check";
import { SetValue } from "./set-value";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));
jest.mock("@/ui/system-colors", () => ({
  readSystemColors: () => require("@/ui/wallpaper-colors").WALLPAPER,
}));

const DONE = "2026-12-20T10:00:00.000Z";
const set = {
  weightG: 20_000,
  reps: 8,
  durationS: null,
  distanceM: null,
};

describe("SetValue", () => {
  it("shows an even set's numbers as one", async () => {
    await render(<SetValue set={set} unit="kg" />);
    expect(screen.getByText("20 kg × 8")).toBeTruthy();
    expect(screen.queryByText("L")).toBeNull();
  });

  it("reads each side of a split set as one item, left first", async () => {
    await render(
      <SetValue
        set={{
          ...set,
          side: "right",
          completedAt: DONE,
          otherWeightG: 22_500,
          otherReps: 7,
          otherCompletedAt: DONE,
        }}
        unit="kg"
      />,
    );
    expect(
      screen
        .getAllByLabelText(/^(Left|Right), /)
        .map((side) => side.props.accessibilityLabel),
    ).toEqual(["Left, 22.5 kg × 7", "Right, 20 kg × 8"]);
    // Past workouts and friends' workouts both draw their sets with this.
    expect(await strayColors()).toEqual([]);
  });
});
