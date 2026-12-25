import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Blank keys keep every ordinary test offline and free, even when backend/.env holds real ones
// (dotenv never overrides a variable that is already set). Files go to the system temp folder,
// never into the app's real data.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
    env: {
      GEMINI_API_KEY: "",
      YOUTUBE_API_KEY: "",
      ELEVENLABS_API_KEY: "",
      ELEVENLABS_VOICE_ID: "",
      PIXABAY_API_KEY: "",
      COVERR_API_KEY: "",
      DATA_DIR: join(tmpdir(), "kym-test-data"),
    },
  },
});
