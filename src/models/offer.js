import mongoose from 'mongoose';

export const OFFER_STATUSES = ['PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED'];

const offerSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    riderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: OFFER_STATUSES, default: 'PENDING' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// One live offer per order. Expired offers are ignored by this rule,
// so the order can still move on to the next rider.
offerSchema.index(
  { orderId: 1 },
  { unique: true, partialFilterExpression: { status: 'PENDING' }, name: 'one_pending_offer_per_order' }
);
// An order can be accepted only once, ever.
offerSchema.index(
  { orderId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'ACCEPTED' }, name: 'one_accepted_offer_per_order' }
);
// Finds offers whose time is over.
offerSchema.index({ status: 1, expiresAt: 1 });

export const Offer = mongoose.model('Offer', offerSchema);
