import { expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions, Pressable, StyleSheet, Text, View } from "react-native";
import { Popover, usePopover } from "./popover";
import { addQuestionHost, confirmAction, dropQuestion } from "./question";

const card = () =>
  StyleSheet.flatten(screen.getByTestId("popover").props.style);

it("sits under its button, and closes on a tap outside and on back", async () => {
  const onClose = jest.fn();
  await render(
    <Popover spot={{ top: 60, right: 12 }} onClose={onClose}>
      <Text>Inside</Text>
    </Popover>,
  );
  expect(card()).toMatchObject({ top: 60, right: 12 });
  await fireEvent.press(screen.getByText("Inside"));
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await fireEvent(screen.root as never, "requestClose");
  expect(onClose).toHaveBeenCalledTimes(2);
});

function Menu() {
  const menu = usePopover();
  return (
    <>
      <Pressable ref={menu.button} onPress={menu.open}>
        <Text>Open</Text>
      </Pressable>
      <Popover spot={menu.spot} onClose={menu.close}>
        <Text>Inside</Text>
      </Popover>
    </>
  );
}

it("opens under the button it measures, lined up with its right edge", async () => {
  const { width } = Dimensions.get("window");
  const measure = jest
    .spyOn(
      View.prototype as unknown as {
        measureInWindow: (done: (...at: number[]) => void) => void;
      },
      "measureInWindow",
    )
    .mockImplementation((done) => done(width - 60, 30, 48, 48));
  try {
    await render(<Menu />);
    expect(screen.queryByText("Inside")).toBeNull();
    await fireEvent.press(screen.getByText("Open"));
    // 4 over the button's touch area.
    expect(card()).toMatchObject({ top: 74, right: 12 });
  } finally {
    measure.mockRestore();
  }
});

it("moves up when it would run off the bottom", async () => {
  await render(
    <Popover spot={{ top: 600, right: 12 }} onClose={() => {}}>
      <Text>Inside</Text>
    </Popover>,
  );
  const popover = screen.getByTestId("popover");
  const layout = (height: number) => ({
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height } },
  });
  await fireEvent(popover.parent as never, "layout", layout(700));
  await fireEvent(popover, "layout", layout(200));
  expect(card().top).toBe(700 - 8 - 200);
});

it("steps aside while a question is up", async () => {
  const removeHost = addQuestionHost();
  try {
    await render(
      <Popover spot={{ top: 60, right: 12 }} onClose={() => {}}>
        <Text>Inside</Text>
      </Popover>,
    );
    await act(
      async () => void confirmAction({ title: "Sure?", confirm: "Yes" }),
    );
    expect(screen.queryByText("Inside")).toBeNull();
    await act(async () => dropQuestion());
    expect(screen.getByText("Inside")).toBeTruthy();
  } finally {
    removeHost();
  }
});
