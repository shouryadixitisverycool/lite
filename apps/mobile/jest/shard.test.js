import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { filesForShard, isSplit, ownsTest, SPLIT_BY_TEST } from "./shard.cjs";

const shards = (shardCount) =>
  Array.from({ length: shardCount }, (_, i) => ({
    shardIndex: i + 1,
    shardCount,
  }));

describe("render test shards", () => {
  it("name split files that exist", () => {
    for (const file of SPLIT_BY_TEST)
      expect(fs.existsSync(path.join(import.meta.dirname, "..", file))).toBe(
        true,
      );
  });

  it.each([1, 2, 3, 4, 7])("run each test once across %i shards", (count) => {
    for (let position = 0; position < 50; position++)
      expect(shards(count).filter((s) => ownsTest(position, s))).toHaveLength(
        1,
      );
  });

  it.each([1, 2, 3, 4, 7])("run each whole file once across %i", (count) => {
    const files = [
      ...SPLIT_BY_TEST.map((file) => ({ path: `/repo/${file}`, size: 900 })),
      ...[40, 40, 30, 7, 5, 1].map((size, i) => ({
        path: `/repo/src/${i}.render.test.tsx`,
        size,
      })),
    ];
    const runs = shards(count).map((s) => filesForShard(files, s));
    for (const file of files)
      expect(runs.filter((run) => run.includes(file))).toHaveLength(
        isSplit(file.path) ? count : 1,
      );
  });
});
