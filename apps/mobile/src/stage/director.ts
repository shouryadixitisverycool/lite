// One GL context for everything 3D on a screen. Each kind of thing, like the
// equipment, is a layer with its own camera and shaders. This owns what they
// share: the context, the frame loop, the clear, and the order they draw in.

export type Gl = WebGL2RenderingContext & { endFrameEXP?: () => void };

export interface Layer {
  /** Set by the director. A layer calls it when it has something new to draw. */
  request: (urgent?: boolean) => void;
  attach(gl: Gl): void;
  detach(): void;
  resize(width: number, height: number): void;
  /** Moves its own time on. `draw` asks for a frame, `again` for another step. */
  step(now: number): { draw: boolean; again: boolean };
  /** The app is back in front. */
  resume?(): void;
  /** Draws over what is there. The depth buffer is empty when it's called. */
  paint(): void;
  /** False when the last frame left something out that a later one will have. */
  whole?(): boolean;
}

/**
 * Resolves when everything drawn so far is in the view, with the milliseconds
 * the last frame took. Leave it out where the phone can't tell, like on iOS.
 */
export type Drawn = () => Promise<number>;

/** Without `Drawn`, a frame counts as shown when this many more have been sent. */
const LATER = 2;

/** The GPU's thread can hold two quick frames: one being drawn, and the next. */
const AHEAD = 2;
/** A frame that takes the phone this long is slow. Then the next one waits for it. */
const SLOW_MS = 40;
/** After a slow frame the rest of the app gets the GPU for as long as that took, up to this. */
const REST_MS = 150;
/** Longest a UI switch waits for a GL frame before showing the new label anyway. */
const READY_MS = 60;

type Rgb = readonly [number, number, number];

export class Director {
  private gl: Gl | null = null;
  private frame: number | null = null;
  private paused = false;
  private ground: Rgb = [0, 0, 0];
  private dirty = true;
  private drawn: Drawn | undefined;
  /** Frames sent and not drawn yet. */
  private ahead = 0;
  private slow = false;
  private resting: ReturnType<typeof setTimeout> | null = null;
  /** Something asked for a frame while there was no room for one. */
  private due = false;
  /** A scene change asked to draw right away without waiting for rest or the next rAF. */
  private urgent = false;
  /** Who waits for what's on stage to be on the screen, and the frame it's in. */
  private readonly watchers = new Set<{
    run: () => void;
    frame: number;
    onStop?: boolean;
  }>();
  private frames = 0;
  /** Highest frame known to be on screen, for platforms without `Drawn` (iOS). */
  private settled = 0;
  /** Latest frame that drew real content rather than a watcher-pump redraw. */
  private contentFrame = 0;
  /** True while redraw() is only pumping LATER frames for watchers without `Drawn`. */
  private pumping = false;
  private readonly layers: readonly Layer[];
  private readonly onError: (error: unknown) => void;

  /** `onError` hears about a GPU without what the shaders need. Nothing draws after that. */
  constructor(layers: readonly Layer[], onError: (error: unknown) => void) {
    this.layers = layers;
    this.onError = onError;
    for (const l of layers) l.request = (urgent) => this.wake(urgent);
  }

  /** Returns a detach that does nothing once a newer view has taken over. */
  attach(gl: Gl, drawn?: Drawn): () => void {
    this.gl = gl;
    this.drawn = drawn;
    this.ahead = 0;
    this.slow = false;
    this.due = false;
    this.urgent = false;
    this.settled = this.frames;
    this.contentFrame = this.frames;
    this.pumping = false;
    this.stop();
    // The old view may never have shown them.
    for (const w of this.watchers) w.frame = 0;
    try {
      for (const l of this.layers) l.attach(gl);
    } catch (e) {
      this.fail(e);
      return () => {};
    }
    this.redraw();
    return () => {
      if (this.gl !== gl) return;
      this.gl = null;
      this.stop();
      this.releaseReady();
      for (const l of this.layers) l.detach();
    };
  }

  resize(width: number, height: number) {
    if (width < 1 || height < 1) return;
    for (const l of this.layers) l.resize(width, height);
    this.redraw();
  }

  background(hex: string) {
    const n = Number.parseInt(hex.slice(1), 16);
    this.ground = [
      ((n >> 16) & 255) / 255,
      ((n >> 8) & 255) / 255,
      (n & 255) / 255,
    ];
    this.redraw();
  }

  /** Draws nothing while the app is in the background. */
  pause(paused: boolean) {
    this.paused = paused;
    if (paused) {
      this.releaseReady();
      return;
    }
    this.urgent = false;
    for (const l of this.layers) l.resume?.();
    this.redraw();
  }

  /** Calls once what's on stage now is on the screen. Returns a way to stop waiting. */
  whenShown(then: () => void): () => void {
    const watcher = { run: then, frame: 0 };
    this.watchers.add(watcher);
    this.redraw();
    return () => this.watchers.delete(watcher);
  }

  /**
   * Calls once the latest drawn or queued frame is in the view. Runs right away
   * when there is no GL view, on browser WebGL (synchronous buffer), or when
   * nothing is in flight.
   */
  whenReady(then: () => void): () => void {
    if (
      !this.gl ||
      this.paused ||
      !this.layers.every((l) => l.whole?.() ?? true)
    ) {
      then();
      return () => {};
    }
    // Browser WebGL has no endFrameEXP and composites the drawn buffer directly.
    const asyncPresent =
      this.drawn !== undefined || typeof this.gl.endFrameEXP === "function";
    if (!asyncPresent) {
      then();
      return () => {};
    }
    const pending = this.urgent || this.dirty;
    if (this.drawn) {
      if (!pending && this.ahead === 0) {
        then();
        return () => {};
      }
    } else if (!pending && this.settled >= this.contentFrame) {
      then();
      return () => {};
    }
    let timer: ReturnType<typeof setTimeout>;
    const watcher = {
      run: () => {
        clearTimeout(timer);
        then();
      },
      frame: pending ? 0 : this.contentFrame,
      onStop: true,
    };
    timer = setTimeout(() => {
      if (this.watchers.delete(watcher)) then();
    }, READY_MS);
    this.watchers.add(watcher);
    // Without `Drawn` (iOS), push frames so `sent()` advances past `LATER`.
    if (!this.drawn) this.pump();
    return () => {
      clearTimeout(timer);
      this.watchers.delete(watcher);
    };
  }

  private releaseReady() {
    for (const w of [...this.watchers])
      if (w.onStop && this.watchers.delete(w)) w.run();
  }

  /** The screen shows this frame. */
  private shown(frame: number) {
    if (frame > this.settled) this.settled = frame;
    for (const w of [...this.watchers])
      if (w.frame > 0 && w.frame <= frame && this.watchers.delete(w)) w.run();
  }

  private stop() {
    if (this.frame !== null) {
      if (typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    if (this.resting !== null) {
      clearTimeout(this.resting);
      this.resting = null;
    }
  }

  private fail(error: unknown) {
    this.gl = null;
    this.stop();
    this.releaseReady();
    for (const l of this.layers) l.detach();
    this.onError(error);
  }

  private redraw() {
    this.pumping = false;
    this.dirty = true;
    this.wake();
  }

  /** Draws again only to flush `LATER` frames for watchers on platforms without `Drawn`. */
  private pump() {
    if (!this.dirty) this.pumping = true;
    this.dirty = true;
    this.wake();
  }

  private wake(urgent = false) {
    if (urgent) {
      this.pumping = false;
      this.urgent = true;
      this.dirty = true;
      if (this.resting !== null) {
        clearTimeout(this.resting);
        this.resting = null;
      }
    }
    if (this.paused || !this.gl) return;
    if (this.urgent) {
      // Allow one extra slot past the normal cap (2 on slow GPUs, 3 on fast) so
      // urgent muscle changes enter the GL command buffer without a round-trip.
      if (this.ahead > (this.slow ? 1 : AHEAD)) {
        this.due = true;
        return;
      }
      this.flushNow();
      return;
    }
    if (this.frame !== null) return;
    if (this.full()) return;
    this.frame = requestAnimationFrame(this.tick);
  }

  private flushNow() {
    const { gl } = this;
    if (this.paused || !gl) return;
    if (this.frame !== null) {
      if (typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.urgent = false;
    this.due = false;
    let again: boolean;
    try {
      again = this.draw(gl, performance.now());
    } catch (e) {
      return this.fail(e);
    }
    if (again) this.wake();
  }

  private readonly tick = (now: number) => {
    this.frame = null;
    const { gl } = this;
    // The last frame can turn out slow after this one was asked for.
    if (this.paused || !gl || this.full()) return;
    let again: boolean;
    try {
      again = this.draw(gl, now);
    } catch (e) {
      return this.fail(e);
    }
    if (again) this.wake();
  };

  /** One frame. True when something still moves. */
  private draw(gl: Gl, now: number): boolean {
    const pumpOnly = this.pumping;
    this.pumping = false;
    let draw = this.dirty;
    let layerDrew = false;
    let again = false;
    for (const l of this.layers) {
      const s = l.step(now);
      layerDrew ||= s.draw;
      draw ||= s.draw;
      again ||= s.again;
    }
    this.dirty = false;
    if (!draw) return again;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(...this.ground, 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const l of this.layers) {
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      l.paint();
    }
    gl.endFrameEXP?.();
    this.sent(gl, !pumpOnly || layerDrew);
    return again;
  }

  /**
   * Frames that pile up are drawn late, and keep the rest of the app from
   * getting on the screen. Normal frames stay within the GPU's limit, with at
   * most one extra slot for urgent scene changes.
   */
  private sent(gl: Gl, content: boolean) {
    const frame = ++this.frames;
    if (content) this.contentFrame = frame;
    if (this.layers.every((l) => l.whole?.() ?? true))
      for (const w of this.watchers) if (w.frame === 0) w.frame = frame;
    if (!this.drawn) {
      this.shown(frame - LATER);
      if (this.watchers.size > 0) this.pump();
      return;
    }
    this.ahead++;
    const done = (ms: number) => {
      if (this.gl !== gl) return;
      this.ahead--;
      this.slow = ms > SLOW_MS;
      this.shown(frame);
      if (this.gl !== gl || this.paused) return;
      if (this.urgent) {
        if (this.resting !== null) {
          clearTimeout(this.resting);
          this.resting = null;
        }
        this.flushNow();
        return;
      }
      if (this.slow && this.resting === null)
        this.resting = setTimeout(
          () => {
            this.resting = null;
            this.next();
          },
          Math.min(ms, REST_MS),
        );
      this.next();
    };
    this.drawn().then(done, () => done(0));
  }

  /** No room for a frame now. The one you wanted comes when there is. */
  private full(): boolean {
    const full = this.resting !== null || this.ahead >= (this.slow ? 1 : AHEAD);
    if (full) this.due = true;
    return full;
  }

  private next() {
    if (!this.due) return;
    this.due = false;
    this.wake();
  }
}
