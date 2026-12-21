import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectMongo, closeMongo } from '../src/db/mongo.js';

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
