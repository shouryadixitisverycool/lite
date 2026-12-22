import { describe, expect, it } from "vitest";
import {
  clampScroll,
  decideDrop,
  EDGE,
  edgeScrollSpeed,
  MAX_SCROLL_SPEED,
  sectionAt,
  sectionOfRoutine,
  UNFILED,
} from "./drag";

const data = {
  folders: [{ id: "ppl" }, { id: "extras" }],
  routines: [
    { id: "push", folderId: "ppl" },
    { id: "travel", folderId: null },
    { id: "orphan", folderId: "deleted" },
  ],
};

describe("sectionAt", () => {
  // An open folder, a collapsed one, then My routines, 10 apart.
  const boxes = {
    ppl: { y: 70, height: 300 },
    extras: { y: 380, height: 56 },
    [UNFILED]: { y: 446, height: 200 },
  };
  const at = (fingerY: number, scrollY = 0) =>
    sectionAt(boxes, fingerY, scrollY, 500);

  it("finds a folder by its header or its contents", () => {
    expect(at(80)).toBe("ppl");
    expect(at(360)).toBe("ppl");
    expect(at(400)).toBe("extras");
    expect(at(450)).toBe(UNFILED);
  });

  it("finds nothing above the sections or in a gap", () => {
    expect(at(20)).toBeNull();
    expect(at(375)).toBeNull();
  });

  it("follows the scroll offset", () => {
    expect(at(80, 320)).toBe("extras");
    expect(at(140, 320)).toBe(UNFILED);
  });

  it("finds nothing once the finger leaves the visible list", () => {
    expect(at(-1, 100)).toBeNull();
    expect(at(501, 100)).toBeNull();
  });
});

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

describe("sectionOfRoutine", () => {
  it("reads a routine whose folder is gone as unfiled", () => {
    expect(sectionOfRoutine(data, "push")).toBe("ppl");
    expect(sectionOfRoutine(data, "travel")).toBe(UNFILED);
    expect(sectionOfRoutine(data, "orphan")).toBe(UNFILED);
    expect(sectionOfRoutine(data, "gone")).toBeNull();
  });
});

describe("decideDrop", () => {
  it("moves between folders and out of them", () => {
    expect(decideDrop(data, "push", "extras")).toEqual({
      kind: "move",
      folderId: "extras",
    });
    expect(decideDrop(data, "travel", "ppl")).toEqual({
      kind: "move",
      folderId: "ppl",
    });
    expect(decideDrop(data, "push", UNFILED)).toEqual({
      kind: "move",
      folderId: null,
    });
  });

  it("puts the card back on its own section or outside any", () => {
    expect(decideDrop(data, "push", "ppl")).toEqual({ kind: "back" });
    expect(decideDrop(data, "travel", UNFILED)).toEqual({ kind: "back" });
    expect(decideDrop(data, "orphan", UNFILED)).toEqual({ kind: "back" });
    expect(decideDrop(data, "push", null)).toEqual({ kind: "back" });
  });

  it("puts the card back when a sync deleted the folder or the routine", () => {
    expect(decideDrop(data, "push", "deleted")).toEqual({ kind: "back" });
    expect(decideDrop(data, "gone", "ppl")).toEqual({ kind: "back" });
  });
});
