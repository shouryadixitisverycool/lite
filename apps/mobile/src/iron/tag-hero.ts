import type { NodeSpec } from "./stage";

/** A steel key tag hanging on its ring. `turn` counts the times it has been flipped. */
export function tagNode(o: {
  x: number;
  y: number;
  width: number;
  turn: number;
}): NodeSpec {
  return {
    id: "tag",
    model: { kind: "tag" },
    pos: [o.x, o.y, 0],
    rot: [0.06, o.turn * Math.PI * 2, -0.035],
    size: o.width / 3.1,
    heft: 0.35,
    from: { pos: [o.x, o.y - 500, 0], rot: [0.4, -1, 0.4] },
    exit: { pos: [o.x, o.y - 560, 0], fade: 0 },
    shadow: { y: o.y + o.width * 0.42, w: o.width * 0.42 },
  };
}
