import mongoose from 'mongoose';

// The provider's event id is our _id, and _id is always unique in MongoDB.
// Saving the same event twice therefore fails, which is how we spot a replay.
const webhookEventSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    type: { type: String, required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
  },
  { timestamps: true }
);

export const WebhookEvent = mongoose.model('WebhookEvent', webhookEventSchema);
