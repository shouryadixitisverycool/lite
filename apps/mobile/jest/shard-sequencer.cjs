// Jest's own sequencer, with --shard dividing the files as shard.cjs says.
const jestCore = require.resolve("@jest/core", {
  paths: [require.resolve("jest")],
});
const { default: Sequencer } = require(
  require.resolve("@jest/test-sequencer", { paths: [jestCore] }),
);
const { filesForShard } = require("./shard.cjs");

module.exports = class ShardSequencer extends Sequencer {
  shard(tests, options) {
    const files = tests.map((test) => ({
      path: test.path,
      size: test.context.hasteFS.getSize(test.path) ?? 0,
      test,
    }));
    return filesForShard(files, options).map((file) => file.test);
  }
};
