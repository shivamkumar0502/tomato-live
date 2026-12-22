import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Offer, Order, User } from '../src/models/index.js';
import { startDispatch, startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

const TTL = 1500; // instead of 30 seconds
const ping = async () => 'PONG';
const store = startLocations();
const { dispatch, stop: stopDispatch } = startDispatch(store, { ttlMs: TTL, sweepEveryMs: 500 });
let server;
let city = 0;

before(async () => {
  await startMongo();
  server = createApp({ config: testConfig, locations: store.locations, events: store.events, dispatch, pingMongo: ping, pingRedis: ping }).listen(0);
});
after(async () => {
  server?.close();
  await stopDispatch();
  await store.stop();
  await stopMongo();
});

const send = (method, path, token, body) =>
  request(server)[method](path).set('Authorization', `Bearer ${token}`).send(body);

// Every test gets its own far away city, so its riders are never seen by another test.
async function newCity(riders, capacity = 2) {
  const near = { lat: 10 + city++ * 2, lng: 77 };
  const res = await request(server).post('/api/eval/actors')
    .send({ riders, restaurants: 1, customers: 1, near, rider_capacity: capacity });
  const [restaurant] = res.body.restaurants;
  const [customer] = res.body.customers;
  // Rider 0 is the nearest, then rider 1, and so on.
  await store.locations.save(res.body.riders.map((r, i) => ({ id: r.id, lat: near.lat + (i + 1) * 0.0002, lng: near.lng })));

  const readyOrder = () =>
    Order.create({
      customerId: customer.id, restaurantId: restaurant.id, total: 100, status: 'READY',
      paidAt: new Date(), pickupLocation: near, idempotencyKey: String(Math.random()),
    }).then((order) => order.id);

  return { near, riders: res.body.riders, restaurant, customer, readyOrder };
}

const offers = async (rider) => (await send('get', `/api/riders/${rider.id}/offers`, rider.token)).body.offers;
const accept = (rider, offerId) => send('post', `/api/riders/${rider.id}/offers/${offerId}/accept`, rider.token);

async function until(check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waited too long for: ${check}`);
    await sleep(25);
  }
}

// What must be true at every moment, whatever happened before.
async function checkRules(riders) {
  for (const { id } of riders) {
    const [user, carrying, pending] = await Promise.all([
      User.findById(id),
      Order.countDocuments({ riderId: id, status: { $in: ['READY', 'PICKED_UP'] } }),
      Offer.countDocuments({ riderId: id, status: 'PENDING' }),
    ]);
    assert.equal(user.usedSlots, carrying + pending, 'slots match the real work');
    assert.ok(user.usedSlots <= user.capacity, 'never more than capacity');
  }
}

// First without the worker: call the steps directly, all at the same moment.

test('20 dispatch jobs for one order at once make one offer', async () => {
  const { riders, readyOrder } = await newCity(5);
  const orderId = await readyOrder();
  await Promise.all(Array.from({ length: 20 }, () => dispatch.offerToNextRider(orderId)));
  assert.equal(await Offer.countDocuments({ orderId }), 1);
  assert.equal((await Offer.findOne({ orderId })).riderId.toString(), riders[0].id);
  await checkRules(riders);
});

test('one rider with capacity 2 and 10 orders at once gets exactly 2 offers', async () => {
  const { riders, readyOrder } = await newCity(1);
  const ids = await Promise.all(Array.from({ length: 10 }, readyOrder));
  await Promise.all(ids.map((id) => dispatch.offerToNextRider(id)));
  assert.equal(await Offer.countDocuments({ riderId: riders[0].id }), 2);
  await checkRules(riders);
});

test('10 accepts of one offer at once: assigned once, and repeats get the same answer', async () => {
  const { riders: [rider, other], readyOrder } = await newCity(2);
  const orderId = await readyOrder();
  const offer = await dispatch.offerToNextRider(orderId);
  assert.deepEqual(await offers(rider), [{ offer_id: offer.id, order_id: orderId }]);
  assert.equal((await accept(other, offer.id)).status, 404);

  const all = await Promise.all(Array.from({ length: 10 }, () => accept(rider, offer.id)));
  assert.deepEqual([...new Set(all.map((r) => r.status))], [200]);
  assert.equal((await Order.findById(orderId)).riderId.toString(), rider.id);
  assert.deepEqual(await offers(rider), []);
  await checkRules([rider, other]);
});

test('accept after the timeout is refused, and the next rider gets the order', async () => {
  const { riders, readyOrder } = await newCity(2);
  const orderId = await readyOrder();
  const first = await dispatch.offerToNextRider(orderId);
  await sleep(TTL + 50);

  // Nothing has expired the offer yet. The time check alone must stop this.
  const late = await accept(riders[0], first.id);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'OFFER_EXPIRED');
  assert.equal((await Order.findById(orderId)).riderId, null);

  await dispatch.expire(first.id);
  const [second] = await offers(riders[1]);
  assert.equal(second.order_id, orderId);
  assert.equal((await accept(riders[1], second.offer_id)).status, 200);
  assert.equal((await accept(riders[0], first.id)).status, 409);
  assert.equal((await Order.findById(orderId)).riderId.toString(), riders[1].id);
  await checkRules(riders);
});

test('accept and expire at the same moment: only one happens', async () => {
  const { riders: [rider], readyOrder } = await newCity(1);
  for (let i = 0; i < 8; i++) {
    const orderId = await readyOrder();
    const offer = await dispatch.offerToNextRider(orderId);
    await Offer.updateOne({ _id: offer.id }, { expiresAt: new Date(Date.now() + 15) });
    const [res] = await Promise.all([sleep(i * 3).then(() => accept(rider, offer.id)), sleep(16).then(() => dispatch.expire(offer.id))]);
    const order = await Order.findById(orderId);
    assert.equal(order.riderId !== null, res.status === 200);
    await checkRules([rider]);
    // Clean up for the next round.
    await Offer.deleteMany({ orderId });
    await Order.deleteOne({ _id: orderId });
    await User.updateOne({ _id: rider.id }, { usedSlots: 0 });
  }
});

test('accept and cancel at the same moment never leave a slot behind', async () => {
  const { riders: [rider], readyOrder } = await newCity(1);
  const { signToken } = await import('../src/lib/token.js');
  const admin = signToken({ _id: 'admin', role: 'admin' }, testConfig.JWT_SECRET);
  for (let i = 0; i < 8; i++) {
    const orderId = await readyOrder();
    const offer = await dispatch.offerToNextRider(orderId);
    const [, cancelled] = await Promise.all([
      accept(rider, offer.id),
      send('post', `/api/orders/${orderId}/status`, admin, { status: 'CANCELLED' }),
    ]);
    assert.equal(cancelled.status, 200);
    await checkRules([rider]);
    assert.equal((await User.findById(rider.id)).usedSlots, 0);
  }
});

// From here on, with the real queue and worker.

test('READY through the API reaches the nearest rider, then moves on after the timeout', async () => {
  dispatch.start();
  const { riders, restaurant, readyOrder } = await newCity(2);
  const orderId = await readyOrder();
  await Order.updateOne({ _id: orderId }, { status: 'ACCEPTED' });
  assert.equal((await send('post', `/api/orders/${orderId}/status`, restaurant.token, { status: 'READY' })).status, 200);
  await until(async () => (await offers(riders[0])).length === 1);
  const [offer] = await until(async () => {
    const list = await offers(riders[1]);
    return list.length > 0 && list;
  });
  assert.equal((await accept(riders[1], offer.offer_id)).status, 200);
});

test('an order whose job was lost is found by the sweep, even behind a broken order', async () => {
  const { riders, readyOrder } = await newCity(1);
  await Order.updateOne({ _id: await readyOrder() }, { $unset: { pickupLocation: 1 } });
  await readyOrder(); // straight into the database: no job was ever queued
  await until(async () => (await offers(riders[0])).length === 1);
});

test('rush: 30 riders, 90 orders, every order delivered by exactly one rider', async () => {
  const { riders, restaurant, readyOrder } = await newCity(30);
  const ids = await Promise.all(Array.from({ length: 90 }, readyOrder));
  await Order.updateMany({ _id: { $in: ids } }, { status: 'ACCEPTED' });

  let running = true;
  const wins = new Map(); // order id -> riders who were told "accepted"
  const ride = async (rider, i) => {
    while (running) {
      for (const { offer_id: offerId, order_id: orderId } of await offers(rider)) {
        if (i % 10 === 0 && Math.random() < 0.3) continue; // some riders ignore offers
        const res = await accept(rider, offerId);
        if (res.status !== 200) continue;
        wins.set(orderId, [...(wins.get(orderId) ?? []), rider.id]);
        for (const status of ['PICKED_UP', 'DELIVERED']) {
          const moved = await send('post', `/api/orders/${orderId}/status`, rider.token, { status });
          assert.equal(moved.status, 200, JSON.stringify(moved.body));
        }
      }
      await sleep(50);
    }
  };
  const work = Promise.all(riders.map(ride));
  try {
    await Promise.all(ids.map((id) => send('post', `/api/orders/${id}/status`, restaurant.token, { status: 'READY' })));
    await until(async () => (await Order.countDocuments({ _id: { $in: ids }, status: 'DELIVERED' })) === 90, 60_000);
  } finally {
    running = false;
    await work;
  }

  assert.equal(wins.size, 90);
  assert.ok([...wins.values()].every((list) => list.length === 1), 'no order was won twice');
  assert.equal(await Offer.countDocuments({ orderId: { $in: ids }, status: 'ACCEPTED' }), 90);
  await checkRules(riders);
});
