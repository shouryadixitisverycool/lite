import { MemorySyncStore } from "../sync/memory-store.ts";
import { defineRelaySuite } from "./relay.suite.ts";

defineRelaySuite(async () => new MemorySyncStore());
