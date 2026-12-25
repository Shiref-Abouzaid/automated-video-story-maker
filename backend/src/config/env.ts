import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATA_DIR: z.string().default("./data"),

  GEMINI_API_KEY: z.string().default(""),
  GEMINI_RESEARCH_MODEL: z.string().default("gemini-3.8-flash"),
  GEMINI_WRITING_MODEL: z.string().default("gemini-3.8-flash"),
  GEMINI_VISION_MODEL: z.string().default("gemini-3.8-flash"),

  YOUTUBE_API_KEY: z.string().default(""),

  ELEVENLABS_API_KEY: z.string().default(""),
  ELEVENLABS_VOICE_ID: z.string().default(""),
  ELEVENLABS_MODEL_ID: z.string().default("eleven_multilingual_v2"),

  PEXELS_API_KEY: z.string().default(""),
  PIXABAY_API_KEY: z.string().default(""),
  COVERR_API_KEY: z.string().default(""),

  INVIDEO_TRANSPORT: z.enum(["mcp", "cli"]).default("mcp"),
  INVIDEO_MCP_URL: z.string().default("https://pro-api-auth.invideo.io/mcp"),
  INVIDEO_AUTH_DIR: z.string().default("./data/private/invideo"),

  MONTHLY_BUDGET_USD: z.coerce.number().nonnegative().default(40),
  MONTHLY_LONGFORM_TARGET_MINUTES: z.coerce.number().positive().default(18),
  DEFAULT_EPISODE_SECONDS: z.coerce.number().int().positive().default(360),
  PAID_SMOKE_TEST_MAX_USD: z.coerce.number().nonnegative().default(1),

  RUN_LIVE_TESTS: z.coerce.boolean().default(false),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // eslint-disable-next-line no-console
    console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
    throw new Error("Invalid environment configuration");
  }
  return parsed.data;
}

export const env = loadEnv();

/** Which providers have at least the minimum config present (does not mean they are *valid*). */
export function configuredProviders(e: Env = env) {
  return {
    gemini: e.GEMINI_API_KEY.length > 0,
    youtube: e.YOUTUBE_API_KEY.length > 0,
    elevenlabs: e.ELEVENLABS_API_KEY.length > 0 && e.ELEVENLABS_VOICE_ID.length > 0,
    pexels: e.PEXELS_API_KEY.length > 0,
    pixabay: e.PIXABAY_API_KEY.length > 0,
    coverr: e.COVERR_API_KEY.length > 0,
    invideo: true, // auth is discovered/handled via OAuth device flow, not a static key
  };
}
