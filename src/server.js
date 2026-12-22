import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { connectMongo, closeMongo, pingMongo } from './db/mongo.js';
import { createRedis } from './db/redis.js';
import { createDispatch } from './modules/dispatch/dispatch.js';
import { createOfferBoard } from './modules/dispatch/offerBoard.js';
import { createEvents } from './lib/events.js';
import { createLlm } from './modules/support/llm.js';
import { createRateLimiter, memoryCounter, redisCounter } from './middleware/rateLimit.js';
import { createTracker } from './modules/tracking/tracker.js';
import { createLocationStore, startSweeper } from './modules/riders/locationStore.js';

const config = loadConfig();
await connectMongo(config.MONGO_URL);
const redis = createRedis(config.REDIS_URL);
const subscriber = redis.duplicate(); // a connection in subscribe mode can do nothing else
const events = createEvents({ publisher: redis, subscriber });
const locations = createLocationStore(redis);
const tracker = createTracker({ events, locations });
const llm = createLlm({ apiKey: config.GEMINI_API_KEY, baseUrl: config.GEMINI_BASE_URL, model: config.GEMINI_MODEL, reasoningEffort: config.GEMINI_REASONING });
console.log(llm ? `AI support: ${config.GEMINI_MODEL}, reasoning ${config.GEMINI_REASONING}` : 'AI support: no GEMINI_API_KEY, answering from rules');
const stopSweeper = startSweeper(locations);
const dispatch = createDispatch({
  redisUrl: config.REDIS_URL,
  locations,
  board: createOfferBoard(redis),
  events,
  radiusKm: config.DISPATCH_RADIUS_KM,
  surgeRadiusKm: config.DISPATCH_SURGE_RADIUS_KM,
});
dispatch.start();

const app = createApp({ config, locations, dispatch, events, tracker, llm, limiter: createRateLimiter(config.RATE_LIMIT_STORE === 'redis' ? redisCounter(redis) : memoryCounter()), pingMongo, pingRedis: () => redis.ping() });
const server = app.listen(config.PORT, () => console.log(`Tomato Live on port ${config.PORT}`));

// The host sends SIGTERM on every deploy. Finish open requests, then exit.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  stopSweeper();
  await tracker.closeAll(); // open streams would otherwise keep the server from closing
  await new Promise((resolve) => server.close(resolve));
  await dispatch.stop();
  redis.disconnect();
  subscriber.disconnect();
  await closeMongo();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
