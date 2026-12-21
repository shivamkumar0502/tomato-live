import { randomUUID } from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectMongo, closeMongo } from '../src/db/mongo.js';
import { createRedis } from '../src/db/redis.js';
import { createLocationStore } from '../src/modules/riders/locationStore.js';

export const testConfig = {
  JWT_SECRET: 'test-secret-that-is-at-least-32-chars',
  WEBHOOK_SECRET: 'test-webhook-secret',
  EVAL_ENABLED: true,
};

let mongo;

// A real MongoDB in memory. Replica set, because transactions need one.
export async function startMongo() {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectMongo(mongo.getUri('tomato_test'));
}

export async function stopMongo() {
  await closeMongo();
  await mongo?.stop();
}

// A real Redis. A random prefix keeps test data apart from your own.
export function startLocations() {
  const redis = createRedis(process.env.REDIS_URL ?? 'redis://localhost:6379');
  const prefix = `test:${randomUUID()}:`;
  const locations = createLocationStore(redis, { prefix });
  const stop = async () => {
    await redis.del(`${prefix}geo`, `${prefix}seen`);
    redis.disconnect();
  };
  return { locations, stop };
}
