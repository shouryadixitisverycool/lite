// jest-expo's Android environment. Under --shard it also skips the tests of a
// split file that belong to other shards (see shard.cjs).
const NativeEnvironment = require("jest-expo/src/preset/nativeEnvironment.js");
const { isSplit, ownsTest } = require("./shard.cjs");

module.exports = class ShardEnvironment extends NativeEnvironment {
  constructor(config, context) {
    super(config, context);
    const { shard } = config.globalConfig;
    this.splitShard = shard && isSplit(context.testPath) ? shard : null;
  }

  async handleTestEvent(event, state) {
    await super.handleTestEvent?.(event, state);
    // Every test is registered by now, and none has started.
    if (event.name !== "run_start" || !this.splitShard) return;
    let position = 0;
    const visit = (block) => {
      for (const child of block.children) {
        if (child.type === "describeBlock") visit(child);
        else if (!ownsTest(position++, this.splitShard)) child.mode = "skip";
      }
    };
    visit(state.rootDescribeBlock);
  }
};
