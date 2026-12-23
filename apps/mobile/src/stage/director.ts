// One GL context for everything 3D on a screen. Each kind of thing, like the
// equipment, is a layer with its own camera and shaders. This owns what they
// share: the context, the frame loop, the clear, and the order they draw in.

export type Gl = WebGL2RenderingContext & { endFrameEXP?: () => void };

export interface Layer {
  /** Set by the director. A layer calls it when it has something new to draw. */
  request: () => void;
  attach(gl: Gl): void;
  detach(): void;
  resize(width: number, height: number): void;
  /** Moves its own time on. `draw` asks for a frame, `again` for another step. */
  step(now: number): { draw: boolean; again: boolean };
  /** The app is back in front. */
  resume?(): void;
  /** Draws over what is there. The depth buffer is empty when it's called. */
  paint(): void;
}

type Rgb = readonly [number, number, number];

export class Director {
  private gl: Gl | null = null;
  private frame: number | null = null;
  private paused = false;
  private ground: Rgb = [0, 0, 0];
  private dirty = true;
  private readonly layers: readonly Layer[];
  private readonly onError: (error: unknown) => void;

  /** `onError` hears about a GPU without what the shaders need. Nothing draws after that. */
  constructor(layers: readonly Layer[], onError: (error: unknown) => void) {
    this.layers = layers;
    this.onError = onError;
    for (const l of layers) l.request = () => this.wake();
  }

  /** Returns a detach that does nothing once a newer view has taken over. */
  attach(gl: Gl): () => void {
    this.gl = gl;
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
    if (paused) return;
    for (const l of this.layers) l.resume?.();
    this.redraw();
  }

  private fail(error: unknown) {
    this.gl = null;
    for (const l of this.layers) l.detach();
    this.onError(error);
  }

  private redraw() {
    this.dirty = true;
    this.wake();
  }

  private wake() {
    if (this.frame !== null || this.paused || !this.gl) return;
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number) => {
    this.frame = null;
    const { gl } = this;
    if (this.paused || !gl) return;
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
    let draw = this.dirty;
    let again = false;
    for (const l of this.layers) {
      const s = l.step(now);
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
    return again;
  }
}
