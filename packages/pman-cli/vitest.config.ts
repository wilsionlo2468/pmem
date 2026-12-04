import { defineConfig } from "vitest/config";

// CLI integration tests spawn node + git repeatedly; on Windows each spawn can
// take a second under Defender scans, so raise the per-test budget.
export default defineConfig({
  test: {
    testTimeout: 30_000,
  },
});
