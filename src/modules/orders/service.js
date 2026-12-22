import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { Order, User } from '../../models/index.js';
import { cancelPendingOffer, releaseSlot } from '../dispatch/offers.js';
import { orderEvent, orderTopic } from '../../lib/events.js';
import { AppError } from '../../middleware/errors.js';
import { checkTransition, isFinal } from './stateMachine.js';

const DUPLICATE_KEY = 11000;

export async function createOrder({ customerId, idempotencyKey, input }) {
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');

  const restaurant = await User.findOne({ _id: input.restaurant_id, role: 'restaurant' }).select('location').lean();
  if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'No such restaurant');

  // Add up in paise (whole numbers), because 0.1 + 0.2 is not exactly 0.3.
  const paise = input.items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.qty, 0);

  try {
    // Just insert. Checking "does it exist?" first would leave a gap in which
    // a second request could slip through; the unique index has no gap.
    const order = await Order.create({
      customerId,
      restaurantId: input.restaurant_id,
      items: input.items,
      total: paise / 100,
      pickupLocation: restaurant.location,
      dropLocation: input.drop,
      idempotencyKey,
      requestHash,
      history: [{ status: 'PLACED' }],
    });
    return { order, created: true };
  } catch (err) {
    if (err.code !== DUPLICATE_KEY) throw err;
    const order = await Order.findOne({ customerId, idempotencyKey });
    if (order.requestHash !== requestHash) {
      throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This key was already used for a different order');
    }
    return { order, created: false };
  }
}

// Loads an order only if this user is part of it.
// .lean(): a plain object, not a full Mongoose document. Measured: hydrating
// documents was a large part of Mongoose's 12% of CPU under load.
export async function getOrderFor(user, orderId) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'No such order');

  const owner = { customer: order.customerId, restaurant: order.restaurantId, rider: order.riderId };
  if (user.role !== 'admin' && String(owner[user.role]) !== user.id) {
    throw new AppError(403, 'FORBIDDEN', 'This is not your order');
  }
  return order;
}

export async function changeStatus({ user, orderId, to, dispatch, events }) {
  const current = await getOrderFor(user, orderId);
  checkTransition(current, to, user.role);

  // The check above read the order a moment ago. Repeating the old status in the
  // filter means the update works only if nobody has changed it since then.
  const move = (session) =>
    Order.findOneAndUpdate(
      { _id: orderId, status: current.status },
      { $set: { status: to }, $push: { history: { status: to, at: new Date() } } },
      { returnDocument: 'after', session, lean: true }
    );

  let updated;
  let cancelledOffer = null;
  if (!isFinal(to)) {
    updated = await move();
  } else {
    // The order ends, so its rider gets a free slot back. Both changes happen or neither.
    await mongoose.connection.transaction(async (session) => {
      updated = await move(session);
      if (!updated) return;
      if (updated.riderId) await releaseSlot(updated.riderId, session);
      else cancelledOffer = await cancelPendingOffer(orderId, session);
    });
  }

  if (!updated) throw new AppError(409, 'CONFLICT', 'Order was changed by someone else, load it again');

  await events.publish(orderTopic(orderId), orderEvent(updated));
  // Only puts a job on the queue. Finding a rider never happens inside this request.
  if (to === 'READY') await dispatch.orderReady(orderId);
  if (isFinal(to)) await dispatch.orderEnded(cancelledOffer);
  return updated;
}
