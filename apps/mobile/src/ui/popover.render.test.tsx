import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useRef } from "react";
import {
  AccessibilityInfo,
  Animated,
  DeviceEventEmitter,
  Dimensions,
  I18nManager,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
  type ViewInstance,
} from "react-native";
import { WindowBottomInset } from "./bottom-sheet";
import { ConfirmHost } from "./confirm-sheet";
import { Popover, type Spot, useBeside, usePopover } from "./popover";
import { Pressable } from "./pressable";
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

type Box = [x: number, y: number, width: number, height: number];

/** What the button and its row answer, in the order `usePopover` asks. */
const measures = (...boxes: Box[]) => {
  const spy = jest.spyOn(
    View.prototype as unknown as {
      measureInWindow: (done: (...box: Box) => void) => void;
    },
    "measureInWindow",
  );
  for (const box of boxes) spy.mockImplementationOnce((done) => done(...box));
};

function Menu({ inRow = false }: { inRow?: boolean }) {
  const menu = usePopover();
  return (
    <>
      <View ref={inRow ? menu.row : undefined}>
        <Pressable ref={menu.button} onPress={menu.open}>
          <Text>Open</Text>
        </Pressable>
      </View>
      <Popover spot={menu.spot} onClose={menu.close}>
        <Text>Inside</Text>
      </Popover>
    </>
  );
}

/** Its button is in the stack's own header. */
function InHeader() {
  const menu = usePopover();
  return (
    <View ref={menu.page}>
      <Pressable onPress={() => menu.openUnderHeader(64)}>
        <Text>Open</Text>
      </Pressable>
      <Popover spot={menu.spot} onClose={menu.close}>
        <Text>Inside</Text>
      </Popover>
    </View>
  );
}

/** Its button can be anywhere on the page. */
function MenuBeside() {
  const menu = useBeside();
  const button = useRef<ViewInstance>(null);
  return (
    <>
      <Pressable ref={button} onPress={() => menu.open(button.current)}>
        <Text>Open</Text>
      </Pressable>
      <Popover spot={menu.spot} onClose={menu.close}>
        <Text>Inside</Text>
      </Popover>
    </>
  );
}

const { width, height } = Dimensions.get("window");
const { OS } = Platform;
const { isRTL } = I18nManager;
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  Platform.OS = OS;
  I18nManager.isRTL = isRTL;
});

it("opens under the button it measures, lined up with its right edge", async () => {
  measures([width - 60, 30, 48, 48]);
  const dismiss = jest.spyOn(Keyboard, "dismiss");
  await render(<Menu />);
  expect(screen.queryByText("Inside")).toBeNull();
  await fireEvent.press(screen.getByText("Open"));
  // 4 over the button's touch area.
  expect(card()).toMatchObject({ top: 74, right: 12 });
  // Its window wouldn't hear of a keyboard that's already up.
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it("clears a row that's taller than its button", async () => {
  measures([width - 60, 30, 48, 48], [4, 20, width - 8, 70]);
  await render(<Menu inRow />);
  await fireEvent.press(screen.getByText("Open"));
  expect(card()).toMatchObject({ top: 94, right: 12 });
});

it("opens under the stack's header, and in the browser where the page starts", async () => {
  // The demo's bar is 40 tall.
  measures([0, 104, width, height - 104]);
  const dismiss = jest.spyOn(Keyboard, "dismiss");
  await render(<InHeader />);
  await fireEvent.press(screen.getByText("Open"));
  expect(card()).toMatchObject({ top: 68, right: 8 });
  expect(dismiss).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  Platform.OS = "web";
  await fireEvent.press(screen.getByText("Open"));
  expect(card()).toMatchObject({ top: 108, right: 8 });
});

it("keeps its width right to left, where the button is at the left", async () => {
  I18nManager.isRTL = true;
  measures([4, 30, 44, 48], [4, 20, width - 8, 70]);
  await render(<Menu inRow />);
  await fireEvent.press(screen.getByText("Open"));
  // React Native turns `right` into `left` there.
  expect(card()).toMatchObject({
    top: 94,
    right: 8,
    maxWidth: width - 16,
    transformOrigin: "top left",
  });
});

it("keeps the system bar free once, and not over the keyboard", async () => {
  await render(
    <WindowBottomInset.Provider value={48}>
      <Popover spot={{ top: 60, right: 12 }} onClose={() => {}}>
        <Text>Inside</Text>
      </Popover>
    </WindowBottomInset.Provider>,
  );
  const room = (h: number) =>
    fireEvent(screen.getByTestId("popover").parent as never, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width, height: h } },
    });
  await room(height);
  expect(card().maxHeight).toBe(height - 8 - 48 - 8);
  await room(height - 300);
  expect(card().maxHeight).toBe(height - 300 - 8 - 8);
});

it("doesn't grow with reduced motion", async () => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  measures([width - 60, 30, 48, 48]);
  // The button has asked the system by the time the menu opens.
  await render(<Menu />);
  const spring = jest.spyOn(Animated, "spring");
  await fireEvent.press(screen.getByText("Open"));
  expect(screen.getByText("Inside")).toBeTruthy();
  expect(spring).not.toHaveBeenCalled();
});

it("on iOS, leaves before a question it asked opens", async () => {
  Platform.OS = "ios";
  jest.useFakeTimers();
  const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
  const show = (spot: Spot | null) => (
    <>
      <Popover spot={spot} onClose={() => {}}>
        <Text>Inside</Text>
      </Popover>
      <ConfirmHost />
    </>
  );
  await render(show({ top: 60, right: 12 }));
  await pass(1000);
  expect(screen.getByText("Inside")).toBeTruthy();
  await screen.rerender(show(null));
  await act(async () => void confirmAction({ title: "Sure?", confirm: "Yes" }));
  await pass(400);
  expect(screen.queryByText("Sure?")).toBeNull();
  await pass(200);
  expect(screen.getByText("Sure?")).toBeTruthy();
  await act(async () => dropQuestion());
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

describe("beside its button", () => {
  /** Opens it from a button there, with a card that tall. */
  const open = async (box: Box, tall: number) => {
    measures(box);
    await render(<MenuBeside />);
    await fireEvent.press(screen.getByText("Open"));
    await layOut(tall);
  };
  const layOut = (tall: number) =>
    fireEvent(screen.getByTestId("popover"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 320, height: tall } },
    });

  it("goes under it, from its left edge", async () => {
    await open([12, 200, 48, 48], 180);
    expect(card()).toMatchObject({
      top: 244,
      left: 12,
      width: 320,
      transformOrigin: "top left",
    });
  });

  it("lines up with its right edge at the right of the screen", async () => {
    await open([width - 60, 200, 48, 48], 180);
    expect(card()).toMatchObject({
      left: width - 12 - 320,
      transformOrigin: "top right",
    });
  });

  it("goes over it with no room under it, and stays there as it grows", async () => {
    await open([12, height - 120, 48, 48], 180);
    const over = { bottom: 116, transformOrigin: "bottom left" };
    expect(card()).toMatchObject(over);
    expect(card().top).toBeUndefined();
    await layOut(60);
    expect(card()).toMatchObject(over);
  });

  it("moves up over it when neither side has room", async () => {
    await open([12, height / 2, 48, 48], height - 100);
    expect(card().top).toBe(height - 8 - (height - 100));
  });

  it("is where its button is right to left too", async () => {
    I18nManager.isRTL = true;
    await open([width - 60, 200, 48, 48], 180);
    // React Native turns `right` into `left` there.
    expect(card()).toMatchObject({
      right: width - 12 - 320,
      transformOrigin: "top right",
    });
    expect(card().left).toBeUndefined();
  });

  it("waits for the keyboard to go before it looks where its button is", async () => {
    jest.useFakeTimers();
    jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    measures([12, 200, 48, 48]);
    await render(<MenuBeside />);
    await fireEvent.press(screen.getByText("Open"));
    expect(dismiss).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.queryByText("Inside")).toBeNull();
    await act(async () => {
      DeviceEventEmitter.emit("keyboardDidHide");
      jest.advanceTimersByTime(20);
    });
    expect(screen.getByText("Inside")).toBeTruthy();
  });

  it("opens all the same when the keyboard never says it went", async () => {
    jest.useFakeTimers();
    jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
    measures([12, 200, 48, 48]);
    await render(<MenuBeside />);
    await fireEvent.press(screen.getByText("Open"));
    await act(async () => jest.advanceTimersByTime(700));
    expect(screen.getByText("Inside")).toBeTruthy();
  });

  it("goes by the last tap when an older one is measured late", async () => {
    const answers: ((...box: Box) => void)[] = [];
    jest
      .spyOn(
        View.prototype as unknown as {
          measureInWindow: (done: (...box: Box) => void) => void;
        },
        "measureInWindow",
      )
      .mockImplementation((done) => void answers.push(done));
    await render(<MenuBeside />);
    await fireEvent.press(screen.getByText("Open"));
    await fireEvent.press(screen.getByText("Open"));
    await act(async () => answers[1]?.(12, 300, 48, 48));
    await act(async () => answers[0]?.(12, 200, 48, 48));
    await layOut(180);
    expect(card().top).toBe(344);
  });
});
