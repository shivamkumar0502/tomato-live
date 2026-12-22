import { Offer, Order } from '../../models/index.js';
import { estimateEta } from '../tracking/eta.js';
import { classifyDelay } from './delays.js';

// Everything the assistant may say about one order, read from the database and
// Redis. The AI never sees anything else, so it cannot answer from guesses.
export async function loadFacts(orderId, { locations }) {
  const order = await Order.findById(orderId).lean();
  const riderId = order.riderId ? String(order.riderId) : null;
  const [offers, rider] = await Promise.all([
    Offer.find({ orderId }).select('status').lean(),
    riderId ? locations.get(riderId) : null,
  ]);

  const eta = estimateEta({
    status: order.status,
    riderId,
    rider: rider?.online ? rider.location : null,
    pickup: order.pickupLocation,
    drop: order.dropLocation,
  });

  return {
    order: {
      order_id: String(order._id),
      status: order.status,
      paid: Boolean(order.paidAt),
      rider_assigned: Boolean(riderId),
      placed_at: order.createdAt,
      history: order.history.map(({ status, at }) => ({ status, at })),
      items: order.items.map(({ name, qty }) => ({ name, qty })),
    },
    rider: riderId
      ? { online: rider.online, location: rider.location, last_seen: rider.last_seen }
      : { assigned: false },
    eta,
    delay: classifyDelay({ order, offers, riderOnline: riderId ? rider.online : null }),
  };
}

// The tools the AI may call. Each returns one slice of the facts above, for the
// order the user is allowed to ask about. The AI cannot pick another order.
export const TOOLS = {
  get_order_status: {
    description: 'Current status of the order, whether it is paid, and when each status happened.',
    pick: (facts) => facts.order,
  },
  get_rider_location: {
    description: 'Whether a rider is assigned, and where they are now.',
    pick: (facts) => facts.rider,
  },
  get_eta: {
    description: 'Estimated time until delivery. eta_seconds is null when there is no honest estimate, with a reason.',
    pick: (facts) => facts.eta,
  },
  get_delay_reasons: {
    description: 'Whether the order is late, and the reasons, each with a code and a detail.',
    pick: (facts) => facts.delay,
  },
};
