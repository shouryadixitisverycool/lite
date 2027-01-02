import { expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ExerciseMenu } from "./exercise-menu";

const note = { value: "", onCommit: async () => true };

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
      onOrder={() => {}}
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

it("closes the note box when you leave it blank, but not when you pick how long it stays", async () => {
  await render(
    <ExerciseMenu
      name="Squat"
      index={0}
      count={2}
      rest={null}
      defaultRest={90}
      onRest={async () => {}}
      notes={{ always: note, today: note }}
      onDetails={() => {}}
      onOrder={() => {}}
      onRemove={() => {}}
      onClose={() => {}}
    />,
  );
  await fireEvent.press(screen.getByRole("button", { name: "Add note" }));
  await fireEvent(screen.getByLabelText("Note for every time"), "focus");
  await fireEvent.press(screen.getByRole("tab", { name: "Today only" }));
  const today = screen.getByLabelText("Note for today");
  await fireEvent(today, "focus");
  await fireEvent(today, "blur");
  expect(screen.queryByLabelText("Note for today")).toBeNull();
  expect(screen.getByRole("button", { name: "Add note" })).toBeTruthy();
});
