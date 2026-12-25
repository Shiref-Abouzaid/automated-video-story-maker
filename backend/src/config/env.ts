import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATA_DIR: z.string().default("./data"),

  GEMINI_API_KEY: z.string().default(""),
  GEMINI_RESEARCH_MODEL: z.string().default("gemini-3.8-flash"),
  GEMINI_WRITING_MODEL: z.string().default("gemini-3.8-flash"),

  YOUTUBE_API_KEY: z.string().default(""),

  ELEVENLABS_API_KEY: z.string().default(""),
  ELEVENLABS_VOICE_ID: z.string().default(""),
  ELEVENLABS_MODEL_ID: z.string().default("eleven_v4"),

  PIXABAY_API_KEY: z.string().default(""),
  COVERR_API_KEY: z.string().default(""),

  FFMPEG_PATH: z.string().default(""),

  MONTHLY_BUDGET_USD: z.coerce.number().nonnegative().default(40),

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
