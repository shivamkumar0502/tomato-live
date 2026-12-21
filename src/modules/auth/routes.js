import { Router } from 'express';
import { z } from 'zod';
import { User } from '../../models/index.js';
import { AppError } from '../../middleware/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { signToken } from '../../lib/token.js';
import { point } from '../../lib/validation.js';

const registerSchema = z
  .object({
    // No "admin" here: nobody can make themselves an admin. See scripts/seed.js.
    role: z.enum(['customer', 'restaurant', 'rider']),
    name: z.string().trim().min(1).max(100),
    email: z.email().max(200),
    password: z.string().min(8).max(200),
    location: point.optional(),
    capacity: z.number().int().min(1).max(10).optional(),
  })
  .refine((body) => body.role !== 'restaurant' || body.location, {
    path: ['location'],
    message: 'a restaurant needs a location',
  });

const loginSchema = z.object({ email: z.email(), password: z.string().min(1).max(200) });

// Checked when the email is unknown, so a wrong email takes as long as a wrong password.
const dummyHash = await hashPassword('no such user');

export function authRoutes({ config }) {
  const router = Router();
  const reply = (user) => ({
    token: signToken(user, config.JWT_SECRET),
    user: { id: String(user._id), role: user.role, name: user.name },
  });

  router.post('/register', async (req, res) => {
    const { password, ...data } = registerSchema.parse(req.body);
    // Each role keeps only its own fields.
    if (data.role !== 'restaurant') delete data.location;
    if (data.role !== 'rider') delete data.capacity;
    try {
      const user = await User.create({ ...data, passwordHash: await hashPassword(password) });
      res.status(201).json(reply(user));
    } catch (err) {
      if (err.code === 11000) throw new AppError(409, 'EMAIL_TAKEN', 'This email is already registered');
      throw err;
    }
  });

  router.post('/login', async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
    const ok = await verifyPassword(password, user?.passwordHash ?? dummyHash);
    if (!user || !ok) throw new AppError(401, 'BAD_CREDENTIALS', 'Email or password is wrong');
    res.json(reply(user));
  });

  router.get('/me', requireAuth(config.JWT_SECRET), (req, res) => res.json({ user: req.user }));

  return router;
}
