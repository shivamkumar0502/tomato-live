import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Order } from '../src/models/index.js';
import { createLlm } from '../src/modules/support/llm.js';
import { contradictsStatus } from '../src/modules/support/assistant.js';
import { signToken } from '../src/lib/token.js';
import { startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

// A stand-in for Gemini that speaks the same API. `script` decides each reply.
let script = () => ({});
const seen = [];
const fakeGemini = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const request = JSON.parse(body);
    seen.push(request);
    const reply = script(request);
    if (reply.status) {
      res.writeHead(reply.status);
      return res.end('error');
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...reply } }] }));
  });
});

const store = startLocations();
const ping = async () => 'PONG';
const noEvents = { publish: async () => {}, subscribe: async () => async () => {} };
let withAi, withoutAi, customer, otherCustomer, restaurant, orderId;

before(async () => {
  await startMongo();
  await new Promise((resolve) => fakeGemini.listen(0, resolve));
  const llm = createLlm({ apiKey: 'test', baseUrl: `http://localhost:${fakeGemini.address().port}/`, model: 'fake' });
  const deps = { config: testConfig, locations: store.locations, events: noEvents, pingMongo: ping, pingRedis: ping };
  withAi = createApp({ ...deps, llm });
  withoutAi = createApp({ ...deps, llm: null });

  const actors = await request(withoutAi).post('/api/eval/actors').send({ restaurants: 1, customers: 2, near: { lat: 30, lng: 75 } });
  [customer, otherCustomer] = actors.body.customers;
  [restaurant] = actors.body.restaurants;
  const order = await request(withoutAi).post('/api/orders').set('Authorization', `Bearer ${customer.token}`)
    .set('Idempotency-Key', 'support').send({ restaurant_id: restaurant.id, items: [{ name: 'Thali', qty: 1, price: 200 }] });
  orderId = order.body.id;
  // Ready 10 minutes ago, and still no rider: late, with a reason.
  const tenMinutesAgo = new Date(Date.now() - 10 * 60_000);
  await Order.updateOne({ _id: orderId }, {
    status: 'READY', paidAt: tenMinutesAgo, $push: { history: { status: 'READY', at: tenMinutesAgo } },
  });
});
after(async () => {
  fakeGemini.close();
  await store.stop();
  await stopMongo();
});

const ask = (app, question, token = customer.token) =>
  request(app).post('/api/support/ask').set('Authorization', `Bearer ${token}`).send({ order_id: orderId, question });

test('without a key, answers come from the data, with the reason it is late', async () => {
  const res = await ask(withoutAi, 'Why is my order late?');
  assert.equal(res.status, 200);
  assert.equal(res.body.answered_by, 'rules');
  assert.equal(res.body.status, 'READY');
  assert.equal(res.body.delay.late, true);
  assert.equal(res.body.delay.reasons[0].code, 'NO_RIDER_NEARBY');
  assert.match(res.body.answer, /finding a rider/);
  assert.match(res.body.answer, /no free rider/);
});

test('the AI calls tools, gets the real data, and its answer is returned', async () => {
  script = (req) => {
    const results = req.messages.filter((m) => m.role === 'tool');
    if (results.length === 0) {
      return { tool_calls: [
        { id: 'a', type: 'function', function: { name: 'get_order_status', arguments: '{}' } },
        { id: 'b', type: 'function', function: { name: 'get_delay_reasons', arguments: '{}' } },
      ] };
    }
    const status = JSON.parse(results[0].content).status;
    return { content: `Your order is ${status.toLowerCase()} and we are still finding a rider.` };
  };
  const res = await ask(withAi, 'Where is my order?');
  assert.equal(res.body.answered_by, 'ai');
  assert.deepEqual(res.body.tools_used, ['get_order_status', 'get_delay_reasons']);
  assert.equal(res.body.answer, 'Your order is ready and we are still finding a rider.');

  const last = seen.at(-1);
  assert.equal(last.tools.length, 4);
  assert.equal(last.messages[0].role, 'system');
  assert.equal(JSON.parse(last.messages.find((m) => m.tool_call_id === 'a').content).status, 'READY');
});

test('an AI answer that invents a status is replaced by the data', async () => {
  script = (req) => req.messages.some((m) => m.role === 'tool')
    ? { content: 'Good news, your order has been delivered!' }
    : { tool_calls: [{ id: 'a', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }] };
  const res = await ask(withAi, 'Where is my order?');
  assert.equal(res.body.answered_by, 'rules');
  assert.doesNotMatch(res.body.answer, /has been delivered/);
});

test('an AI that answers without looking anything up is not trusted', async () => {
  script = () => ({ content: 'It will arrive in 5 minutes.' });
  assert.equal((await ask(withAi, 'Where is my order?')).body.answered_by, 'rules');
});

test('an AI error falls back to the data', async () => {
  script = () => ({ status: 500 });
  const res = await ask(withAi, 'Where is my order?');
  assert.equal(res.status, 200);
  assert.equal(res.body.answered_by, 'rules');
});

test('only people on the order may ask, and the question is checked', async () => {
  assert.equal((await ask(withoutAi, 'Where is it?', otherCustomer.token)).status, 403);
  assert.equal((await ask(withoutAi, '')).status, 400);
  assert.equal((await ask(withoutAi, 'x'.repeat(501))).status, 400);
});

test('ops sees late orders with a count per reason; only admins may', async () => {
  const admin = signToken({ _id: 'admin', role: 'admin' }, testConfig.JWT_SECRET);
  const res = await request(withoutAi).get('/api/support/delays').set('Authorization', `Bearer ${admin}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.counts.NO_RIDER_NEARBY, 1);
  assert.equal(res.body.orders[0].order_id, orderId);
  const denied = await request(withoutAi).get('/api/support/delays').set('Authorization', `Bearer ${customer.token}`);
  assert.equal(denied.status, 403);
});

test('status check catches false claims but allows "not delivered yet"', () => {
  assert.equal(contradictsStatus('Your order has been delivered.', 'READY'), true);
  assert.equal(contradictsStatus('It has not been delivered yet.', 'READY'), false);
  assert.equal(contradictsStatus('It will be delivered soon.', 'PICKED_UP'), false);
  assert.equal(contradictsStatus('Your order was delivered.', 'DELIVERED'), false);
});

test('a slow AI gives up within the budget and the rules answer', async () => {
  const { createLlm: make } = await import('../src/modules/support/llm.js');
  const slow = http.createServer(() => {}); // never answers
  await new Promise((resolve) => slow.listen(0, resolve));
  const llm = make({ apiKey: 'k', baseUrl: `http://localhost:${slow.address().port}`, model: 'm', timeoutMs: 300 });
  const app = createApp({ config: testConfig, locations: store.locations, events: noEvents, llm, pingMongo: ping, pingRedis: ping });
  const started = Date.now();
  const res = await ask(app, 'Where is my order?');
  assert.equal(res.body.answered_by, 'rules');
  assert.ok(Date.now() - started < 3000);
  slow.closeAllConnections();
  slow.close();
});
