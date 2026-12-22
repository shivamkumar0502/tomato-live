import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { testConfig } from './helpers.js';

const app = createApp({ config: testConfig, pingMongo: async () => 1, pingRedis: async () => 1 });

test('docs page and spec are served', async () => {
  const page = await request(app).get('/docs/');
  assert.equal(page.status, 200);
  assert.match(page.text, /swagger-ui/i);
  const spec = await request(app).get('/openapi.json');
  assert.equal(spec.body.openapi, '3.1.0');
});

test('the spec lists every endpoint of the contract', async () => {
  const { paths } = (await request(app).get('/openapi.json')).body;
  const required = [
    ['post', '/api/orders'], ['post', '/api/orders/{id}/status'], ['get', '/api/orders/{id}'],
    ['get', '/api/orders/{id}/track'], ['post', '/api/riders/{id}/location'], ['get', '/api/riders/{id}/offers'],
    ['post', '/api/riders/{id}/offers/{offerId}/accept'], ['post', '/api/payments/webhook'],
    ['post', '/api/support/ask'], ['post', '/api/eval/actors'], ['post', '/api/auth/login'],
  ];
  for (const [method, path] of required) assert.ok(paths[path]?.[method], `${method} ${path} missing`);
});
