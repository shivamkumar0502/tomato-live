import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { User } from '../../models/index.js';
import { signToken } from '../../lib/token.js';

const count = z.number().int().min(0).max(500).default(0);
// A little inside the map's edge, so a scattered rider still has a valid position.
const evalPoint = z.object({ lat: z.number().min(-84).max(84), lng: z.number().min(-179).max(179) });

// Up to about 1 km away in each direction, so the riders are not all on one spot.
const scatter = (value) => value + (Math.random() - 0.5) * 0.018;

const actorsSchema = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: evalPoint.default({ lat: 12.9716, lng: 77.5946 }), // Bengaluru
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

// Mounted only when EVAL_ENABLED=true. It hands out tokens without a password,
// so it must stay off anywhere real users exist.
export function evalRoutes({ config, locations }) {
  const router = Router();

  router.post('/actors', async (req, res) => {
    const body = actorsSchema.parse(req.body);

    const build = (role, n, extra = {}) =>
      Array.from({ length: n }, (_, i) => ({
        role,
        name: `Test ${role} ${i + 1}`,
        email: `${randomUUID()}@eval.test`,
        passwordHash: 'none', // cannot log in, only the token works
        ...extra,
      }));

    // One insert for everyone instead of hundreds, to stay under the free database's limit.
    const users = await User.insertMany([
      ...build('rider', body.riders, { capacity: body.rider_capacity }),
      ...build('restaurant', body.restaurants, { location: body.near }),
      ...build('customer', body.customers),
    ]);

    // Riders start online near the given point. Like anyone else, they go offline
    // after 60 seconds unless they send pings.
    await locations.save(
      users
        .filter((u) => u.role === 'rider')
        .map((u) => ({ id: String(u._id), lat: scatter(body.near.lat), lng: scatter(body.near.lng) }))
    );

    const pick = (role, view = () => ({})) =>
      users
        .filter((u) => u.role === role)
        .map((u) => ({ id: String(u._id), token: signToken(u, config.JWT_SECRET), ...view(u) }));

    res.status(201).json({
      riders: pick('rider', (u) => ({ capacity: u.capacity })),
      restaurants: pick('restaurant'),
      customers: pick('customer'),
    });
  });

  return router;
}
