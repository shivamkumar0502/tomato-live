import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { Order, User } from '../src/models/index.js';
import { startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

const ping = async () => 'PONG';
const store = startLocations();
const noEvents = { publish: async () => {}, subscribe: async () => async () => {} };
const noDispatch = { orderReady: async () => {}, orderEnded: async () => {} }; // see dispatch.test.js
let server, customer, otherCustomer, restaurant, rider;

const send = (method, path, token, body, headers = {}) => {
  const req = request(server)[method](path).set(headers);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req.send(body);
};
const placeOrder = (key, body = {}, token = customer.token) =>
  send('post', '/api/orders', token,
    { restaurant_id: restaurant.id, items: [{ name: 'Dosa', qty: 2, price: 80.1 }], ...body },
    { 'Idempotency-Key': key });
const setStatus = (id, status, token) => send('post', `/api/orders/${id}/status`, token, { status });

const sign = (raw, { secret = testConfig.WEBHOOK_SECRET, t = Math.floor(Date.now() / 1000) } = {}) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
const webhook = (raw, signature) =>
  request(server).post('/api/payments/webhook').type('json').set('X-Signature', signature).send(raw);
const payment = (orderId, { id = `evt_${orderId}`, amount = 160.2 } = {}) =>
  JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: orderId, amount } });
const pay = (orderId, options) => {
  const raw = payment(orderId, options);
  return webhook(raw, sign(raw));
};
const isPaid = async (id) => (await Order.findById(id)).paidAt !== null;

before(async () => {
  await startMongo();
  server = createApp({ config: testConfig, locations: store.locations, dispatch: noDispatch, events: noEvents, pingMongo: ping, pingRedis: ping }).listen(0);
  const res = await send('post', '/api/eval/actors', null, {
    riders: 1, restaurants: 1, customers: 2, near: { lat: 25.6, lng: 85.1 }, rider_capacity: 3,
  });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body.riders[0]).sort(), ['capacity', 'id', 'token']);
  assert.equal(res.body.riders[0].capacity, 3);
  [customer, otherCustomer] = res.body.customers;
  [restaurant] = res.body.restaurants;
  [rider] = res.body.riders;
});
after(async () => {
  server?.close();
  await store.stop();
  await stopMongo();
});

test('register and log in; nobody can register as admin', async () => {
  const body = { role: 'customer', name: 'Asha', email: 'Asha@Example.com', password: 'long-enough' };
  const made = await send('post', '/api/auth/register', null, body);
  assert.equal(made.status, 201);
  assert.equal(made.body.user.passwordHash, undefined);
  assert.equal((await send('post', '/api/auth/register', null, body)).body.error.code, 'EMAIL_TAKEN');

  const login = await send('post', '/api/auth/login', null, { email: 'asha@example.com', password: 'long-enough' });
  assert.equal(login.status, 200);
  assert.equal((await send('get', '/api/auth/me', login.body.token)).body.user.role, 'customer');
  assert.equal((await send('post', '/api/auth/login', null, { email: 'asha@example.com', password: 'wrong' })).status, 401);
  assert.equal((await send('post', '/api/auth/register', null, { ...body, role: 'admin' })).status, 400);
});

test('missing, forged and unsigned tokens get 401; wrong role gets 403', async () => {
  assert.equal((await send('get', `/api/orders/${customer.id}`)).status, 401);
  const claims = { sub: customer.id, role: 'admin' };
  assert.equal((await send('get', '/api/auth/me', jwt.sign(claims, 'another-secret'))).status, 401);
  assert.equal((await send('get', '/api/auth/me', jwt.sign(claims, null, { algorithm: 'none' }))).status, 401);
  assert.equal((await placeOrder('role', {}, rider.token)).status, 403);
});

test('20 parallel requests with one key create one order', async () => {
  const all = await Promise.all(Array.from({ length: 20 }, () => placeOrder('same-key')));
  assert.equal(new Set(all.map((r) => r.body.id)).size, 1);
  assert.equal(all.filter((r) => r.status === 201).length, 1);
  assert.equal(all.filter((r) => r.status === 200).length, 19);
  assert.equal(all[0].body.total, 160.2);
  assert.equal(all[0].body.status, 'PLACED');

  const reused = await placeOrder('same-key', { items: [{ name: 'Idli', qty: 1, price: 40 }] });
  assert.equal(reused.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
});

test('bad order requests are 400 and name the field', async () => {
  const noKey = await send('post', '/api/orders', customer.token, {});
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.details[0].field, 'Idempotency-Key');
  const badQty = await placeOrder('bad', { items: [{ name: 'Dosa', qty: -1, price: 80 }] });
  assert.equal(badQty.status, 400);
  assert.equal(badQty.body.error.details[0].field, 'items.0.qty');
  assert.equal((await placeOrder('bad2', { restaurant_id: customer.id })).status, 404);
});

test('only people on the order can see it', async () => {
  const { body } = await placeOrder('private');
  const get = (token) => send('get', `/api/orders/${body.id}`, token);
  assert.equal((await get(customer.token)).status, 200);
  assert.equal((await get(restaurant.token)).status, 200);
  assert.equal((await get(otherCustomer.token)).status, 403);
  assert.equal((await get(rider.token)).status, 403);
});

test('full journey: payment first, no skipping, and the rider slot is freed', async () => {
  const { id } = (await placeOrder('journey')).body;
  assert.equal((await setStatus(id, 'ACCEPTED', restaurant.token)).body.error.code, 'PAYMENT_REQUIRED');
  assert.equal((await pay(id)).status, 200);
  assert.equal((await setStatus(id, 'READY', restaurant.token)).body.error.code, 'ILLEGAL_TRANSITION');
  assert.equal((await setStatus(id, 'ACCEPTED', restaurant.token)).status, 200);
  assert.equal((await setStatus(id, 'CANCELLED', customer.token)).status, 403);
  assert.equal((await setStatus(id, 'READY', restaurant.token)).status, 200);

  await Order.updateOne({ _id: id }, { riderId: rider.id }); // dispatch.test.js covers the real way
  await User.updateOne({ _id: rider.id }, { usedSlots: 1 });
  assert.equal((await setStatus(id, 'PICKED_UP', rider.token)).status, 200);
  const done = await setStatus(id, 'DELIVERED', rider.token);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.history.map((h) => h.status), ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED']);
  assert.equal((await User.findById(rider.id)).usedSlots, 0);
  assert.equal((await setStatus(id, 'CANCELLED', restaurant.token)).status, 409);
});

test('accept and cancel at the same moment: exactly one wins', async () => {
  for (let i = 0; i < 10; i++) {
    const { id } = (await placeOrder(`race-${i}`)).body;
    await Order.updateOne({ _id: id }, { paidAt: new Date() });
    const results = await Promise.all([
      setStatus(id, 'ACCEPTED', restaurant.token),
      setStatus(id, 'CANCELLED', customer.token),
    ]);
    const won = results.filter((r) => r.status === 200);
    assert.equal(won.length, 1, JSON.stringify(results.map((r) => r.body)));
    const { status, history } = await Order.findById(id);
    assert.equal(status, won[0].body.status);
    assert.equal(history.length, 2);
  }
});

test('eval route does not exist when the flag is off', async () => {
  const app = createApp({ config: { ...testConfig, EVAL_ENABLED: false }, pingMongo: ping, pingRedis: ping });
  assert.equal((await request(app).post('/api/eval/actors').send({ riders: 1 })).status, 404);
});

test('forged, tampered, old and unsigned webhooks are rejected and change nothing', async () => {
  const { id } = (await placeOrder('forged')).body;
  const raw = payment(id);
  const now = Math.floor(Date.now() / 1000);
  const bad = [
    await webhook(raw, sign(raw, { secret: 'attacker' })),
    await webhook(raw.replace('160.2', '1.2'), sign(raw)),
    await webhook(raw, sign(raw, { t: now - 600 })),
    await webhook(raw, sign(raw, { t: now - 600 }).replace(`t=${now - 600}`, `t=${now}`)),
    await webhook(raw, 't=abc,v1=xyz'),
    await request(server).post('/api/payments/webhook').type('json').send(raw),
  ];
  for (const res of bad) {
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_SIGNATURE');
  }
  assert.equal(await isPaid(id), false);
});

test('signature covers the exact bytes, so unusual spacing still works', async () => {
  const { id } = (await placeOrder('spacing')).body;
  const raw = `{ "id":"evt_space",  "type":"payment.succeeded","data":{"order_id":"${id}", "amount":160.20} }`;
  assert.equal((await webhook(raw, sign(raw))).status, 200);
  assert.equal(await isPaid(id), true);
});

test('the same event sent 10 times at once is processed once', async () => {
  const { id } = (await placeOrder('replay')).body;
  const all = await Promise.all(Array.from({ length: 10 }, () => pay(id)));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
  assert.ok(all.filter((r) => r.status !== 200).every((r) => r.body.error.code === 'WEBHOOK_REPLAYED'));
  const { paidAt } = await Order.findById(id);
  assert.equal((await pay(id, { id: 'evt_second' })).status, 200);
  assert.deepEqual((await Order.findById(id)).paidAt, paidAt);
});

test('a wrong amount is refused, and the event can be retried', async () => {
  const { id } = (await placeOrder('amount')).body;
  assert.equal((await pay(id, { amount: 1 })).body.error.code, 'AMOUNT_MISMATCH');
  assert.equal(await isPaid(id), false);
  assert.equal((await pay(id)).status, 200);
  assert.equal(await isPaid(id), true);
});

test('a rider can send only their own location', async () => {
  const at = { lat: 25.61, lng: 85.14 };
  const ok = await send('post', `/api/riders/${rider.id}/location`, rider.token, at);
  assert.equal(ok.status, 200);
  const seen = (await send('get', `/api/riders/${rider.id}`, rider.token)).body;
  assert.equal(seen.online, true);
  assert.ok(Math.abs(seen.location.lat - at.lat) < 0.0001);
  assert.equal((await send('post', `/api/riders/${customer.id}/location`, rider.token, at)).status, 403);
  assert.equal((await send('post', `/api/riders/${rider.id}/location`, customer.token, at)).status, 403);
  assert.equal((await send('post', `/api/riders/${rider.id}/location`, rider.token, { lat: 95, lng: 0 })).status, 400);
});

test('amount may be sent in rupees or in paise', async () => {
  const { id } = (await placeOrder('paise')).body;
  assert.equal((await pay(id, { amount: 16020 })).status, 200);
  assert.equal(await isPaid(id), true);
});

test('order body also accepts camelCase names', async () => {
  const res = await send('post', '/api/orders', customer.token,
    { restaurantId: restaurant.id, items: [{ name: 'Dosa', quantity: 3, price: 10 }] },
    { 'Idempotency-Key': 'camel' });
  assert.equal(res.status, 201);
  assert.equal(res.body.total, 30);
});
