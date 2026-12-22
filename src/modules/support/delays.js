// Says whether an order is late and why, from its data alone. Pure function.
// Used by ops to see what is going wrong, and by the AI to answer "why is it late?".

// Minutes each stage may take before it counts as a delay.
export const LIMITS = {
  payment: 10, // PLACED, not paid yet
  restaurantAccept: 5, // paid, restaurant has not accepted
  kitchen: 20, // ACCEPTED, food not ready
  findRider: 3, // READY, no rider yet
  pickup: 15, // rider assigned, food not picked up
  delivery: 30, // PICKED_UP, not delivered
  promise: 45, // whole order, placed to delivered
};

const minutes = (from, now) => (now - new Date(from).getTime()) / 60_000;
const whenEntered = (order, status) => order.history?.findLast((h) => h.status === status)?.at ?? order.createdAt;

// order:       the order document
// offers:      its offers, [{ status }]
// riderOnline: true, false, or null when there is no rider
export function classifyDelay({ order, offers = [], riderOnline = null, now = Date.now() }) {
  const reasons = [];
  const add = (code, detail) => reasons.push({ code, detail });
  const inStage = minutes(whenEntered(order, order.status), now);
  const total = minutes(order.createdAt, now);

  switch (order.status) {
    case 'PLACED':
      if (!order.paidAt && inStage > LIMITS.payment) {
        add('AWAITING_PAYMENT', `not paid ${Math.round(inStage)} min after ordering`);
      }
      if (order.paidAt && minutes(order.paidAt, now) > LIMITS.restaurantAccept) {
        add('RESTAURANT_NOT_ACCEPTING', `paid ${Math.round(minutes(order.paidAt, now))} min ago, not accepted yet`);
      }
      break;
    case 'ACCEPTED':
      if (inStage > LIMITS.kitchen) add('KITCHEN_SLOW', `cooking for ${Math.round(inStage)} min`);
      break;
    case 'READY': {
      if (!order.riderId && inStage > LIMITS.findRider) {
        const expired = offers.filter((o) => o.status === 'EXPIRED').length;
        if (expired > 0) add('RIDERS_NOT_ACCEPTING', `${expired} offer(s) expired without an answer`);
        else add('NO_RIDER_NEARBY', `no free rider found for ${Math.round(inStage)} min`);
      }
      const waiting = order.assignedAt ? minutes(order.assignedAt, now) : 0;
      if (order.riderId && waiting > LIMITS.pickup) {
        add('RIDER_SLOW_TO_PICKUP', `rider assigned ${Math.round(waiting)} min ago, not picked up`);
      }
      break;
    }
    case 'PICKED_UP':
      if (inStage > LIMITS.delivery) add('DELIVERY_SLOW', `on the way for ${Math.round(inStage)} min`);
      break;
    default:
  }

  const active = !['DELIVERED', 'CANCELLED'].includes(order.status);
  if (active && order.riderId && riderOnline === false) {
    add('RIDER_LOCATION_STALE', 'no location from the rider in the last 60 seconds');
  }

  let late = active && (total > LIMITS.promise || reasons.length > 0);
  if (order.status === 'DELIVERED') {
    late = minutes(order.createdAt, new Date(whenEntered(order, 'DELIVERED')).getTime()) > LIMITS.promise;
  }

  return {
    late,
    minutes_since_placed: Math.round(total),
    promised_minutes: LIMITS.promise,
    reasons,
  };
}
