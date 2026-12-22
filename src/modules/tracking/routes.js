import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { objectId } from '../../lib/validation.js';
import { getOrderFor } from '../orders/service.js';

const params = z.object({ id: objectId });

export function trackingRoutes({ config, tracker }) {
  const router = Router();

  // The browser's EventSource cannot send headers, so the token may also come as
  // ?access_token=. Only this route allows it, because URLs end up in logs.
  router.get('/:id/track', requireAuth(config.JWT_SECRET, { allowQueryToken: true }), async (req, res) => {
    const { id } = params.parse(req.params);
    await getOrderFor(req.user, id); // 403 or 404 as plain JSON, before the stream starts
    await tracker.stream({ orderId: id, req, res });
  });

  return router;
}
