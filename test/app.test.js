import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { testConfig as config } from './helpers.js';

const up = async () => 'PONG';
const down = async () => {
  throw new Error('no connection');
};

test('health is 200 when both stores answer', async () => {
  const res = await request(createApp({ config, pingMongo: up, pingRedis: up })).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', mongo: 'up', redis: 'up', version: 'local' });
});

test('liveness answers without checking the stores', async () => {
  const res = await request(createApp({ config, pingMongo: down, pingRedis: down })).get('/health/live');
  assert.equal(res.status, 200);
});

test('health is 503 when Redis is down', async () => {
  const res = await request(createApp({ config, pingMongo: up, pingRedis: down })).get('/health');
  assert.equal(res.status, 503);
  assert.equal(res.body.redis, 'down');
});

test('unknown route and bad JSON use the same error shape', async () => {
  const app = createApp({ config, pingMongo: up, pingRedis: up });
  const missing = await request(app).get('/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');

  const bad = await request(app).post('/nope').type('json').send('{oops');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_JSON');
});

test('config refuses to start without its settings, and reads "false" as false', () => {
  assert.throws(() => loadConfig({}), /MONGO_URL/);
  const config = loadConfig({
    MONGO_URL: 'x', REDIS_URL: 'x', JWT_SECRET: 'x'.repeat(32), WEBHOOK_SECRET: 'x', EVAL_ENABLED: 'false',
  });
  assert.equal(config.EVAL_ENABLED, false);
});
