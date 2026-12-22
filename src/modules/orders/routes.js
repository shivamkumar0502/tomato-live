import { Router } from 'express';
import { z } from 'zod';
import { ORDER_STATUSES, orderView } from '../../models/index.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { objectId, point, withAliases } from '../../lib/validation.js';
import { changeStatus, createOrder, getOrderFor } from './service.js';

const itemSchema = withAliases(
  { quantity: 'qty' },
  z.object({
    name: z.string().trim().min(1).max(200),
    qty: z.number().int().min(1).max(100).default(1),
    price: z.number().positive().max(100_000),
  })
);

const createSchema = withAliases(
  { restaurantId: 'restaurant_id', drop_location: 'drop', dropLocation: 'drop' },
  z.object({
    restaurant_id: objectId,
    items: z.array(itemSchema).min(1).max(50),
    drop: point.optional(),
  })
);

const idempotencyKey = z.object({
  'Idempotency-Key': z.string({ error: 'header is required' }).trim().min(1).max(200),
});
const statusSchema = z.object({ status: z.enum(ORDER_STATUSES) });
const params = z.object({ id: objectId });

export function orderRoutes({ config, dispatch, events }) {
  const router = Router();
  router.use(requireAuth(config.JWT_SECRET));

  router.post('/', requireRole('customer'), async (req, res) => {
    const header = idempotencyKey.parse({ 'Idempotency-Key': req.get('Idempotency-Key') });
    const { order, created } = await createOrder({
      customerId: req.user.id,
      idempotencyKey: header['Idempotency-Key'],
      input: createSchema.parse(req.body),
    });
    // 201 the first time, 200 when a retry gets the same order back.
    res.status(created ? 201 : 200).json(order);
  });

  router.get('/:id', async (req, res) => {
    const { id } = params.parse(req.params);
    res.json(orderView(await getOrderFor(req.user, id)));
  });

  router.post('/:id/status', async (req, res) => {
    const { id } = params.parse(req.params);
    const { status } = statusSchema.parse(req.body);
    res.json(orderView(await changeStatus({ user: req.user, orderId: id, to: status, dispatch, events })));
  });

  return router;
}
