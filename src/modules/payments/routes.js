import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../middleware/errors.js';
import { objectId } from '../../lib/validation.js';
import { signatureProblem } from './signature.js';
import { recordPayment } from './service.js';

const eventSchema = z.object({ id: z.string().min(1).max(200), type: z.string().min(1).max(100) });
const paymentSchema = eventSchema.extend({
  data: z.object({ order_id: objectId, amount: z.number().positive() }),
});

export function paymentRoutes({ config }) {
  const router = Router();

  // No JWT here: the signature is what proves who is calling.
  router.post('/webhook', async (req, res) => {
    const problem = signatureProblem({
      header: req.get('X-Signature'),
      rawBody: req.rawBody,
      secret: config.WEBHOOK_SECRET,
    });
    if (problem) throw new AppError(401, 'INVALID_SIGNATURE', `Webhook ${problem}`);

    const { type } = eventSchema.parse(req.body);
    if (type !== 'payment.succeeded') return res.json({ received: true, ignored: true });

    // The brief asks for replayed webhooks to be rejected. A repeat changes nothing
    // and gets 409, so the caller can see it was not processed again.
    const { duplicate } = await recordPayment(paymentSchema.parse(req.body));
    if (duplicate) throw new AppError(409, 'WEBHOOK_REPLAYED', 'This event was already processed');
    res.json({ received: true });
  });

  return router;
}
