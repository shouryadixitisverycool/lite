import { fireEvent, screen } from "@testing-library/react-native";

/** An exercise in the open list that puts them in order. */
const inOrder = (name: string) => {
  const row = screen
    .getAllByLabelText(new RegExp(`^${name}, `))
    .find((r) => r.props.accessibilityActions);
  if (!row) throw Error(`No ${name} in the list`);
  return row;
};

/** What a screen reader can do with it. */
export const movesOf = (name: string): string[] =>
  inOrder(name).props.accessibilityActions.map(
    (a: { label: string }) => a.label,
  );

/** Moves it one place, as a screen reader does. */
export const moveTo = (name: string, by: "up" | "down") =>
  fireEvent(inOrder(name), "accessibilityAction", {
    nativeEvent: { actionName: by },
  });
