import mongoose from 'mongoose';

export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];

const ref = { type: mongoose.Schema.Types.ObjectId, ref: 'User' };

const orderSchema = new mongoose.Schema(
  {
    customerId: { ...ref, required: true },
    restaurantId: { ...ref, required: true },
    riderId: { ...ref, default: null }, // null = nobody assigned yet

    items: [{ _id: false, name: String, qty: Number, price: Number }],
    total: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ORDER_STATUSES, default: 'PLACED' },
    paidAt: { type: Date, default: null },
    dropLocation: { lat: Number, lng: Number },

    idempotencyKey: { type: String, required: true },
    // When each status happened. "Why is it late?" will be answered from this.
    history: [{ _id: false, status: String, at: { type: Date, default: Date.now } }],
  },
  { timestamps: true }
);

// Same customer + same key = same order, even if two requests arrive together.
orderSchema.index({ customerId: 1, idempotencyKey: 1 }, { unique: true });
// Fast lookup of READY orders that still need a rider.
orderSchema.index({ status: 1, riderId: 1 });

// The API contract uses "id", not "_id".
orderSchema.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: (_doc, json) => {
    delete json._id;
    delete json.idempotencyKey;
    return json;
  },
});

export const Order = mongoose.model('Order', orderSchema);
