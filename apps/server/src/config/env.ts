import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5175,http://localhost:5174')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
  BODY_LIMIT: z.string().default('100kb'),
  /** SQLite file for spreadsheets (`:memory:` keeps them in memory, e.g. for tests). */
  DATABASE_PATH: z.string().default('data/spreadsheets.db'),
  /** Spreadsheet API requests per client IP per minute (saves come every 200 ms while editing). */
  API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(1200),
  /** Max size of spreadsheet API bodies (snapshots can be large). */
  API_BODY_LIMIT: z.string().default('25mb'),
  /** Sign-up and sign-in attempts per client IP per minute. */
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  /** Read linked web pages' titles and icons for links' cards (the server visits those pages). */
  LINK_PREVIEWS: z.stringbool().default(true),
  /** Link previews per client IP per minute. */
  LINK_PREVIEW_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(60),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
});

export type Env = z.infer<typeof envSchema>;

function parseEnv(): Env {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    // The logger depends on env, so fall back to console here.
    console.error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
    process.exit(1);
  }
  return result.data;
}

export const env = parseEnv();
