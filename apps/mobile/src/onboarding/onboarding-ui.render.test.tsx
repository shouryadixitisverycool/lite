import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import {
  button,
  ME,
  open,
  phone,
  press,
  row,
  SERVER_URL,
  server,
  type,
  useTestApp,
} from "@/test-app";

const mockShow = jest.fn();
jest.mock("expo", () => {
  const actual = jest.requireActual<typeof import("expo")>("expo");
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) =>
      name === "RestNotification"
        ? { show: () => mockShow(), hide: () => {} }
        : actual.requireOptionalNativeModule(name),
  };
});

describe("onboarding", () => {
  useTestApp({ signedIn: false });

  const fill = async () => {
    await type("Server", SERVER_URL);
    await type("Username", "alex");
    await type("Password", "correct-horse-battery");
  };

  it("goes from first launch to a logged set", async () => {
    const router = await open();
    await press("Get started");
    await fill();
    await type("Invite code", "INVITE-1");
    await press("Create account");

    await type("Name your friends see", "Alex B");
    await press("Pounds", "radio");
    await press("That's me");
    await press("Start a workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(row("SELECT * FROM profiles WHERE id=?", ME)).toMatchObject({
      display_name: "Alex B",
      weight_unit: "lb",
    });

    const [add] = await screen.findAllByRole("button", {
      name: "Add exercise",
    });
    if (add) await fireEvent.press(add);
    await type("Search", "barbell squat");
    await press(/^Barbell Squat, Quadriceps/);
    // Nothing to go on yet, so it asks for the weight, then the reps.
    await press(/^Log set 1/);
    await press("6");
    await press("0");
    await press("Set");
    await press(/^Log set 1/);
    await press("5");
    await press("Set");
    await waitFor(() =>
      expect(row("SELECT weight_g, reps FROM sets")).toMatchObject({
        // The test phone is set to pounds.
        weight_g: 27_216,
        reps: 5,
      }),
    );
    await press(/^Log set 1/);
    await screen.findByRole("button", { name: /^Skip rest/ });
    expect(mockShow).toHaveBeenCalled();
  });

  it("signs back in, and says when the server can't be reached", async () => {
    await open();
    await press("Get started");
    await press("Sign in", "radio");
    expect(screen.queryByLabelText("Invite code")).toBeNull();
    await fill();
    server.offline = true;
    await press("Sign in");
    await screen.findByRole("alert");
    expect(phone.secure.has("session")).toBe(false);
    server.offline = false;
    await press("Sign in");
    await screen.findByRole("button", { name: "Start a workout" });
    expect(phone.secure.has("session")).toBe(true);
    expect(button("Settings")).toBeTruthy();
  });
});
