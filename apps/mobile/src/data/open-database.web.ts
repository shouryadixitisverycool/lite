import type { SqlDatabase } from "@lite/core";
import initSqlJs from "sql.js";
import wasmAsset from "sql.js/dist/sql-wasm-browser.wasm";
import { sqljsDriver } from "./sqljs-driver";

function resolveWasmUrl(asset: unknown): string {
  if (typeof asset === "string") return asset;
  if (
    asset !== null &&
    typeof asset === "object" &&
    "uri" in asset &&
    typeof (asset as { uri: unknown }).uri === "string"
  ) {
    return (asset as { uri: string }).uri;
  }
  throw new Error("Could not resolve sql-wasm-browser.wasm asset URL");
}

let sqlPromise: ReturnType<typeof initSqlJs> | null = null;

function loadSqlJs() {
  if (!sqlPromise) {
    const wasmUrl = resolveWasmUrl(wasmAsset);
    sqlPromise = initSqlJs({ locateFile: () => wasmUrl }).catch((e) => {
      sqlPromise = null;
      throw e;
    });
  }
  return sqlPromise;
}

/** Opens an in-memory SQLite WASM database for Expo Web preview. */
export async function openAppDatabase(): Promise<SqlDatabase> {
  const SQL = await loadSqlJs();
  return sqljsDriver(new SQL.Database());
}
