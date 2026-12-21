import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectMongo, closeMongo } from '../src/db/mongo.js';
import { Order, Offer, WebhookEvent } from '../src/models/index.js';

const id = () => new mongoose.Types.ObjectId();
const DUPLICATE = { code: 11000 }; // MongoDB's "unique index broken" error
let mongo;

before(async () => {
  // A real MongoDB in memory. Replica set, because transactions need one.
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectMongo(mongo.getUri('tomato_test'));
});
after(async () => {
  await closeMongo();
  await mongo?.stop();
});

test('20 parallel creates with one idempotency key make one order', async () => {
  const data = { customerId: id(), restaurantId: id(), total: 250, idempotencyKey: 'k1' };
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => Order.create(data)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(await Order.countDocuments({ idempotencyKey: 'k1' }), 1);

  // A different customer may use the same key.
  await Order.create({ ...data, customerId: id() });
});

test('an order has one pending offer, and can move on after it expires', async () => {
  const orderId = id();
  const offer = () => ({ orderId, riderId: id(), expiresAt: new Date(Date.now() + 30_000) });
  const first = await Offer.create(offer());
  await assert.rejects(Offer.create(offer()), DUPLICATE);
  await Offer.updateOne({ _id: first._id }, { status: 'EXPIRED' });
  await Offer.create(offer());
});

test('an order can never have two accepted offers', async () => {
  const orderId = id();
  const accepted = () => ({ orderId, riderId: id(), status: 'ACCEPTED', expiresAt: new Date() });
  await Offer.create(accepted());
  await assert.rejects(Offer.create(accepted()), DUPLICATE);
});

test('the same webhook event is stored once', async () => {
  const event = { _id: 'evt_1', type: 'payment.succeeded' };
  await WebhookEvent.create(event);
  await assert.rejects(WebhookEvent.create(event), DUPLICATE);
});

test('order JSON has id, status and total', async () => {
  const order = await Order.create({ customerId: id(), restaurantId: id(), total: 99, idempotencyKey: 'k2' });
  const json = JSON.parse(JSON.stringify(order));
  assert.equal(json.id, String(order._id));
  assert.equal(json.status, 'PLACED');
  assert.equal(json.total, 99);
  assert.equal(json._id, undefined);
});
