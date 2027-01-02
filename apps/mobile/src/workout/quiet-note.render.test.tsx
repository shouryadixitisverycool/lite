import { expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { DeviceEventEmitter, TextInput } from "react-native";
import { QuietNote } from "./quiet-note";

const onCommit = jest.fn((_: string) => {});

function Page({ start = "", saves = true }) {
  const [note, setNote] = useState(start);
  return (
    <QuietNote
      addLabel="Add a note for Row"
      label="Row note"
      placeholder="Note"
      value={note}
      onCommit={async (text) => {
        onCommit(text);
        if (saves) setNote(text);
        return saves;
      }}
    />
  );
}
const add = () => screen.queryByRole("button", { name: "Add a note for Row" });
const field = () => screen.queryByLabelText("Row note");

it("is a small button until you write one", async () => {
  await render(<Page />);
  expect(field()).toBeNull();
  await fireEvent.press(add() as never);
  // You can type right away.
  expect(field()?.props.autoFocus).toBe(true);
  await fireEvent(field() as never, "focus");
  await fireEvent.changeText(field() as never, "Seat at 4");
  await fireEvent(field() as never, "blur");
  expect(onCommit).toHaveBeenLastCalledWith("Seat at 4");
  expect(field()?.props.value).toBe("Seat at 4");
  expect(add()).toBeNull();
});

it("goes back to the button when you leave it blank", async () => {
  await render(<Page />);
  await fireEvent.press(add() as never);
  await fireEvent(field() as never, "focus");
  await fireEvent(field() as never, "blur");
  expect(field()).toBeNull();
  expect(add()).toBeTruthy();
});

it("stays a field while you clear a note, and is the button once you leave", async () => {
  await render(<Page start="Seat at 4" />);
  await fireEvent(field() as never, "focus");
  await fireEvent.changeText(field() as never, "");
  expect(field()).toBeTruthy();
  await fireEvent(field() as never, "blur");
  expect(onCommit).toHaveBeenLastCalledWith("");
  expect(add()).toBeTruthy();
});

it("goes back to the button when it can't save", async () => {
  await render(<Page saves={false} />);
  await fireEvent.press(add() as never);
  await fireEvent(field() as never, "focus");
  await fireEvent.changeText(field() as never, "Seat at 4");
  await fireEvent(field() as never, "blur");
  expect(await screen.findByLabelText("Add a note for Row")).toBeTruthy();
});

it("doesn't open the keyboard for a note you have, or one that comes in", async () => {
  await render(<Page start="Seat at 4" />);
  expect(field()?.props.autoFocus).toBe(false);
  await screen.unmount();
  const note = (value: string) => (
    <QuietNote
      addLabel="Add a note for Row"
      label="Row note"
      placeholder="Note"
      value={value}
      onCommit={async () => true}
    />
  );
  await render(note(""));
  await screen.rerender(note("Seat at 4"));
  expect(field()?.props.autoFocus).toBe(false);
  // Another phone clears it.
  await screen.rerender(note(""));
  expect(add()).toBeTruthy();
});

it("leaves the field when Android's back hides the keyboard", async () => {
  await render(<Page />);
  await fireEvent.press(add() as never);
  await fireEvent(field() as never, "focus");
  const blur = jest.fn();
  jest
    .spyOn(TextInput.State, "currentlyFocusedInput")
    .mockReturnValue({ blur } as never);
  await act(async () => void DeviceEventEmitter.emit("keyboardDidHide"));
  expect(blur).toHaveBeenCalledTimes(1);
});
