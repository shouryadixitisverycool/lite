import { describe, expect, it } from "vitest";
import { clampScroll, EDGE, edgeScrollSpeed, MAX_SCROLL_SPEED } from "./drag";

describe("edgeScrollSpeed", () => {
  it("is zero away from the edges", () => {
    expect(edgeScrollSpeed(EDGE, 600)).toBe(0);
    expect(edgeScrollSpeed(300, 600)).toBe(0);
    expect(edgeScrollSpeed(600 - EDGE, 600)).toBe(0);
  });

  it("speeds up towards each edge and stays at the maximum past it", () => {
    expect(edgeScrollSpeed(60, 600)).toBeLessThan(0);
    expect(edgeScrollSpeed(20, 600)).toBeLessThan(edgeScrollSpeed(60, 600));
    expect(edgeScrollSpeed(0, 600)).toBe(-MAX_SCROLL_SPEED);
    expect(edgeScrollSpeed(-50, 600)).toBe(-MAX_SCROLL_SPEED);
    expect(edgeScrollSpeed(580, 600)).toBeGreaterThan(0);
    expect(edgeScrollSpeed(700, 600)).toBe(MAX_SCROLL_SPEED);
  });

  it("leaves a still middle in a short list, and does nothing before layout", () => {
    expect(edgeScrollSpeed(50, 100)).toBe(0);
    expect(edgeScrollSpeed(0, 0)).toBe(0);
  });
});

describe("clampScroll", () => {
  it("stays inside the content", () => {
    expect(clampScroll(-5, 900, 500)).toBe(0);
    expect(clampScroll(250, 900, 500)).toBe(250);
    expect(clampScroll(450, 900, 500)).toBe(400);
    expect(clampScroll(10, 300, 500)).toBe(0);
  });
});
