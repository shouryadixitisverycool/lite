/** Hair and hats. They say who is who at a glance, and nothing about the person. */
export const HEADS = ["crop", "bun", "cap", "curls", "tail", "beanie"] as const;
export type HeadShape = (typeof HEADS)[number];
