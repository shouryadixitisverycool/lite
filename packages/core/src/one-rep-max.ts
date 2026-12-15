/**
 * Estimated one-rep max using the Epley formula: weight * (1 + reps / 30).
 * One rep returns the weight itself. Zero or negative reps or weight return 0.
 */
export function epley1RM(weightKg: number, reps: number): number {
  if (weightKg <= 0 || reps <= 0) return 0;
  if (reps === 1) return weightKg;
  return weightKg * (1 + reps / 30);
}
