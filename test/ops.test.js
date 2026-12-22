import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Offer, Order } from '../src/models/index.js';
import { signToken } from '../src/lib/token.js';
import { startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

const store = startLocations();
const ping = async () => 'PONG';
const noEvents = { publish: async () => {}, subscribe: async () => async () => {} };
const admin = signToken({ _id: 'admin', role: 'admin' }, testConfig.JWT_SECRET);
let app, actors;

before(async () => {
  await startMongo();
  app = createApp({ config: testConfig, locations: store.locations, events: noEvents, pingMongo: ping, pingRedis: ping });
  actors = (await request(app).post('/api/eval/actors').send({ riders: 2, restaurants: 1, customers: 1, near: { lat: 20, lng: 80 } })).body;
  const order = await request(app).post('/api/orders').set('Authorization', `Bearer ${actors.customers[0].token}`)
    .set('Idempotency-Key', 'ops').send({ restaurant_id: actors.restaurants[0].id, items: [{ name: 'Idli', qty: 1, price: 50 }], drop: { lat: 20.01, lng: 80.01 } });
  await Order.updateOne({ _id: order.body.id }, { status: 'READY', riderId: actors.riders[0].id });
});
after(async () => {
  await store.stop();
  await stopMongo();
});

test('the page is served, and the site root opens it', async () => {
  const page = await request(app).get('/ops');
  assert.equal(page.status, 200);
  assert.match(page.text, /Tomato/);
  const root = await request(app).get('/');
  assert.equal(root.status, 302);
  assert.equal(root.headers.location, '/ops');
});

test('snapshot shows online riders, active orders with ETA, and counts; admins only', async () => {
  const res = await request(app).get('/api/ops/snapshot').set('Authorization', `Bearer ${admin}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.riders.length, 2);
  assert.ok(res.body.riders[0].capacity > 0);
  const [order] = res.body.orders;
  assert.equal(order.status, 'READY');
  assert.equal(order.rider_id, actors.riders[0].id);
  assert.equal(order.eta.phase, 'TO_RESTAURANT');
  assert.equal(res.body.double_assignments, 0);
  const customer = await request(app).get('/api/ops/snapshot').set('Authorization', `Bearer ${actors.customers[0].token}`);
  assert.equal(customer.status, 403);
});

test('the double assignment counter really reads the data', async () => {
  const orderId = (await Order.findOne())._id;
  // Write a forbidden state straight into the collection, past the unique index rules.
  await Offer.collection.dropIndex('one_accepted_offer_per_order');
  await Offer.collection.insertMany([
    { orderId, riderId: actors.riders[0].id, status: 'ACCEPTED', expiresAt: new Date() },
    { orderId, riderId: actors.riders[1].id, status: 'ACCEPTED', expiresAt: new Date() },
  ]);
  const res = await request(app).get('/api/ops/snapshot').set('Authorization', `Bearer ${admin}`);
  assert.equal(res.body.double_assignments, 1);
});
