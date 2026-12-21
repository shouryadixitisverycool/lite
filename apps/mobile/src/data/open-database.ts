import type { SqlDatabase } from "@lite/core";
import { openDatabaseAsync } from "expo-sqlite";
import { expoSqliteDriver } from "./expo-sqlite-driver";

export async function openAppDatabase(): Promise<SqlDatabase> {
  return expoSqliteDriver(await openDatabaseAsync("lite.db"));
}
