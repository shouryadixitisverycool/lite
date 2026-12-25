import { expect, it, vi } from "vitest";
import { startOnce } from "./start-once";

it("lets one start through at a time, and the next after it ends or fails", async () => {
  let finish = () => {};
  const slow = vi.fn(() => new Promise<void>((done) => (finish = done)));
  const other = vi.fn(async () => {});
  const first = startOnce(slow);
  await startOnce(other);
  expect(other).not.toHaveBeenCalled();
  finish();
  await first;

  await expect(
    startOnce(() => Promise.reject(new Error("no"))),
  ).rejects.toThrow("no");
  await startOnce(other);
  expect(other).toHaveBeenCalledTimes(1);
});
