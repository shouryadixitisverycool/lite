import { expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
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
