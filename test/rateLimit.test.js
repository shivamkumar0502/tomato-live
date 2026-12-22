import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { createRedis } from '../src/db/redis.js';
import { callerKey, createRateLimiter, memoryCounter, redisCounter } from '../src/middleware/rateLimit.js';
import { errorHandler } from '../src/middleware/errors.js';
import { signToken } from '../src/lib/token.js';
import { testConfig } from './helpers.js';

const redis = createRedis(process.env.REDIS_URL ?? 'redis://localhost:6379');
after(() => redis.disconnect());

function appWith(limiter, options) {
  const app = express();
  app.use(limiter({ name: `t${Math.random()}`, ...options }));
  app.get('/x', (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  return app;
}

test('the request over the limit gets 429 with Retry-After', async () => {
  const app = appWith(createRateLimiter(redisCounter(redis)), { max: 3, key: () => 'same' });
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await request(app).get('/x')).status);
  assert.deepEqual(codes, [200, 200, 200, 429]);
  const res = await request(app).get('/x');
  assert.equal(res.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(res.headers['retry-after']) > 0);
  assert.equal(res.headers['ratelimit-remaining'], '0');
});

test('each user has their own limit, even from one machine', async () => {
  const app = appWith(createRateLimiter(redisCounter(redis)), { max: 1, key: callerKey(testConfig.JWT_SECRET) });
  const token = (id) => signToken({ _id: id, role: 'rider' }, testConfig.JWT_SECRET);
  for (const id of ['a', 'b', 'c']) {
    assert.equal((await request(app).get('/x').set('Authorization', `Bearer ${token(id)}`)).status, 200);
  }
  assert.equal((await request(app).get('/x').set('Authorization', `Bearer ${token('a')}`)).status, 429);
});

test('if Redis is down, requests still get through', async () => {
  const broken = async () => {
    throw new Error('down');
  };
  const app = appWith(createRateLimiter(broken), { max: 1, key: () => 'k' });
  assert.equal((await request(app).get('/x')).status, 200);
  assert.equal((await request(app).get('/x')).status, 200);
});

test('skipped paths are never counted', async () => {
  const app = appWith(createRateLimiter(redisCounter(redis)), { max: 1, key: () => 'k2', skip: () => true });
  for (let i = 0; i < 3; i++) assert.equal((await request(app).get('/x')).status, 200);
});

test('the memory counter limits the same way and forgets old windows', async () => {
  const counter = memoryCounter();
  const app = appWith(createRateLimiter(counter), { max: 2, key: () => 'm' });
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await request(app).get('/x')).status);
  assert.deepEqual(codes, [200, 200, 429]);
  assert.equal(counter('k:1', 60, 60), 1);
  assert.equal(counter('k:1', 60, 60), 2);
  assert.equal(counter('k:3', 60, 200), 1); // a later window starts again
});
