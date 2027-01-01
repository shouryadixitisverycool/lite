import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Director, type Gl, type Layer } from "./director";

const calls: string[] = [];
let frames: ((t: number) => void)[] = [];

const layer = (name: string, again: () => boolean): Layer => ({
  request: () => {},
  attach: () => calls.push(`${name} attach`),
  detach: () => calls.push(`${name} detach`),
  resize: () => {},
  step: () => ({ draw: again(), again: again() }),
  paint: () => calls.push(`${name} paint`),
});
const gl = () =>
  ({
    COLOR_BUFFER_BIT: 1,
    DEPTH_BUFFER_BIT: 2,
    viewport: () => {},
    clearColor: () => {},
    depthMask: () => {},
    clear: (bit: number) => calls.push(bit === 1 ? "clear" : "clear depth"),
    endFrameEXP: () => calls.push("end"),
  }) as unknown as Gl;
const fail = (e: unknown) => {
  throw e;
};
const tick = () => {
  const now = frames;
  frames = [];
  for (const f of now) f(16);
};

beforeEach(() => {
  calls.length = 0;
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) =>
    frames.push(f),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Director", () => {
  it("paints the layers in order, each over the last, in one frame", () => {
    const d = new Director(
      [layer("iron", () => false), layer("people", () => false)],
      fail,
    );
    d.attach(gl());
    calls.length = 0;
    tick();
    expect(calls).toEqual([
      "clear",
      "clear depth",
      "iron paint",
      "clear depth",
      "people paint",
      "end",
    ]);
  });

  it("asks for frames only while a layer still moves", () => {
    let moving = true;
    const d = new Director([layer("iron", () => moving)], fail);
    d.attach(gl());
    tick();
    expect(frames).toHaveLength(1);
    moving = false;
    tick();
    expect(frames).toHaveLength(0);
  });

  it("keeps the newer view when an older one goes away late", () => {
    const d = new Director([layer("iron", () => false)], fail);
    const first = d.attach(gl());
    d.attach(gl());
    calls.length = 0;
    first();
    expect(calls).toEqual([]);
  });

  it("stops while paused and draws again after", () => {
    const d = new Director([layer("iron", () => true)], fail);
    d.attach(gl());
    d.pause(true);
    tick();
    expect(frames).toHaveLength(0);
    d.pause(false);
    expect(frames).toHaveLength(1);
  });

  it("tells its layers when it draws again", () => {
    const resume = vi.fn();
    const d = new Director([{ ...layer("people", () => false), resume }], fail);
    d.attach(gl());
    d.pause(true);
    expect(resume).not.toHaveBeenCalled();
    d.pause(false);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("reports a GPU that can't draw, once, and stops", () => {
    const errors: unknown[] = [];
    const bad = layer("iron", () => true);
    bad.paint = () => {
      throw new Error("lost");
    };
    const d = new Director([bad], (e) => errors.push(e));
    d.attach(gl());
    tick();
    tick();
    expect(errors).toHaveLength(1);
    expect(frames).toHaveLength(0);

    bad.attach = () => {
      throw new Error("no shader");
    };
    d.attach(gl())();
    expect(errors).toHaveLength(2);
    expect(frames).toHaveLength(0);
  });

  describe("on a phone that says when it has drawn", () => {
    /** Answers for the frames sent, the oldest first. */
    let sent: ((ms: number) => void)[] = [];
    const drawn = () => new Promise<number>((r) => sent.push(r));
    const land = async (ms: number) => {
      sent.shift()?.(ms);
      await Promise.resolve();
      await Promise.resolve();
    };
    const moving = () => new Director([layer("iron", () => true)], fail);
    const painted = () => calls.filter((c) => c === "end").length;
    beforeEach(() => {
      sent = [];
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("never has more than two frames on the way", async () => {
      moving().attach(gl(), drawn);
      for (let i = 0; i < 5; i++) tick();
      expect(painted()).toBe(2);
      await land(4);
      for (let i = 0; i < 5; i++) tick();
      expect(painted()).toBe(3);
    });

    it("waits for a slow frame, and leaves the GPU alone for a while after it", async () => {
      moving().attach(gl(), drawn);
      tick();
      await land(90);
      tick();
      expect(painted()).toBe(1);
      vi.advanceTimersByTime(89);
      tick();
      expect(painted()).toBe(1);
      vi.advanceTimersByTime(1);
      for (let i = 0; i < 5; i++) tick();
      expect(painted()).toBe(2);
      // A very slow one, like the first, doesn't stop things for as long again.
      await land(4000);
      vi.advanceTimersByTime(150);
      tick();
      expect(painted()).toBe(3);
      // Quick again.
      await land(5);
      for (let i = 0; i < 5; i++) tick();
      expect(painted()).toBe(5);
    });

    it("asks for nothing while nothing changes", async () => {
      const d = new Director([layer("iron", () => false)], fail);
      d.attach(gl(), drawn);
      tick();
      await land(90);
      vi.advanceTimersByTime(1000);
      expect(frames).toHaveLength(0);
    });

    it("starts over with a new view, whatever the old one still owes", async () => {
      const d = moving();
      const first = d.attach(gl(), drawn);
      tick();
      tick();
      tick();
      expect(painted()).toBe(2);
      first();
      d.attach(gl(), drawn);
      await land(4000);
      await land(4000);
      for (let i = 0; i < 5; i++) tick();
      expect(painted()).toBe(4);
    });

    it("keeps drawing when the phone can't answer", async () => {
      moving().attach(gl(), () => Promise.reject(new Error("gone")));
      for (let i = 0; i < 4; i++) {
        tick();
        await land(0);
        await Promise.resolve();
      }
      expect(painted()).toBe(4);
    });

    it("says when what's on stage now is on the screen", async () => {
      const d = moving();
      const seen: string[] = [];
      const first = d.attach(gl(), drawn);
      tick();
      d.whenShown(() => seen.push("a"));
      const stop = d.whenShown(() => seen.push("b"));
      stop();
      // The frame that was already on its way doesn't have it yet.
      await land(4);
      expect(seen).toEqual([]);
      tick();
      expect(seen).toEqual([]);
      // The view goes away before it's drawn. The next one shows it.
      first();
      d.attach(gl(), drawn);
      await land(4);
      expect(seen).toEqual([]);
      tick();
      await land(4);
      expect(seen).toEqual(["a"]);
      tick();
      await land(4);
      expect(seen).toEqual(["a"]);
    });

    it("flushes an urgent request immediately, skipping slow-frame rest and rAF", async () => {
      const people = layer("people", () => false);
      const d = new Director([people], fail);
      d.attach(gl(), drawn);
      tick();
      expect(painted()).toBe(1);
      // A slow frame starts a 90 ms rest.
      await land(90);
      people.request(true);
      // Drawn synchronously without waiting for rest or the next animation frame.
      expect(painted()).toBe(2);
    });

    it("flushes an urgent request past AHEAD and queues once one extra slot is already in flight", async () => {
      const people = layer("people", () => true);
      const d = new Director([people], fail);
      d.attach(gl(), drawn);
      tick();
      tick();
      expect(painted()).toBe(2);
      // Urgent flushes straight into the GL queue even when AHEAD (2) normal frames are in flight.
      people.request(true);
      expect(painted()).toBe(3);
      // A second urgent request while 3 frames are in flight queues until a slot opens.
      people.request(true);
      expect(painted()).toBe(3);
      // Even after a slow frame, the queued urgent frame draws immediately without resting.
      await land(90);
      expect(painted()).toBe(4);
      // Now `slow` is true and 3 frames are in flight; once down to 2, another urgent queues.
      await land(90);
      people.request(true);
      expect(painted()).toBe(4);
      await land(90);
      expect(painted()).toBe(5);
    });

    it("whenReady runs immediately when idle and waits for an urgent frame without extra draws", async () => {
      const people = layer("people", () => false);
      const d = new Director([people], fail);
      // No GL attached yet: synchronous.
      const beforeAttach = vi.fn();
      d.whenReady(beforeAttach);
      expect(beforeAttach).toHaveBeenCalledTimes(1);

      d.attach(gl(), drawn);
      tick();
      await land(4);
      expect(painted()).toBe(1);

      // Idle (ahead === 0): synchronous, no extra frame drawn.
      const whenIdle = vi.fn();
      d.whenReady(whenIdle);
      expect(whenIdle).toHaveBeenCalledTimes(1);
      expect(painted()).toBe(1);

      // Urgent frame submitted (ahead === 1): waits for that frame, no extra frame.
      people.request(true);
      expect(painted()).toBe(2);
      const onUrgent = vi.fn();
      d.whenReady(onUrgent);
      expect(onUrgent).not.toHaveBeenCalled();
      expect(painted()).toBe(2);
      await land(4);
      expect(onUrgent).toHaveBeenCalledTimes(1);
    });

    it("whenReady waits for a queued urgent frame rather than an earlier stale frame", async () => {
      const people = layer("people", () => true);
      const d = new Director([people], fail);
      d.attach(gl(), drawn);
      tick();
      tick();
      // Fill the urgent slot too (ahead === 3) so the next urgent request must queue.
      people.request(true);
      expect(painted()).toBe(3);
      people.request(true);
      expect(painted()).toBe(3);
      const ready = vi.fn();
      d.whenReady(ready);
      // First stale frame lands -> urgent frame #4 is now sent; callback must wait for #4.
      await land(4);
      expect(painted()).toBe(4);
      expect(ready).not.toHaveBeenCalled();
      // Earlier frames land -> still waiting for #4.
      await land(4);
      expect(ready).not.toHaveBeenCalled();
      await land(4);
      expect(ready).not.toHaveBeenCalled();
      // Urgent frame #4 lands -> ready fires!
      await land(4);
      expect(ready).toHaveBeenCalledTimes(1);
    });

    it("handles re-entrant whenReady, cancel, timeout, pause, detach, and fail", async () => {
      const people = layer("people", () => false);
      const d = new Director([people], () => {});
      let detach = d.attach(gl(), drawn);
      tick();
      await land(4);

      // Re-entrant whenReady inside a landing callback must run right away, not stall.
      people.request(true);
      const nested = vi.fn();
      d.whenReady(() => {
        d.whenReady(nested);
      });
      await land(4);
      expect(nested).toHaveBeenCalledTimes(1);

      // Cancelling stops both the frame callback and the 60 ms safety timer.
      people.request(true);
      const cancelled = vi.fn();
      const stop = d.whenReady(cancelled);
      stop();
      vi.advanceTimersByTime(100);
      await land(4);
      expect(cancelled).not.toHaveBeenCalled();

      // Safety timeout fires at 60 ms if the GPU hasn't reported back yet.
      people.request(true);
      const timedOut = vi.fn();
      d.whenReady(timedOut);
      vi.advanceTimersByTime(59);
      expect(timedOut).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(timedOut).toHaveBeenCalledTimes(1);
      await land(4);
      expect(timedOut).toHaveBeenCalledTimes(1);

      // Pausing releases pending ready waiters.
      people.request(true);
      const onPause = vi.fn();
      d.whenReady(onPause);
      d.pause(true);
      expect(onPause).toHaveBeenCalledTimes(1);
      d.pause(false);
      await land(4);

      // Detaching releases pending ready waiters.
      people.request(true);
      const onDetach = vi.fn();
      d.whenReady(onDetach);
      detach();
      expect(onDetach).toHaveBeenCalledTimes(1);
      sent.length = 0;

      // Failing releases pending ready waiters.
      people.paint = () => {};
      detach = d.attach(gl(), drawn);
      tick();
      await land(4);
      people.request(true);
      const onFail = vi.fn();
      d.whenReady(onFail);
      people.paint = () => {
        throw new Error("boom");
      };
      people.request(true);
      expect(onFail).toHaveBeenCalledTimes(1);
      detach();
    });
  });

  it("whenReady waits LATER frames on native platforms without Drawn (iOS) and runs right away on web", () => {
    const people = layer("people", () => false);
    const d = new Director([people], fail);
    // Browser WebGL (no endFrameEXP): synchronous.
    const webGl = { ...gl(), endFrameEXP: undefined } as unknown as Gl;
    d.attach(webGl);
    people.request(true);
    const onWeb = vi.fn();
    d.whenReady(onWeb);
    expect(onWeb).toHaveBeenCalledTimes(1);

    // Native GL without Drawn (iOS): waits LATER frames for the flushed frame to present.
    d.attach(gl());
    tick();
    people.request(true);
    const onIos = vi.fn();
    d.whenReady(onIos);
    expect(onIos).not.toHaveBeenCalled();
    tick();
    expect(onIos).not.toHaveBeenCalled();
    tick();
    expect(onIos).toHaveBeenCalledTimes(1);
    // Once settled and idle, a follow-up whenReady runs right away without extra draws.
    const beforeIdle = calls.length;
    const onIosIdle = vi.fn();
    d.whenReady(onIosIdle);
    expect(onIosIdle).toHaveBeenCalledTimes(1);
    expect(calls.length).toBe(beforeIdle);
  });

  it("counts a frame as shown two frames later where the phone can't tell", () => {
    const d = new Director([layer("iron", () => false)], fail);
    const then = vi.fn();
    d.whenShown(then);
    d.attach(gl());
    tick();
    tick();
    expect(then).not.toHaveBeenCalled();
    tick();
    expect(then).toHaveBeenCalledTimes(1);
    // Nobody waits any more, so nothing keeps drawing.
    expect(frames).toHaveLength(0);
  });

  it("waits for the frame that has everything in it", () => {
    let whole = false;
    const iron = { ...layer("iron", () => false), whole: () => whole };
    const d = new Director([iron], fail);
    const then = vi.fn();
    d.whenShown(then);
    d.attach(gl());
    for (let i = 0; i < 5; i++) tick();
    expect(then).not.toHaveBeenCalled();
    whole = true;
    for (let i = 0; i < 3; i++) tick();
    expect(then).toHaveBeenCalledTimes(1);
  });
});
