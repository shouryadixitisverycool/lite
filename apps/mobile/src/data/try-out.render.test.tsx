import { describe, expect, it, jest } from "@jest/globals";
import { act, cleanup, screen } from "expo-router/testing-library";
import { AppState } from "react-native";
import { LIVE_WORKOUT_ID } from "@/friends/dev-seed";
import { NOW, open, phone, row, server, useTestApp } from "@/test-app";

jest.mock("@/data/preview-bootstrap", () =>
  jest.requireActual("@/data/preview-bootstrap"),
);
jest.mock("@/settings/preview", () => jest.requireActual("@/settings/preview"));

const HOUR = 60 * 60_000;
const count = (from: string) => row(`SELECT COUNT(*) AS n FROM ${from}`)?.n;
const miraStarted = () =>
  Date.parse(
    String(
      row("SELECT started_at FROM workouts WHERE id = ?", LIVE_WORKOUT_ID)
        ?.started_at,
    ),
  );

describe("the try-out app", () => {
  useTestApp({ signedIn: false });

  it("opens on the sample crew without a sign-in and never calls a server", async () => {
    await open();
    expect((await screen.findAllByLabelText(/Mira/)).length).toBeGreaterThan(0);
    expect(count("owners WHERE self = 0")).toBe(3);
    expect(count("routines")).toBe(4);
    expect(count("workouts WHERE finished_at IS NULL")).toBe(1);
    expect(NOW - miraStarted()).toBeLessThan(HOUR);

    await expect(fetch("https://lite.example.test")).rejects.toThrow("offline");
    expect(server.calls).toEqual([]);
    expect(phone.secure.has("session")).toBe(false);
  });

  it("keeps your changes on the next launch and has Mira train again", async () => {
    await open();
    await screen.findAllByLabelText(/Mira/);
    phone.db?.exec("UPDATE routines SET name = 'Mine' WHERE name = 'Push'");
    const before = count("workouts");
    await cleanup();

    phone.db?.exec(
      `UPDATE workouts SET started_at = '${new Date(NOW - 30 * HOUR).toISOString()}' WHERE id = '${LIVE_WORKOUT_ID}'`,
    );
    await open();
    await screen.findAllByLabelText(/Mira/);
    expect(count("routines WHERE name = 'Mine'")).toBe(1);
    expect(count("routines")).toBe(4);
    expect(count("workouts")).toBe(before);
    expect(NOW - miraStarted()).toBeLessThan(HOUR);
  });

  it("has Mira train again when you come back hours later", async () => {
    const listeners: ((s: "active") => void)[] = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation(((
      _: string,
      listener: (s: "active") => void,
    ) => {
      listeners.push(listener);
      return { remove() {} };
    }) as never);
    await open();
    await screen.findAllByLabelText(/Mira/);
    const first = miraStarted();
    jest.setSystemTime(NOW + 5 * HOUR);
    await act(async () => {
      for (const listener of listeners) listener("active");
      await jest.advanceTimersByTimeAsync(500);
    });
    expect(miraStarted()).toBeGreaterThan(first + 4 * HOUR);
  });
});
