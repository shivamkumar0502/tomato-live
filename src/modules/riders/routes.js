import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../middleware/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { objectId, riderPoint } from '../../lib/validation.js';

const params = z.object({ id: objectId });
const nearbySchema = z.object({
  lat: z.coerce.number().min(-85).max(85),
  lng: z.coerce.number().min(-180).max(180),
  radius_km: z.coerce.number().positive().max(50).default(5),
});

export function riderRoutes({ config, locations }) {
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
    if (id !== req.user.id) throw new AppError(403, 'FORBIDDEN', 'You can send only your own location');
    const position = riderPoint.parse(req.body);
    await locations.save([{ id, ...position }]);
    res.json({ rider_id: id, online: true, location: position });
  });

  router.get('/:id', requireRole('rider', 'admin'), async (req, res) => {
    const { id } = params.parse(req.params);
    if (req.user.role === 'rider' && id !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'You can see only your own status');
    }
    res.json({ rider_id: id, ...(await locations.get(id)) });
  });

  return router;
}
