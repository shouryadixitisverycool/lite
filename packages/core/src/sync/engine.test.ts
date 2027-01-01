import { defineEngineSuite, type EngineSuiteHarness } from "./engine.suite.ts";
import { defineExerciseNotesSuite } from "./exercise-notes.suite.ts";
import { defineExerciseSettingsSuite } from "./exercise-settings.suite.ts";
import { defineInboxMarksSuite } from "./inbox-marks.suite.ts";
import { MemorySyncStore } from "./memory-store.ts";
import { definePrivateDefaultSuite } from "./private-default.suite.ts";
import { defineSplitSetsSuite } from "./split-sets.suite.ts";
import { defineWeekdaysSuite } from "./weekdays.suite.ts";

const harness: EngineSuiteHarness = {
  create: async () => new MemorySyncStore(),
  restart: async (store) => {
    if (!(store instanceof MemorySyncStore)) {
      throw new Error("restart() expects a MemorySyncStore");
    }
    return new MemorySyncStore(store.snapshot());
  },
};

defineEngineSuite(harness);
defineWeekdaysSuite(harness);
definePrivateDefaultSuite(harness);
defineExerciseNotesSuite(harness);
defineExerciseSettingsSuite(harness);
defineInboxMarksSuite(harness);
defineSplitSetsSuite(harness);
