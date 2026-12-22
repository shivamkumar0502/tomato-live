import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createTracker } from '../src/modules/tracking/tracker.js';
import { createRateLimiter } from '../src/middleware/rateLimit.js';
import { runLoad } from '../scripts/load.js';
import { startDispatch, startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

// A small version of the judges' load, against the real app with rate limits on.
const ping = async () => 'PONG';
const store = startLocations();
const { dispatch, stop: stopDispatch } = startDispatch(store, { sweepEveryMs: 300 });
let server;

before(async () => {
  await startMongo();
  dispatch.start();
  const config = { ...testConfig, RATE_LIMIT_PER_MINUTE: 600, AUTH_RATE_LIMIT_PER_MINUTE: 20 };
  const tracker = createTracker({ events: store.events, locations: store.locations });
  server = createApp({
    config, locations: store.locations, events: store.events, dispatch, tracker,
    limiter: createRateLimiter(store.redis, { prefix: `test:rate:${Math.random()}:` }), pingMongo: ping, pingRedis: ping,
  }).listen(0);
});
after(async () => {
  server?.close();
  await stopDispatch();
  await store.stop();
  await stopMongo();
});

test('load: 20 riders, 60 orders, no double assignment, nobody over capacity, all delivered', async () => {
  const lines = [];
  const result = await runLoad(`http://localhost:${server.address().port}`, {
    riders: 20, orders: 60, minutes: 0.25, pollMs: 200,
    webhookSecret: testConfig.WEBHOOK_SECRET, log: (l) => lines.push(l), finishWithinMs: 60_000,
  });
  assert.ok(result.ok, lines.join('\n'));
});
