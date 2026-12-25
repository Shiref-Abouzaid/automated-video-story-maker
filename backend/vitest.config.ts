import { defineConfig } from "vitest/config";

// Ordinary tests must always run in fixture mode, even if backend/.env holds real provider
// credentials for live use. dotenv (loaded by src/config/env.ts) never overwrites a var
// that's already set, so blanking these here before any test file imports env.ts keeps
// real keys out of this process and guarantees no paid calls happen during `npm test`.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/live/**"],
    env: {
      GEMINI_API_KEY: "",
      YOUTUBE_API_KEY: "",
      ELEVENLABS_API_KEY: "",
      ELEVENLABS_VOICE_ID: "",
      PEXELS_API_KEY: "",
      PIXABAY_API_KEY: "",
      COVERR_API_KEY: "",
      // InVideo auth isn't a static key — it's a token file on disk (backend/data/private/invideo
      // holds a real one from live device sign-in). Point ordinary tests at an empty directory
      // so loadStoredToken() never finds it and no authenticated MCP calls happen during `npm test`.
      INVIDEO_AUTH_DIR: "./data/.test-invideo-auth-empty",
      // Stage handlers write real local files (exports, downloaded assets) via the global
      // env.DATA_DIR, not the per-test tmpdir a test passes to openDb()/buildApp() — so
      // without this override, ordinary tests would quietly write into the real
      // backend/data used by the actual running app. Episode IDs are unique, so sharing
      // one test-only directory across test files is safe.
      DATA_DIR: "./data/.test-run",
    },
  },
});
