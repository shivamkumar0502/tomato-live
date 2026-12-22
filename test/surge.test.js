import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Offer, Order } from '../src/models/index.js';
import { startDispatch, startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

const ping = async () => 'PONG';
const store = startLocations();
const { dispatch, stop } = startDispatch(store, { radiusKm: 5, surgeRadiusKm: 10 });
let app;
let city = 0;

before(async () => {
  await startMongo();
  app = createApp({ config: testConfig, locations: store.locations, events: store.events, dispatch, pingMongo: ping, pingRedis: ping });
});
after(async () => {
  await stop();
  await store.stop();
  await stopMongo();
});

// kmNorth: how far north of the restaurant each rider stands (1 degree of latitude is about 111 km).
async function newCity(kmNorth) {
  const near = { lat: -30 + city++ * 3, lng: 20 };
  const res = await request(app).post('/api/eval/actors').send({ riders: kmNorth.length, restaurants: 1, customers: 1, near });
  await store.locations.save(res.body.riders.map((r, i) => ({ id: r.id, lat: near.lat + kmNorth[i] / 111, lng: near.lng })));
  const order = () =>
    Order.create({
      customerId: res.body.customers[0].id, restaurantId: res.body.restaurants[0].id, total: 100, status: 'READY',
      paidAt: new Date(), pickupLocation: near, idempotencyKey: String(Math.random()),
    }).then((o) => o.id);
  return { riders: res.body.riders, order };
}

test('no free rider within 5 km: the order reaches one at 7 km', async () => {
  const { riders, order } = await newCity([7]);
  const offer = await dispatch.offerToNextRider(await order());
  assert.equal(String(offer.riderId), riders[0].id);
});

test('beyond the surge radius, the order waits in line', async () => {
  const { order } = await newCity([15]);
  const id = await order();
  assert.equal(await dispatch.offerToNextRider(id), null);
  assert.ok((await Order.findById(id)).lastTriedAt);
});

test('a nearer free rider is still preferred to a farther one', async () => {
  const { riders, order } = await newCity([7, 2]);
  const offer = await dispatch.offerToNextRider(await order());
  assert.equal(String(offer.riderId), riders[1].id);
});

test('when riders are short, a new order does not jump the line', async () => {
  const { riders, order } = await newCity([1]);
  await Order.updateOne({ _id: await order() }, {}); // keeps ids in time order
  const waiting = await order();
  await Order.updateOne({ _id: waiting }, { lastTriedAt: new Date(Date.now() - 60_000) }); // waited a minute already
  const fresh = await order();

  // The new order finds a free rider, but someone older is waiting: it joins the line.
  assert.equal(await dispatch.offerToNextRider(fresh, { newOrder: true }), null);
  await dispatch.sweep();
  const offers = await Offer.find({ riderId: riders[0].id }).sort({ createdAt: 1 });
  assert.ok(offers.length >= 1);
  assert.equal(String(offers[0].orderId), waiting);
});
