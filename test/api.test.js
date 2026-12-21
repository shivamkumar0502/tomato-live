import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { Order, User } from '../src/models/index.js';
import { startMongo, stopMongo, testConfig } from './helpers.js';

const ping = async () => 'PONG';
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

before(async () => {
  await startMongo();
  server = createApp({ config: testConfig, pingMongo: ping, pingRedis: ping }).listen(0);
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
  await Order.updateOne({ _id: id }, { paidAt: new Date() }); // the webhook does this on Day 3
  assert.equal((await setStatus(id, 'READY', restaurant.token)).body.error.code, 'ILLEGAL_TRANSITION');
  assert.equal((await setStatus(id, 'ACCEPTED', restaurant.token)).status, 200);
  assert.equal((await setStatus(id, 'CANCELLED', customer.token)).status, 403);
  assert.equal((await setStatus(id, 'READY', restaurant.token)).status, 200);

  await Order.updateOne({ _id: id }, { riderId: rider.id }); // dispatch does this on Day 4
  await User.updateOne({ _id: rider.id }, { activeOrders: 1 });
  assert.equal((await setStatus(id, 'PICKED_UP', rider.token)).status, 200);
  const done = await setStatus(id, 'DELIVERED', rider.token);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.history.map((h) => h.status), ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED']);
  assert.equal((await User.findById(rider.id)).activeOrders, 0);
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
