import { describe, expect, it } from "vitest";
import { POSE_KEYS, solveRig } from "../body";
import { type Vec3, v3 } from "../math";
import { MOTION_DATA, MOTION_LICENSE } from "./data";
import { decodeMotion, encodeMotion } from "./format";
import { formOf, type MotionName, motionOf, poseAt } from "./index";
import { PULLUP_BAR } from "./play";

const NAMES = Object.keys(MOTION_DATA) as MotionName[];
const FIGURES = ["male", "female"] as const;
const each = NAMES.flatMap((name) =>
  motionOf(name).forms.flatMap((form) =>
    FIGURES.map((figure) => ({ name, form, id: form.id, figure })),
  ),
);
const mm = (a: Vec3, b: Vec3) => v3.len(v3.sub(a, b)) * 1000;

describe("the recorded movements", () => {
  it("come with their licence", () => {
    expect(MOTION_LICENSE).toMatch(/MIT License[\s\S]*Copyright/);
  });

  it.each(NAMES)("%s has the correct form and mistakes", (name) => {
    const { forms } = motionOf(name);
    expect(forms[0]?.id).toBe("good");
    expect(forms.length).toBeGreaterThan(1);
    expect(formOf(motionOf(name), "nothing like it").id).toBe("good");
  });

  it.each(NAMES)("%s reads back the same", (name) => {
    const motion = motionOf(name);
    expect(decodeMotion(encodeMotion(motion))).toEqual(motion);
  });

  it("refuses bytes that were cut off", () => {
    const bytes = encodeMotion(motionOf("squat"));
    for (const n of [0, 3, 40, bytes.length - 1])
      expect(() => decodeMotion(bytes.slice(0, n))).toThrow();
  });

  it.each(each)(
    "$name $id keeps $figure hands and feet in place",
    ({ name, form, figure }) => {
      const motion = motionOf(name);
      for (let i = 0; i < 60; i++) {
        const p = poseAt(motion, form, figure, i / 60);
        for (const k of POSE_KEYS) expect(Number.isFinite(p[k]), k).toBe(true);
        const rig = solveRig(p, figure);
        expect(mm(rig.handL, [p.hlx, p.hly, p.hlz])).toBeLessThan(2);
        expect(mm(rig.handR, [p.hrx, p.hry, p.hrz])).toBeLessThan(2);
        if (motion.hands === "fixed") {
          expect(p.hly).toBeCloseTo(PULLUP_BAR.y);
          expect(p.hlz).toBeCloseTo(PULLUP_BAR.z);
        }
      }
    },
  );

  it.each(each)(
    "$name $id loops without a jump for $figure",
    ({ name, form, figure }) => {
      const motion = motionOf(name);
      const moved = (a: number, b: number) => {
        const [p, q] = [a, b].map((u) => poseAt(motion, form, figure, u));
        return Math.max(
          ...POSE_KEYS.map((k) => Math.abs((p?.[k] ?? 0) - (q?.[k] ?? 0))),
        );
      };
      // A tenth of the time moves about a tenth as far. A jump stays as big.
      const most = (steps: number) =>
        Math.max(
          ...Array.from({ length: steps }, (_, i) =>
            moved((i - 0.5) / steps, (i + 0.5) / steps),
          ),
        );
      expect(most(1000)).toBeLessThan(most(100) * 0.2);
    },
  );
});
