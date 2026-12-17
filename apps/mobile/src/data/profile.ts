import type { SqlDatabase, Uuid, WeightUnit } from "@lite/core";

/** The owner's chosen unit, or kg before a profile exists. */
export async function readWeightUnit(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<WeightUnit> {
  const row = await db.get<{ weight_unit: string }>(
    "SELECT weight_unit FROM profiles WHERE id = ?",
    [ownerId],
  );
  return row?.weight_unit === "lb" ? "lb" : "kg";
}
