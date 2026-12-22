import mongoose from 'mongoose';

export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];

const ref = { type: mongoose.Schema.Types.ObjectId, ref: 'User' };

const orderSchema = new mongoose.Schema(
  {
    customerId: { ...ref, required: true },
    restaurantId: { ...ref, required: true },
    riderId: { ...ref, default: null }, // null = nobody assigned yet
    offerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Offer', default: null }, // the current offer
    assignedAt: { type: Date, default: null },
    lastTriedAt: { type: Date, default: null }, // last time dispatch found nobody

    items: [{ _id: false, name: String, qty: Number, price: Number }],
    total: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ORDER_STATUSES, default: 'PLACED' },
    paidAt: { type: Date, default: null },
    pickupLocation: { lat: Number, lng: Number }, // copied from the restaurant, so dispatch needs no extra read
    dropLocation: { lat: Number, lng: Number },

    idempotencyKey: { type: String, required: true },
    requestHash: String, // spots the same key being sent with a different order
    // When each status happened. "Why is it late?" will be answered from this.
    history: [{ _id: false, status: String, at: { type: Date, default: Date.now } }],
  },
  { timestamps: true }
);

// Same customer + same key = same order, even if two requests arrive together.
orderSchema.index({ customerId: 1, idempotencyKey: 1 }, { unique: true });
// Fast lookup of READY orders that still need a rider.
orderSchema.index({ status: 1, riderId: 1, offerId: 1, lastTriedAt: 1 });

// What the API shows. Listed field by field, so a new internal field never leaks out.
// Works on a full Mongoose document and on a plain object from .lean().
export function orderView(order) {
  return {
    id: String(order._id),
    status: order.status,
    total: order.total,
    items: order.items.map(({ name, qty, price }) => ({ name, qty, price })),
    customer_id: String(order.customerId),
    restaurant_id: String(order.restaurantId),
    rider_id: order.riderId ? String(order.riderId) : null,
    paid: Boolean(order.paidAt),
    drop: order.dropLocation?.lat == null ? null : { lat: order.dropLocation.lat, lng: order.dropLocation.lng },
    history: order.history.map(({ status, at }) => ({ status, at })),
    created_at: order.createdAt,
  };
}
orderSchema.set('toJSON', { transform: orderView });

export const Order = mongoose.model('Order', orderSchema);
