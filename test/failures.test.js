import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Offer, Order, User } from '../src/models/index.js';
import { createOffer } from '../src/modules/dispatch/offers.js';
import { startDispatch, startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

// Failure drills: break something on purpose, then check that no order is lost
// and every rule still holds. Offers last 1 s here instead of 30.
const TTL = 1000;
const ping = async () => 'PONG';
const store = startLocations();
const running = [];
let app;
let city = 0;

before(async () => {
  await startMongo();
  app = createApp({ config: testConfig, locations: store.locations, events: store.events, pingMongo: ping, pingRedis: ping });
});
after(async () => {
  for (const stop of running) await stop();
  await store.stop();
  await stopMongo();
});

function newDispatch() {
  const { dispatch, stop } = startDispatch(store, { ttlMs: TTL, sweepEveryMs: 300 });
  running.push(stop);
  return dispatch;
}

async function newCity(riders) {
  const near = { lat: 40 + city++ * 3, lng: -100 };
  const res = await request(app).post('/api/eval/actors').send({ riders, restaurants: 1, customers: 1, near });
  const ping = () => store.locations.save(res.body.riders.map((r, i) => ({ id: r.id, lat: near.lat + (i + 1) * 0.001, lng: near.lng })));
  await ping();
  const order = () =>
    Order.create({
      customerId: res.body.customers[0].id, restaurantId: res.body.restaurants[0].id, total: 100, status: 'READY',
      paidAt: new Date(), pickupLocation: near, idempotencyKey: String(Math.random()),
    }).then((o) => o.id);
  return { riders: res.body.riders, order, ping };
}

async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waited too long for: ${check}`);
    await sleep(50);
  }
}

test('worker crashed right after making an offer: the offer expires and the order moves on', async () => {
  const dispatch = newDispatch();
  const { riders, order } = await newCity(2);
  const id = await order();
  // What a crash leaves behind: an offer in MongoDB, but no expiry job and nothing
  // on the rider's board, so the rider never sees it.
  const { result: orphan } = await createOffer({ orderId: id, riderId: riders[0].id, ttlMs: TTL });
  assert.ok(orphan);
  assert.deepEqual(await dispatch.offersFor(riders[0].id), []);

  dispatch.start(); // its sweep finds the forgotten offer once its time is over
  await until(async () => (await Offer.findById(orphan._id)).status === 'EXPIRED');
  await until(async () => (await Offer.countDocuments({ orderId: id, status: 'PENDING' })) === 1);
  assert.equal((await User.findById(riders[0].id)).usedSlots + (await User.findById(riders[1].id)).usedSlots, 1, 'only the live offer holds a slot');
});

test('Redis forgot every rider position: orders wait, then go out once riders ping again', async () => {
  const dispatch = newDispatch();
  const { riders, order, ping } = await newCity(1);
  await store.wipe();
  const id = await order();
  assert.equal(await dispatch.offerToNextRider(id), null);
  assert.ok((await Order.findById(id)).lastTriedAt, 'the order is in line, not dropped');

  await ping(); // riders send their next position within 5 s
  await dispatch.sweep();
  assert.equal(String((await Offer.findOne({ orderId: id })).riderId), riders[0].id);
});

test('worker was down while orders became READY: a fresh worker serves all of them', async () => {
  const { riders, order } = await newCity(3);
  const ids = await Promise.all([order(), order(), order()]); // no jobs were ever queued for these
  const dispatch = newDispatch();
  dispatch.start();
  await until(async () => (await Offer.countDocuments({ orderId: { $in: ids }, status: 'PENDING' })) === 3);
  for (const rider of riders) assert.ok((await User.findById(rider.id)).usedSlots <= 2);
});

test('a rider who accepts after the worker lost the expiry job is still refused once time is up', async () => {
  newDispatch();
  const { riders, order } = await newCity(1);
  const id = await order();
  const { result: offer } = await createOffer({ orderId: id, riderId: riders[0].id, ttlMs: 200 });
  await sleep(300);
  const { acceptOffer } = await import('../src/modules/dispatch/offers.js');
  await assert.rejects(acceptOffer({ offerId: offer.id, riderId: riders[0].id }), { code: 'OFFER_EXPIRED' });
  assert.equal((await Order.findById(id)).riderId, null);
});
