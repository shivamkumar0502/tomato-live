import { randomUUID } from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectMongo, closeMongo } from '../src/db/mongo.js';
import { createRedis } from '../src/db/redis.js';
import { createDispatch } from '../src/modules/dispatch/dispatch.js';
import { createOfferBoard } from '../src/modules/dispatch/offerBoard.js';
import { createEvents } from '../src/lib/events.js';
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

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

// A real Redis. A random prefix keeps test data apart from your own.
export function startLocations() {
  const redis = createRedis(redisUrl);
  const prefix = `test:${randomUUID()}:`;
  const locations = createLocationStore(redis, { prefix });
  const subscriber = redis.duplicate();
  const events = createEvents({ publisher: redis, subscriber, prefix: `${prefix}events:` });
  const stop = async () => {
    await redis.del(`${prefix}geo`, `${prefix}seen`);
    redis.disconnect();
    subscriber.disconnect();
  };
  // Forget every rider position, as a Redis restart without saved data would.
  const wipe = () => redis.del(`${prefix}geo`, `${prefix}seen`);
  return { redis, events, locations, stop, wipe };
}

// The real queue and worker, on keys of their own.
export function startDispatch({ redis, events, locations }, options) {
  const id = randomUUID();
  const dispatch = createDispatch({
    redisUrl,
    locations,
    events,
    board: createOfferBoard(redis, { prefix: `test:${id}:offers:` }),
    prefix: `test-${id}`,
    ...options,
  });
  const stop = async () => {
    await dispatch.clear();
    await dispatch.stop();
  };
  return { dispatch, stop };
}
