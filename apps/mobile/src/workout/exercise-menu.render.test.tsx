import { expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, Platform } from "react-native";
import { ExerciseMenu } from "./exercise-menu";

const note = { value: "", onCommit: async () => true };
const onMove = jest.fn((_: -1 | 1): number | null => null);

it("shows a pick at once, and later what another phone changes", async () => {
  let saved = () => {};
  const onRest = jest.fn(
    (_: number | null) =>
      new Promise<void>((resolve) => {
        saved = resolve;
      }),
  );
  const menu = (rest: number) => (
    <ExerciseMenu
      name="Squat"
      index={0}
      count={2}
      rest={rest}
      defaultRest={90}
      onRest={onRest}
      notes={{ always: note, today: note }}
      onDetails={() => {}}
      onMove={onMove}
      onRemove={() => {}}
      onClose={() => {}}
    />
  );
  await render(menu(180));
  const less = () =>
    fireEvent.press(screen.getByRole("button", { name: "15 seconds less" }));
  await less();
  await less();
  // Neither has saved, and the second counts from the first.
  expect(onRest.mock.calls).toEqual([[165], [150]]);
  await screen.rerender(menu(150));
  await act(async () => saved());
  await screen.rerender(menu(240));
  expect(screen.getByRole("button", { name: "Rest, 4 minutes" })).toBeTruthy();
});

it("says where two quick moves end on iOS, before the first one is read back", async () => {
  const say = jest
    .spyOn(AccessibilityInfo, "announceForAccessibility")
    .mockImplementation(() => {});
  onMove.mockReturnValueOnce(2).mockReturnValueOnce(3);
  await render(
    <ExerciseMenu
      name="Squat"
      index={0}
      count={4}
      rest={180}
      defaultRest={90}
      onRest={async () => {}}
      notes={{ always: note, today: note }}
      onDetails={() => {}}
      onMove={onMove}
      onRemove={() => {}}
      onClose={() => {}}
    />,
  );
  // Once it's open, since sheets take turns there.
  const os = jest.replaceProperty(Platform, "OS", "ios");
  const down = () =>
    fireEvent.press(screen.getByRole("button", { name: "Move Squat down" }));
  await down();
  await down();
  await fireEvent.press(
    screen.getByRole("button", { name: "Back to default, 1:30" }),
  );
  expect(say.mock.calls).toEqual([
    ["2 of 4"],
    ["3 of 4"],
    ["Default, 1 minute 30 seconds"],
  ]);
  os.restore();
});
