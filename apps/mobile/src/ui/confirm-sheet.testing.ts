import { fireEvent, screen, within } from "@testing-library/react-native";

/** The open question's title and message, or null when nothing is asked. */
export function askedOnSheet(): { title: string; message?: string } | null {
  const sheet = screen.queryByTestId("confirm-sheet");
  if (!sheet) return null;
  const [title = "", message] = within(sheet)
    .getAllByText(/./)
    .slice(0, -2) // Cancel and the action.
    .map((text) => String(text.props.children));
  return message === undefined ? { title } : { title, message };
}

/** Presses `button` on the open question. */
export async function answerSheet(button: string) {
  const sheet = within(await screen.findByTestId("confirm-sheet"));
  await fireEvent.press(sheet.getByRole("button", { name: button }));
}
