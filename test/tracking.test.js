import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { Order } from '../src/models/index.js';
import { createTracker } from '../src/modules/tracking/tracker.js';
import { startDispatch, startLocations, startMongo, stopMongo, testConfig } from './helpers.js';

const ping = async () => 'PONG';
const store = startLocations();
const { dispatch, stop: stopDispatch } = startDispatch(store, {});
const tracker = createTracker({ events: store.events, locations: store.locations });
let server, base, customer, otherCustomer, restaurant, rider;

const near = { lat: 40.0, lng: 77.0 }; // a city of its own
const home = { lat: 40.0, lng: 77.03 };

before(async () => {
  await startMongo();
  const deps = { config: testConfig, locations: store.locations, events: store.events, dispatch, tracker, pingMongo: ping, pingRedis: ping };
  server = createApp(deps).listen(0);
  base = `http://localhost:${server.address().port}`;
  const res = await post('/api/eval/actors', null, { riders: 1, restaurants: 1, customers: 2, near });
  [customer, otherCustomer] = res.body.customers;
  [restaurant] = res.body.restaurants;
  [rider] = res.body.riders;
  await store.locations.save([{ id: rider.id, lat: near.lat + 0.01, lng: near.lng }]);
});
after(async () => {
  await tracker.closeAll();
  server?.close();
  await stopDispatch();
  await store.stop();
  await stopMongo();
});

async function post(path, token, body, headers = {}) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const setStatus = (id, status, token) => post(`/api/orders/${id}/status`, token, { status });

// Opens the stream and reads it the way a browser would.
async function openStream(orderId, token) {
  const res = await fetch(`${base}/api/orders/${orderId}/track?access_token=${token}`);
  if (res.status !== 200) return { status: res.status, body: await res.json() };
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const received = [];
  let buffer = '';
  let ended = false;

  async function next(name, check = () => true, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
      const i = received.findIndex((e) => e.name === name && check(e.data));
      if (i !== -1) return received.splice(0, i + 1).at(-1).data;
      if (ended) throw new Error(`stream closed before "${name}"`);
      const timer = new Promise((_, reject) => setTimeout(() => reject(new Error(`no "${name}" event in time`)), end - Date.now()));
      const { value, done } = await Promise.race([reader.read(), timer]);
      if (done) ended = true;
      buffer += value ?? '';
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop();
      for (const block of blocks) {
        const name = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (name) received.push({ name, data: JSON.parse(data) });
      }
    }
  }
  const closed = async () => {
    while (!ended) ended = (await reader.read()).done;
    return true;
  };
  return { status: 200, next, closed, cancel: () => reader.cancel() };
}

async function newOrder(key) {
  const res = await post('/api/orders', customer.token,
    { restaurant_id: restaurant.id, items: [{ name: 'Dosa', qty: 1, price: 100 }], drop: home },
    { 'Idempotency-Key': key });
  return res.body.id;
}

test('only people on the order can open its stream', async () => {
  const id = await newOrder('who');
  assert.equal((await openStream(id, otherCustomer.token)).status, 403);
  assert.equal((await openStream(id, 'not-a-token')).status, 401);
  const res = await fetch(`${base}/api/orders/${id}/track`);
  assert.equal(res.status, 401);
});

test('a customer watches the whole journey live', async () => {
  const id = await newOrder('journey');
  const stream = await openStream(id, customer.token);
  assert.equal((await stream.next('status')).status, 'PLACED');
  assert.equal((await stream.next('eta')).reason, 'NO_RIDER_YET');

  await Order.updateOne({ _id: id }, { paidAt: new Date() });
  await setStatus(id, 'ACCEPTED', restaurant.token);
  assert.equal((await stream.next('status')).status, 'ACCEPTED');
  await setStatus(id, 'READY', restaurant.token);
  await stream.next('status', (s) => s.status === 'READY');

  const offer = await dispatch.offerToNextRider(id);
  assert.equal((await post(`/api/riders/${rider.id}/offers/${offer.id}/accept`, rider.token)).status, 200);
  assert.equal((await stream.next('status', (s) => s.rider_id)).rider_id, rider.id);
  const first = await stream.next('eta', (e) => e.eta_seconds);
  assert.equal(first.phase, 'TO_RESTAURANT');

  // The rider reaches the restaurant: a location event, and a smaller ETA.
  await post(`/api/riders/${rider.id}/location`, rider.token, near);
  const moved = await stream.next('location');
  assert.equal(moved.lat, near.lat);
  assert.ok((await stream.next('eta')).eta_seconds < first.eta_seconds);

  await setStatus(id, 'PICKED_UP', rider.token);
  await stream.next('eta', (e) => e.phase === 'TO_CUSTOMER');
  await setStatus(id, 'DELIVERED', rider.token);
  assert.equal((await stream.next('end')).status, 'DELIVERED');
  assert.ok(await stream.closed());
  assert.equal(tracker.openStreams(), 0);
});

test('a finished order sends its final state and closes', async () => {
  const id = await newOrder('finished');
  await setStatus(id, 'CANCELLED', customer.token);
  const stream = await openStream(id, customer.token);
  assert.equal((await stream.next('end')).status, 'CANCELLED');
  assert.ok(await stream.closed());
});

test('a closed browser tab frees its stream', async () => {
  const id = await newOrder('tab');
  const before = tracker.openStreams();
  const stream = await openStream(id, customer.token);
  await stream.next('eta');
  assert.equal(tracker.openStreams(), before + 1);
  await stream.cancel();
  for (let i = 0; i < 100 && tracker.openStreams() > before; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(tracker.openStreams(), before);
});
