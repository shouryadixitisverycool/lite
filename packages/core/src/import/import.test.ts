import { MemorySyncStore } from "../sync/memory-store.ts";
import { defineImportSuite } from "./import.suite.ts";

defineImportSuite({
  create: async () => new MemorySyncStore(),
  restart: async (store) => {
    if (!(store instanceof MemorySyncStore)) {
      throw new Error("restart() expects a MemorySyncStore");
    }
    return new MemorySyncStore(store.snapshot());
  },
});
