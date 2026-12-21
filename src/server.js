import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { connectMongo, closeMongo, pingMongo } from './db/mongo.js';
import { createRedis } from './db/redis.js';
import { createLocationStore, startSweeper } from './modules/riders/locationStore.js';

const config = loadConfig();
await connectMongo(config.MONGO_URL);
const redis = createRedis(config.REDIS_URL);
const locations = createLocationStore(redis);
const stopSweeper = startSweeper(locations);

const app = createApp({ config, locations, pingMongo, pingRedis: () => redis.ping() });
const server = app.listen(config.PORT, () => console.log(`Tomato Live on port ${config.PORT}`));

// The host sends SIGTERM on every deploy. Finish open requests, then exit.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  stopSweeper();
  await new Promise((resolve) => server.close(resolve));
  redis.disconnect();
  await closeMongo();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
