import { Router } from 'express';
import { Offer, Order, User } from '../../models/index.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { estimateEta } from '../tracking/eta.js';
import { classifyDelay } from '../support/delays.js';

// One call with everything the ops page draws: online riders, active orders with
// their ETA and delay, and counts. Admin only. The page asks every few seconds.
export function opsRoutes({ config, locations }) {
  const router = Router();
  router.use(requireAuth(config.JWT_SECRET), requireRole('admin'));

  router.get('/snapshot', async (_req, res) => {
    const [online, orders, byStatus, doubles] = await Promise.all([
      locations.listOnline(500),
      Order.find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } }).sort({ createdAt: -1 }).limit(200).lean(),
      Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      // Checked from the data, not assumed: orders with more than one accepted offer.
      Offer.aggregate([
        { $match: { status: 'ACCEPTED' } },
        { $group: { _id: '$orderId', riders: { $sum: 1 } } },
        { $match: { riders: { $gt: 1 } } },
        { $count: 'orders' },
      ]),
    ]);

    const slots = await User.find({ _id: { $in: online.map((r) => r.id) } }).select('usedSlots capacity').lean();
    const slotsById = new Map(slots.map((u) => [String(u._id), u]));
    const where = new Map(online.map((r) => [r.id, r]));

    res.json({
      at: new Date(),
      riders: online.map((r) => ({
        id: r.id,
        lat: r.lat,
        lng: r.lng,
        used_slots: slotsById.get(r.id)?.usedSlots ?? 0,
        capacity: slotsById.get(r.id)?.capacity ?? 0,
      })),
      orders: orders.map((order) => {
        const riderId = order.riderId ? String(order.riderId) : null;
        const rider = riderId ? where.get(riderId) : null;
        return {
          id: String(order._id),
          status: order.status,
          rider_id: riderId,
          pickup: order.pickupLocation ?? null,
          drop: order.dropLocation?.lat == null ? null : order.dropLocation,
          created_at: order.createdAt,
          eta: estimateEta({ status: order.status, riderId, rider, pickup: order.pickupLocation, drop: order.dropLocation }),
          delay: classifyDelay({ order, riderOnline: riderId ? Boolean(rider) : null }),
        };
      }),
      counts: Object.fromEntries(byStatus.map((s) => [s._id, s.count])),
      double_assignments: doubles[0]?.orders ?? 0,
    });
  });

  return router;
}
