import express from 'express';
import { healthRoutes } from './modules/health/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import { trackingRoutes } from './modules/tracking/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';
import { riderRoutes } from './modules/riders/routes.js';
import { supportRoutes } from './modules/support/routes.js';
import { evalRoutes } from './modules/eval/routes.js';
import { errorHandler, notFound } from './middleware/errors.js';

// Builds the app without starting it, so tests can use it without a port.
export function createApp(deps) {
  const app = express();
  app.disable('x-powered-by');

  app.use(
    express.json({
      limit: '100kb',
      // The payment signature covers the exact bytes that were sent,
      // so keep them before they become an object.
      verify: (req, _res, buffer) => {
        req.rawBody = buffer;
      },
    })
  );

  app.use(healthRoutes(deps));
  app.use('/api/auth', authRoutes(deps));
  app.use('/api/orders', trackingRoutes(deps)); // before orderRoutes, which needs a header token
  app.use('/api/orders', orderRoutes(deps));
  app.use('/api/riders', riderRoutes(deps));
  app.use('/api/payments', paymentRoutes(deps));
  app.use('/api/support', supportRoutes(deps));
  if (deps.config.EVAL_ENABLED) app.use('/api/eval', evalRoutes(deps));

  // These two must stay last.
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
