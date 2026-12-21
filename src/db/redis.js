import { Redis } from 'ioredis';

export function createRedis(url) {
  const redis = new Redis(url, { maxRetriesPerRequest: 2 });
  // Without an error listener, ioredis prints noisy unhandled errors.
  redis.on('error', (err) => console.error('redis error:', err.message));
  return redis;
}
