import { defineConfig } from "vitest/config";

// Opt-in only: `npm run test:live` with RUN_LIVE_TESTS=true and real credentials in .env.
// These make real, budgeted provider calls. Never run during install/build/ordinary tests.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/live/**/*.test.ts"],
  },
});
