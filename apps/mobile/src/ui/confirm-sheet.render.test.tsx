import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
} from "react-native";
import { BottomSheet } from "./bottom-sheet";
import { ConfirmHost } from "./confirm-sheet";
import { answerSheet, askedOnSheet } from "./confirm-sheet.testing";
import { type ConfirmOptions, confirmAction } from "./question";

const REVOKE = { title: "Revoke Spare phone?", confirm: "Revoke" };

/** Asks, and records the answer once there is one. */
async function ask(options: ConfirmOptions = REVOKE) {
  const answered = jest.fn();
  await act(async () => {
    void confirmAction(options).then(answered);
  });
  return answered;
}

/** A sheet that is already open, with something in it that asks. */
function Menu({ onAnswer }: { onAnswer: (yes: boolean) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <BottomSheet testID="menu" visible={open} onClose={() => setOpen(false)}>
        <Pressable onPress={() => void confirmAction(REVOKE).then(onAnswer)}>
          <Text>Ask</Text>
        </Pressable>
      </BottomSheet>
      <ConfirmHost />
    </>
  );
}

function Asks() {
  useEffect(() => void confirmAction(REVOKE), []);
  return null;
}

const dim = () =>
  screen.getByTestId("confirm-sheet-scrim", { includeHiddenElements: true });

/**
 * Drags the sheet by `dy`, taking `ms`. False if the sheet doesn't take the drag.
 * On a button, the button has the touch first and the sheet takes it over.
 */
async function drag(
  dy: number,
  { dx = 0, ms = 1000, button = false } = {},
): Promise<boolean> {
  const { props } = screen.getByTestId("confirm-sheet");
  const at = (
    x: number,
    y: number,
    now: number,
    was = { x: 0, y: 0, t: 1 },
  ) => ({
    nativeEvent: { touches: [{}] },
    persist() {},
    touchHistory: {
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: now,
      touchBank: [
        {
          touchActive: true,
          startPageX: 0,
          startPageY: 0,
          startTimeStamp: 1,
          currentPageX: x,
          currentPageY: y,
          currentTimeStamp: now,
          previousPageX: was.x,
          previousPageY: was.y,
          previousTimeStamp: was.t,
        },
      ],
    },
  });
  let took = false;
  await act(async () => {
    const down = at(0, 0, 1);
    props.onStartShouldSetResponderCapture(down);
    if (!button) {
      took = props.onStartShouldSetResponder(down);
      if (!took) return;
      props.onResponderGrant(down);
      const end = at(dx, dy, 1 + ms);
      props.onResponderMove(end);
      props.onResponderRelease(end);
      return;
    }
    // Just past where a button lets go, which leaves a flick little of its way.
    const part = 10 / Math.abs(dy);
    const start = { x: dx * part, y: dy * part, t: 1 + ms * part };
    const move = at(start.x, start.y, start.t);
    props.onMoveShouldSetResponderCapture(move);
    took = props.onMoveShouldSetResponder(move);
    if (!took) return;
    props.onResponderGrant(move);
    const end = at(dx, dy, 1 + ms, start);
    props.onResponderMove(end);
    props.onResponderRelease(end);
  });
  return took;
}

describe("answers", () => {
  it("says yes only for the action", async () => {
    await render(<ConfirmHost />);
    const answered = await ask();
    expect(answered).not.toHaveBeenCalled();
    await answerSheet("Revoke");
    expect(answered).toHaveBeenCalledWith(true);
    expect(askedOnSheet()).toBeNull();
  });

  it.each<[string, () => Promise<unknown>]>([
    ["Cancel", () => answerSheet("Cancel")],
    ["back", () => fireEvent(screen.root as never, "requestClose")],
    ["a tap outside", () => fireEvent.press(dim())],
    ["a drag down", () => drag(120)],
    ["a flick down", () => drag(40, { ms: 40 })],
    ["a drag down on a button", () => drag(120, { button: true })],
    ["a flick down on a button", () => drag(16, { ms: 20, button: true })],
  ])("says no for %s", async (_, close) => {
    await render(<ConfirmHost />);
    const answered = await ask();
    await close();
    expect(answered).toHaveBeenCalledWith(false);
    expect(answered).toHaveBeenCalledTimes(1);
    expect(askedOnSheet()).toBeNull();
  });

  it.each<
    [string, number, { dx?: number; ms?: number; button?: boolean }, boolean]
  >([
    // RN's Modal takes a touch the sheet doesn't, and then no drag reaches it.
    ["a tap", 0, {}, true],
    ["a short, slow drag", 40, {}, true],
    ["a drag up", -200, {}, true],
    ["a drag sideways", 100, { dx: 200 }, true],
    ["a short, slow drag on a button", 40, { button: true }, true],
    ["a drag up on a button", -200, { button: true }, false],
    ["a drag sideways on a button", 100, { dx: 200, button: true }, false],
  ])("stays open after %s", async (_, dy, how, taken) => {
    await render(<ConfirmHost />);
    const answered = await ask();
    expect(await drag(dy, how)).toBe(taken);
    expect(askedOnSheet()).not.toBeNull();
    expect(answered).not.toHaveBeenCalled();
    await answerSheet("Revoke");
    expect(answered).toHaveBeenCalledWith(true);
  });

  it("answers once when both buttons are tapped before it closes", async () => {
    await render(<ConfirmHost />);
    const answered = await ask();
    const sheet = within(screen.getByTestId("confirm-sheet"));
    const yes = sheet.getByRole("button", { name: "Revoke" }).props.onClick;
    const no = sheet.getByRole("button", { name: "Cancel" }).props.onClick;
    await act(async () => {
      yes({ nativeEvent: {} });
      yes({ nativeEvent: {} });
      no({ nativeEvent: {} });
    });
    expect(answered.mock.calls).toEqual([[true]]);
  });

  it("doesn't stack a second question, and says no to it", async () => {
    await render(<ConfirmHost />);
    const first = await ask();
    const second = await ask({ title: "Sign out?", confirm: "Sign out" });
    expect(second).toHaveBeenCalledWith(false);
    expect(screen.getAllByTestId("confirm-sheet")).toHaveLength(1);
    expect(askedOnSheet()?.title).toBe("Revoke Spare phone?");
    await answerSheet("Revoke");
    expect(first).toHaveBeenCalledWith(true);
  });

  it("asks again right after an answer", async () => {
    await render(<ConfirmHost />);
    await ask();
    await answerSheet("Revoke");
    const next = await ask({ title: "Sign out?", confirm: "Sign out" });
    expect(askedOnSheet()?.title).toBe("Sign out?");
    await answerSheet("Sign out");
    expect(next).toHaveBeenCalledWith(true);
  });
});

it("closes the keyboard, which would cover the buttons", async () => {
  const dismiss = jest.spyOn(Keyboard, "dismiss");
  try {
    await render(<ConfirmHost />);
    expect(dismiss).not.toHaveBeenCalled();
    await ask();
    expect(dismiss).toHaveBeenCalledTimes(1);
  } finally {
    dismiss.mockRestore();
  }
});

describe("never hangs", () => {
  it("says no with nowhere to ask", async () => {
    expect(await ask()).toHaveBeenCalledWith(false);
  });

  it("says no when the app's tree goes away", async () => {
    const view = await render(<ConfirmHost key="app" />);
    const answered = await ask();
    // Signing out puts onboarding, with its own host, in the app's place.
    await view.rerender(<ConfirmHost key="onboarding" />);
    expect(answered).toHaveBeenCalledWith(false);
    expect(askedOnSheet()).toBeNull();
    await ask();
    expect(askedOnSheet()).not.toBeNull();
  });

  it("says no when the screen changes", async () => {
    const view = await render(<ConfirmHost screen="/settings/account" />);
    const answered = await ask();
    await view.rerender(<ConfirmHost screen="/settings" />);
    expect(answered).toHaveBeenCalledWith(false);
    expect(askedOnSheet()).toBeNull();
  });

  it("lets a screen ask in its first effect", async () => {
    await render(
      <>
        <Asks />
        <ConfirmHost />
      </>,
    );
    expect(askedOnSheet()?.title).toBe("Revoke Spare phone?");
  });
});

describe("over another sheet", () => {
  it("takes the open sheet's place, and gives it back", async () => {
    const onAnswer = jest.fn();
    await render(<Menu onAnswer={onAnswer} />);
    await fireEvent.press(screen.getByText("Ask"));
    expect(askedOnSheet()).not.toBeNull();
    expect(screen.queryByTestId("menu")).toBeNull();
    await answerSheet("Cancel");
    expect(onAnswer).toHaveBeenCalledWith(false);
    expect(screen.getByTestId("menu")).toBeTruthy();
  });

  describe("on iOS, which drops a modal that opens while another leaves", () => {
    const { OS } = Platform;
    afterEach(() => {
      Platform.OS = OS;
      jest.useRealTimers();
    });

    it("waits for the first to leave", async () => {
      Platform.OS = "ios";
      jest.useFakeTimers();
      const pass = (ms: number) =>
        act(async () => jest.advanceTimersByTime(ms));
      await render(<Menu onAnswer={() => {}} />);
      await pass(1000);
      await fireEvent.press(screen.getByText("Ask"));
      expect(screen.queryByTestId("menu")).toBeNull();
      await pass(400);
      expect(askedOnSheet()).toBeNull();
      await pass(200);
      expect(askedOnSheet()).not.toBeNull();
    });
  });
});

describe("what it says", () => {
  it("has a title, a line only when there's one, and two buttons", async () => {
    await render(<ConfirmHost />);
    await ask();
    expect(askedOnSheet()).toEqual({ title: "Revoke Spare phone?" });
    await answerSheet("Cancel");
    await ask({ ...REVOKE, message: "It's signed out and stops syncing." });
    expect(askedOnSheet()).toEqual({
      title: "Revoke Spare phone?",
      message: "It's signed out and stops syncing.",
    });
    expect(
      within(screen.getByTestId("confirm-sheet")).getAllByRole("button"),
    ).toHaveLength(2);
  });

  it("shows a destructive action in the destructive style only", async () => {
    await render(<ConfirmHost />);
    const color = () =>
      StyleSheet.flatten(
        screen.getByRole("button", { name: "Revoke" }).props.style,
      ).backgroundColor;
    await ask({ ...REVOKE, destructive: true });
    const danger = color();
    await answerSheet("Cancel");
    await ask();
    expect(color()).not.toEqual(danger);
  });

  it("puts a screen reader on the title once it's up", async () => {
    const send = jest
      .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
      .mockImplementation(() => {});
    try {
      await render(<ConfirmHost />);
      await ask();
      const title = screen.getByRole("header", { name: "Revoke Spare phone?" });
      expect(title).toBeTruthy();
      await fireEvent(screen.root as never, "show");
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.anything(), "focus");
    } finally {
      send.mockRestore();
    }
  });

  it("scrolls and wraps its buttons when large text needs the room", async () => {
    await render(<ConfirmHost />);
    await ask();
    const sheet = screen.getByTestId("confirm-sheet");
    expect(StyleSheet.flatten(sheet.props.style).maxHeight).toBe("90%");
    // It scrolls only once it doesn't fit. Until then a drag closes the sheet.
    const scroll = () => within(sheet).getByTestId("confirm-sheet-scroll");
    const layout = (height: number) => ({
      nativeEvent: { layout: { x: 0, y: 0, width: 320, height } },
    });
    await fireEvent(scroll(), "layout", layout(400));
    await fireEvent(scroll(), "contentSizeChange", 320, 400);
    expect(scroll().props.scrollEnabled).toBe(false);
    await fireEvent(scroll(), "contentSizeChange", 320, 700);
    expect(scroll().props.scrollEnabled).toBe(true);
    // The sheet would take the touch from it, and the buttons would stay out of reach.
    const { props } = screen.getByTestId("confirm-sheet");
    expect(props.onStartShouldSetResponder).toBeUndefined();
    expect(props.onMoveShouldSetResponder).toBeUndefined();
    const buttons = screen.getByRole("button", { name: "Cancel" }).parent;
    expect(StyleSheet.flatten(buttons?.props.style).flexWrap).toBe("wrap");
  });
});
