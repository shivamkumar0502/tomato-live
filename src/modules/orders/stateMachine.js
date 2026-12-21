import { AppError } from '../../middleware/errors.js';

// The only place that knows which moves are legal, and who may make them.
// Read it as: from -> to -> roles.
const TRANSITIONS = {
  PLACED: {
    ACCEPTED: ['restaurant', 'admin'],
    CANCELLED: ['customer', 'restaurant', 'admin'],
  },
  ACCEPTED: {
    READY: ['restaurant', 'admin'],
    CANCELLED: ['restaurant', 'admin'], // cooking has started: the customer can no longer cancel
  },
  READY: {
    PICKED_UP: ['rider', 'admin'],
    CANCELLED: ['admin'],
  },
  PICKED_UP: {
    DELIVERED: ['rider', 'admin'],
  },
  DELIVERED: {},
  CANCELLED: {},
};

export const isFinal = (status) => Object.keys(TRANSITIONS[status]).length === 0;

// Throws when the move is not allowed, otherwise does nothing.
export function checkTransition(order, to, role) {
  const roles = TRANSITIONS[order.status][to];
  if (!roles) {
    throw new AppError(409, 'ILLEGAL_TRANSITION', `Order cannot go from ${order.status} to ${to}`);
  }
  if (!roles.includes(role)) {
    throw new AppError(403, 'FORBIDDEN', `A ${role} cannot move an order from ${order.status} to ${to}`);
  }
  if (to === 'ACCEPTED' && !order.paidAt) {
    throw new AppError(409, 'PAYMENT_REQUIRED', 'Order can be accepted only after payment succeeds');
  }
  if (to === 'PICKED_UP' && !order.riderId) {
    throw new AppError(409, 'NO_RIDER', 'Order has no rider yet');
  }
}
