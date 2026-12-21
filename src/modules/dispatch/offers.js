import mongoose from 'mongoose';
import { Offer, Order, User } from '../../models/index.js';
import { AppError } from '../../middleware/errors.js';

// Every change to an offer lives in this file, and each one is a transaction.
//
// The rule behind it all: a rider's slot is taken when the offer is MADE, not when
// it is accepted. So usedSlots = accepted orders + pending offers, and a rider can
// never be offered more than they can carry.

// Thrown inside a transaction to undo it on purpose.
class Stop extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// Runs all of `work`, or none of it. If two transactions touch the same document,
// MongoDB lets one through and the driver runs the other again from the start.
async function inTransaction(work) {
  let result;
  try {
    await mongoose.connection.transaction(async (session) => {
      result = await work(session);
    });
    return { result };
  } catch (err) {
    if (err instanceof Stop) return { reason: err.reason };
    throw err;
  }
}

export const hasFreeSlot = { $expr: { $lt: ['$usedSlots', '$capacity'] } };

export function releaseSlot(riderId, session) {
  return User.updateOne({ _id: riderId, usedSlots: { $gt: 0 } }, { $inc: { usedSlots: -1 } }, { session });
}

export function createOffer({ orderId, riderId, ttlMs }) {
  return inTransaction(async (session) => {
    const _id = new mongoose.Types.ObjectId();

    // offerId: null means nobody is holding an offer for this order right now.
    const order = await Order.updateOne(
      { _id: orderId, status: 'READY', riderId: null, offerId: null },
      { offerId: _id },
      { session }
    );
    if (order.modifiedCount === 0) throw new Stop('ORDER_NOT_WAITING');

    // Check and add in one step, so two offers cannot both take the last slot.
    const rider = await User.updateOne({ _id: riderId, ...hasFreeSlot }, { $inc: { usedSlots: 1 } }, { session });
    if (rider.modifiedCount === 0) throw new Stop('RIDER_FULL');

    const [offer] = await Offer.create(
      [{ _id, orderId, riderId, expiresAt: new Date(Date.now() + ttlMs) }],
      { session }
    );
    return offer;
  });
}

export async function acceptOffer({ offerId, riderId }) {
  const { result, reason } = await inTransaction(async (session) => {
    // The clock is checked here, in the database filter. A late accept fails even
    // if the job that expires offers is running behind.
    const offer = await Offer.findOneAndUpdate(
      { _id: offerId, riderId, status: 'PENDING', expiresAt: { $gt: new Date() } },
      { status: 'ACCEPTED' },
      { session }
    );
    if (!offer) throw new Stop('NOT_OPEN');

    const order = await Order.findOneAndUpdate(
      { _id: offer.orderId, status: 'READY', riderId: null, offerId },
      { riderId, assignedAt: new Date() },
      { session, returnDocument: 'after' }
    );
    if (!order) throw new Stop('ORDER_NOT_WAITING');
    return order;
  });
  if (result) return result;
  if (reason === 'ORDER_NOT_WAITING') throw new AppError(409, 'ORDER_NOT_AVAILABLE', 'Order is no longer waiting for a rider');

  const offer = await Offer.findOne({ _id: offerId, riderId });
  if (!offer) throw new AppError(404, 'OFFER_NOT_FOUND', 'No such offer for this rider');
  // A double tap or a network retry: the first one worked, so say so again.
  if (offer.status === 'ACCEPTED') return Order.findById(offer.orderId);
  if (offer.status === 'CANCELLED') throw new AppError(409, 'OFFER_CANCELLED', 'The order was cancelled');
  throw new AppError(409, 'OFFER_EXPIRED', 'The time to accept this offer is over');
}

// Does nothing if the offer was already accepted, cancelled or expired.
export function expireOffer(offerId) {
  return inTransaction(async (session) => {
    const offer = await Offer.findOneAndUpdate(
      { _id: offerId, status: 'PENDING', expiresAt: { $lte: new Date() } },
      { status: 'EXPIRED' },
      { session }
    );
    if (!offer) throw new Stop('NOT_OPEN');
    await releaseSlot(offer.riderId, session);
    await Order.updateOne({ _id: offer.orderId, offerId }, { offerId: null }, { session });
    return offer;
  });
}

// Used while cancelling an order, inside that transaction.
export async function cancelPendingOffer(orderId, session) {
  const offer = await Offer.findOneAndUpdate({ orderId, status: 'PENDING' }, { status: 'CANCELLED' }, { session });
  if (offer) await releaseSlot(offer.riderId, session);
  return offer;
}
