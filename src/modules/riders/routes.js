import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../middleware/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { riderTopic } from '../../lib/events.js';
import { objectId, riderPoint } from '../../lib/validation.js';

const params = z.object({ id: objectId });
const offerParams = z.object({ id: objectId, offerId: objectId });
// A rider may only act as themselves. An admin may look, where the route allows admins.
function checkSelf(req, id) {
  if (req.user.role === 'rider' && id !== req.user.id) {
    throw new AppError(403, 'FORBIDDEN', 'This belongs to another rider');
  }
}

const nearbySchema = z.object({
  lat: z.coerce.number().min(-85).max(85),
  lng: z.coerce.number().min(-180).max(180),
  radius_km: z.coerce.number().positive().max(50).default(5),
});

export function riderRoutes({ config, locations, dispatch, events }) {
  const router = Router();
  router.use(requireAuth(config.JWT_SECRET));

  // For ops: who would dispatch see around this point?
  router.get('/nearby', requireRole('admin'), async (req, res) => {
    const { lat, lng, radius_km: radiusKm } = nearbySchema.parse(req.query);
    res.json({ riders: await locations.nearby({ lat, lng, radiusKm }) });
  });

  // Called every 5 seconds by every rider, so it writes to Redis only, never MongoDB.
  router.post('/:id/location', requireRole('rider'), async (req, res) => {
    const { id } = params.parse(req.params);
    checkSelf(req, id);
    const position = riderPoint.parse(req.body);
    await locations.save([{ id, ...position }]);
    // Anyone tracking an order this rider carries sees the move straight away.
    await events.publish(riderTopic(id), { ...position, at: new Date() });
    res.json({ rider_id: id, online: true, location: position });
  });

  router.get('/:id/offers', requireRole('rider', 'admin'), async (req, res) => {
    const { id } = params.parse(req.params);
    checkSelf(req, id);
    res.json({ offers: await dispatch.offersFor(id) });
  });

  router.post('/:id/offers/:offerId/accept', requireRole('rider'), async (req, res) => {
    const { id, offerId } = offerParams.parse(req.params);
    checkSelf(req, id);
    const order = await dispatch.accept({ riderId: id, offerId });
    res.json({ accepted: true, offer_id: offerId, order_id: String(order._id), order });
  });

  router.get('/:id', requireRole('rider', 'admin'), async (req, res) => {
    const { id } = params.parse(req.params);
    checkSelf(req, id);
    res.json({ rider_id: id, ...(await locations.get(id)) });
  });

  return router;
}
