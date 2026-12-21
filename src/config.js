import { z } from 'zod';

// Check every setting at startup. A missing value should stop the app now,
// not fail later in the middle of an order.
const schema = z.object({
  PORT: z.coerce.number().int().default(3000),
  MONGO_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  WEBHOOK_SECRET: z.string().min(1),
  DISPATCH_RADIUS_KM: z.coerce.number().positive().max(50).default(5),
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
