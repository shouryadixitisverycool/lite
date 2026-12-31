import { expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { FinishedMenu, WorkoutMenu } from "./workout-menu";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: () => {} }) }));
jest.mock("@/friends/use-training-count", () => ({
  useTrainingCount: () => null,
}));

it("saves a tap on the choice it already shows, which can be behind the last tap or another phone", async () => {
  const onPrivate = jest.fn();
  await render(
    <WorkoutMenu
      spot={{ top: 60, right: 8 }}
      notes={null}
      noteField={{ onCommit: async () => true }}
      isPrivate
      onPrivate={onPrivate}
      onAddExercise={null}
      onDiscard={() => {}}
      onClose={() => {}}
    />,
  );
  // Changed your mind before the first tap is saved and read back.
  await fireEvent.press(screen.getByRole("tab", { name: "Friends see it" }));
  await fireEvent.press(screen.getByRole("tab", { name: "Only me" }));
  expect(onPrivate.mock.calls).toEqual([[false], [true]]);
});

it("has nothing to save from a finished workout without a logged set", async () => {
  const menu = (onSave: (() => void) | null) => (
    <FinishedMenu
      spot={{ top: 60, right: 8 }}
      isPrivate={false}
      onPrivate={() => {}}
      onSave={onSave}
      onDelete={() => {}}
      onClose={() => {}}
    />
  );
  await render(menu(() => {}));
  expect(screen.getByRole("button", { name: "Save as routine" })).toBeTruthy();
  await screen.rerender(menu(null));
  expect(screen.queryByRole("button", { name: "Save as routine" })).toBeNull();
  expect(screen.getByRole("button", { name: "Delete workout" })).toBeTruthy();
});
