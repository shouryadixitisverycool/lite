import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { storageFault } from "../sync/engine.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lite-storage-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** What SQLite itself says when `run` fails. */
const words = (run: () => void): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("It worked");
};

it("knows a full phone from SQLite's own words", () => {
  const db = new DatabaseSync(join(dir, "full.db"));
  db.exec("CREATE TABLE sets (note TEXT); PRAGMA max_page_count = 4");
  const said = words(() =>
    db.prepare("INSERT INTO sets VALUES (?)").run("x".repeat(100_000)),
  );
  db.close();
  expect(storageFault(said)).toBe("full");
  // expo-sqlite puts its own words around it.
  expect(storageFault(`Error code 13: ${said}`)).toBe("full");
});

it("knows a database nobody can write to", () => {
  const path = join(dir, "other.db");
  new DatabaseSync(path).exec("CREATE TABLE sets (note TEXT)");
  const readOnly = new DatabaseSync(path, { readOnly: true });
  const said = words(() => readOnly.exec("INSERT INTO sets VALUES ('a')"));
  readOnly.close();
  expect(storageFault(said)).toBe("broken");

  const junk = join(dir, "junk.db");
  writeFileSync(junk, "not a database, by a long way ".repeat(200));
  expect(
    storageFault(
      words(() => new DatabaseSync(junk).exec("CREATE TABLE a (b TEXT)")),
    ),
  ).toBe("broken");
});

it("doesn't call any other mistake a storage problem", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE sets (id TEXT UNIQUE); INSERT INTO sets VALUES ('a')");
  const said = words(() => db.exec("INSERT INTO sets VALUES ('a')"));
  db.close();
  expect(storageFault(said)).toBeNull();
  expect(storageFault("Unexpected sync error")).toBeNull();
});
