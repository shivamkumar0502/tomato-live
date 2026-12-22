import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createTracker } from '../src/modules/tracking/tracker.js';
import { runSmoke } from '../scripts/smoke.js';
import { startDispatch, startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

// The same script you run against the live server, here against the real app.
const ping = async () => 'PONG';
const store = startLocations();
const { dispatch, stop: stopDispatch } = startDispatch(store, { sweepEveryMs: 500 });
const tracker = createTracker({ events: store.events, locations: store.locations });
let server;

before(async () => {
  await startMongo();
  dispatch.start();
  server = createApp({ config: testConfig, locations: store.locations, events: store.events, dispatch, tracker, pingMongo: ping, pingRedis: ping }).listen(0);
});
after(async () => {
  await tracker.closeAll();
  server?.close();
  await stopDispatch();
  await store.stop();
  await stopMongo();
});

test('smoke script: one order from start to finish', async () => {
  const lines = [];
  const { ok } = await runSmoke(`http://localhost:${server.address().port}`, {
    webhookSecret: testConfig.WEBHOOK_SECRET,
    log: (line) => lines.push(line),
    offerWaitMs: 15_000,
  });
  assert.ok(ok, lines.join('\n'));
});
