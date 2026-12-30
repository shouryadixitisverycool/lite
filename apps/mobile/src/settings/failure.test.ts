import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notify } from "./confirm";
import { NOTHING_CHANGED, notifyFailure } from "./failure";

vi.mock("./confirm", () => ({ notify: vi.fn() }));

const error = new Error("Calling the 'runAsync' function has failed");
const warn = vi.spyOn(console, "warn");

beforeEach(() => void warn.mockImplementation(() => {}));
afterEach(() => void vi.clearAllMocks());

it("logs the raw error and shows the plain message", () => {
  notifyFailure("Couldn't save", error, NOTHING_CHANGED);
  expect(vi.mocked(notify).mock.calls).toEqual([
    ["Couldn't save", NOTHING_CHANGED],
  ]);
  expect(warn.mock.calls).toEqual([["Couldn't save", error]]);
});

it("shows the title alone when there is no message, and still logs", () => {
  notifyFailure("Couldn't post comment", error);
  expect(vi.mocked(notify).mock.calls).toEqual([
    ["Couldn't post comment", undefined],
  ]);
  expect(warn.mock.calls).toEqual([["Couldn't post comment", error]]);
});
