import { expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import { StatRow } from "./components";

it("draws a wider space before a big volume's unit, and says it plainly", async () => {
  await render(<StatRow stats={[{ label: "Volume", value: "140.8k kg" }]} />);
  expect(
    screen.getByText("140.8k\u00a0 kg", { normalizer: (text) => text }),
  ).toBeTruthy();
  expect(screen.getByLabelText("Volume: 140.8k kg")).toBeTruthy();
});
