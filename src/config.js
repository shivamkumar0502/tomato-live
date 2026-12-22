import { z } from 'zod';

// Check every setting at startup. A missing value should stop the app now,
// not fail later in the middle of an order.
const schema = z.object({
  PORT: z.coerce.number().int().default(3000),
  MONGO_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  WEBHOOK_SECRET: z.string().min(1),
  // AI support. Without a key, answers come from rules instead.
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
  GEMINI_REASONING: z.enum(['none', 'minimal', 'low', 'medium', 'high']).default('low'),
  GEMINI_BASE_URL: z.url().default('https://generativelanguage.googleapis.com/v1beta/openai/'),
  // Requests per minute: per user on the API, per IP on login and register.
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  // memory: cheapest, right for one server. redis: shared by several servers.
  RATE_LIMIT_STORE: z.enum(['memory', 'redis']).default('memory'),
  DISPATCH_RADIUS_KM: z.coerce.number().positive().max(50).default(5),
  // When nobody is free within the radius above, dispatch looks this far.
  DISPATCH_SURGE_RADIUS_KM: z.coerce.number().positive().max(50).default(10),
  // z.coerce.boolean() would turn the text "false" into true, so compare text.
  EVAL_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

export function loadConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const names = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment settings:\n  ${names.join('\n  ')}`);
  }
  return result.data;
}
