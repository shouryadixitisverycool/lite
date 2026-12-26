// How `jest --shard=i/n` divides the render tests.
//
// Jest shards whole files, and the three largest UI suites dominate the run.
// Files listed here run in every shard, each shard taking every nth test.
// The rest are handed out whole, largest first.
const SPLIT_BY_TEST = [
  "src/workout/workout-ui.render.test.tsx",
  "src/routines/routines-ui.render.test.tsx",
  "src/friends/friends-ui.render.test.tsx",
];

const isSplit = (file) =>
  SPLIT_BY_TEST.some((split) =>
    file.replaceAll("\\", "/").endsWith(`/${split}`),
  );

/** Whether shard `shardIndex` (from 1) of `shardCount` runs the test at `position`. */
const ownsTest = (position, { shardIndex, shardCount }) =>
  position % shardCount === shardIndex - 1;

/** The files, as `{ path, size }`, that one shard runs. */
function filesForShard(files, { shardIndex, shardCount }) {
  const totals = new Array(shardCount).fill(0);
  const mine = files.filter((file) => isSplit(file.path));
  const whole = files
    .filter((file) => !isSplit(file.path))
    .sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : 1));
  for (const file of whole) {
    const lightest = totals.indexOf(Math.min(...totals));
    totals[lightest] += file.size;
    if (lightest === shardIndex - 1) mine.push(file);
  }
  return mine;
}

module.exports = { SPLIT_BY_TEST, isSplit, ownsTest, filesForShard };
