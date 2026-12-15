import { defineEngineSuite } from "./engine.suite.ts";
import { MemorySyncStore } from "./memory-store.ts";

defineEngineSuite({
  create: async () => new MemorySyncStore(),
  restart: async (store) => {
    if (!(store instanceof MemorySyncStore)) {
      throw new Error("restart() expects a MemorySyncStore");
    }
    return new MemorySyncStore(store.snapshot());
  },
});
