import { Router } from 'express';
import { z } from 'zod';
import { Offer, Order } from '../../models/index.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { objectId, withAliases } from '../../lib/validation.js';
import { getOrderFor } from '../orders/service.js';
import { loadFacts } from './facts.js';
import { answerQuestion } from './assistant.js';
import { classifyDelay } from './delays.js';

const askSchema = withAliases(
  { orderId: 'order_id', message: 'question' },
  z.object({
    order_id: objectId,
    question: z.string().trim().min(1).max(500),
  })
);

export function supportRoutes({ config, locations, llm }) {
  const router = Router();
  router.use(requireAuth(config.JWT_SECRET));

  router.post('/ask', async (req, res) => {
    const { order_id: orderId, question } = askSchema.parse(req.body);
    await getOrderFor(req.user, orderId); // only people on the order may ask about it
    const facts = await loadFacts(orderId, { locations });
    const reply = await answerQuestion({ question, facts, llm });
    res.json({
      order_id: orderId,
      ...reply,
      // Straight from the database, whatever the answer says.
      status: facts.order.status,
      eta: facts.eta,
      delay: facts.delay,
    });
  });

  // For ops: every active order that is late, and a count per reason.
  router.get('/delays', requireRole('admin'), async (_req, res) => {
    const orders = await Order.find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } })
      .sort({ createdAt: 1 })
      .limit(500)
      .lean();
    const offers = await Offer.find({ orderId: { $in: orders.map((o) => o._id) }, status: 'EXPIRED' })
      .select('orderId status')
      .lean();
    const offersByOrder = new Map();
    for (const offer of offers) {
      const key = String(offer.orderId);
      offersByOrder.set(key, [...(offersByOrder.get(key) ?? []), offer]);
    }

    const late = [];
    const counts = {};
    for (const order of orders) {
      const riderOnline = order.riderId ? (await locations.get(String(order.riderId))).online : null;
      const delay = classifyDelay({ order, offers: offersByOrder.get(String(order._id)) ?? [], riderOnline });
      if (!delay.late) continue;
      for (const { code } of delay.reasons) counts[code] = (counts[code] ?? 0) + 1;
      late.push({ order_id: String(order._id), status: order.status, ...delay });
    }
    res.json({ active_orders: orders.length, late_orders: late.length, counts, orders: late });
  });

  return router;
}
