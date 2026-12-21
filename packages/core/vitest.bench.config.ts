import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.bench.ts"],
    environment: "node",
    fileParallelism: false,
    // The budgets are wall-clock p95s, and on a shared CI runner one noisy
    // run can cross them. Retrying a failed test twice there means a real
    // regression still fails, since it fails all three tries. Local runs
    // don't retry.
    retry: process.env.CI ? 2 : 0,
  },
});
