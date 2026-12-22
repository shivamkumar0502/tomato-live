import mongoose from 'mongoose';
import { Order, WebhookEvent } from '../../models/index.js';
import { AppError } from '../../middleware/errors.js';

const DUPLICATE_KEY = 11000;
const toPaise = (rupees) => Math.round(rupees * 100);

// The brief does not say whether amount is in rupees or paise, so both are accepted:
// 160.2 and 16020 both pay an order of 160.20.
const amountMatches = (amount, total) => toPaise(amount) === toPaise(total) || amount === toPaise(total);

// Marks the order as paid, once. It does not accept the order: that is the
// restaurant's decision, and the state machine allows it only after this.
export async function recordPayment(event) {
  const { order_id: orderId, amount } = event.data;
  try {
    // Saving the event and paying the order happen together. If the order part
    // fails, the event is not remembered, so the provider can safely retry.
    await mongoose.connection.transaction(async (session) => {
      await WebhookEvent.create([{ _id: event.id, type: event.type, orderId }], { session });

      const order = await Order.findById(orderId).session(session);
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'No such order');
      if (!amountMatches(amount, order.total)) {
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Paid amount is different from the order total');
      }
      // paidAt: null in the filter keeps the first payment time if a second event arrives.
      await Order.updateOne({ _id: orderId, paidAt: null }, { paidAt: new Date() }, { session });
    });
    return { duplicate: false };
  } catch (err) {
    if (err.code === DUPLICATE_KEY) return { duplicate: true };
    throw err;
  }
}
