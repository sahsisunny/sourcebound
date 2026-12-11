import { z } from 'zod';

function stripWrappingQuotes(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return trimmed;
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

const DEV_SESSION_SECRET = 'dev-session-secret-change-me-32chars';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    WEB_ORIGIN: z.string().min(1).default('http://localhost:3000'),
    DATABASE_URL: z
      .string()
      .min(1)
      .default('postgres://app:change-me@localhost:5432/app'),
    SESSION_SECRET: z.string().optional(),
    UPLOAD_DIR: z.string().min(1).default('/data/uploads'),
    MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
    MAX_PDF_PAGES: z.coerce.number().int().positive().default(300),
    RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
    RETRIEVAL_MIN_SCORE: z.coerce.number().min(0).default(0.0),
    LLM_PROVIDER: z.enum(['openai', 'gemini', 'anthropic', 'fake']).optional(),
    LLM_API_KEY: z.string().optional(),
    LLM_MODEL: z.string().min(1).optional(),
    EMBEDDING_PROVIDER: z.enum(['voyage', 'fake']).optional(),
    VOYAGE_API_KEY: z.string().optional(),
    EMBEDDING_MODEL: z.string().min(1).default('voyage-4'),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1024),
    PARSE_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  })
  .transform((raw, ctx) => {
    const secret = raw.SESSION_SECRET?.trim();
    if (raw.NODE_ENV === 'production') {
      if (!secret || secret.length < 32 || secret === DEV_SESSION_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SESSION_SECRET'],
          message: 'SESSION_SECRET must be at least 32 characters in production',
        });
        return z.NEVER;
      }
    }

    const llmProvider =
      raw.LLM_PROVIDER ?? (raw.NODE_ENV === 'test' ? 'fake' : 'openai');
    const defaultModelForProvider =
      llmProvider === 'gemini'
        ? 'gemini-3.5-flash-lite'
        : llmProvider === 'anthropic'
          ? 'claude-haiku-4-5'
          : 'gpt-4o-mini';
    const llmModel =
      stripWrappingQuotes(raw.LLM_MODEL) || defaultModelForProvider;

    return {
      ...raw,
      LLM_PROVIDER: llmProvider,
      LLM_MODEL: llmModel,
      LLM_API_KEY: stripWrappingQuotes(raw.LLM_API_KEY),
      VOYAGE_API_KEY: stripWrappingQuotes(raw.VOYAGE_API_KEY),
      EMBEDDING_MODEL: stripWrappingQuotes(raw.EMBEDDING_MODEL) || 'voyage-4',
      EMBEDDING_PROVIDER:
        raw.EMBEDDING_PROVIDER ??
        (raw.NODE_ENV === 'test' ? 'fake' : 'voyage'),
      SESSION_SECRET: secret && secret.length > 0 ? secret : DEV_SESSION_SECRET,
    };
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Parses and validates process.env using zod.
 * Throws a ZodError if required configuration is missing or invalid.
 */
export function getEnv(): Env {
  return envSchema.parse(process.env);
}
