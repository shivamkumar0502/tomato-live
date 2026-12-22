import { fileURLToPath } from 'node:url';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { openapi } from './docs/openapi.js';
import { callerKey } from './middleware/rateLimit.js';
import { healthRoutes } from './modules/health/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import { trackingRoutes } from './modules/tracking/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';
import { riderRoutes } from './modules/riders/routes.js';
import { supportRoutes } from './modules/support/routes.js';
import { opsRoutes } from './modules/ops/routes.js';
import { evalRoutes } from './modules/eval/routes.js';
import { errorHandler, notFound } from './middleware/errors.js';

// Builds the app without starting it, so tests can use it without a port.
export function createApp(deps) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind Render's proxy: req.ip is the real client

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
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  // The ops page: a map of riders and orders, and a demo that drives them.
  const opsPage = fileURLToPath(new URL('./public/ops.html', import.meta.url));
  app.get('/ops', (_req, res) => res.sendFile(opsPage));
  app.get('/', (_req, res) => res.redirect('/ops'));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'Tomato Live API' }));

  // Rate limits, when a limiter is given (tests leave it out). The payment webhook
  // and the eval hook are not limited: one is signed, the other is for the judges.
  if (deps.limiter) {
    const { limiter, config } = deps;
    app.use(
      ['/api/auth/login', '/api/auth/register'],
      limiter({ name: 'auth', max: config.AUTH_RATE_LIMIT_PER_MINUTE, key: (req) => `ip:${req.ip}` })
    );
    app.use(
      '/api',
      limiter({
        name: 'api',
        max: config.RATE_LIMIT_PER_MINUTE,
        key: callerKey(config.JWT_SECRET),
        skip: (req) => req.path.startsWith('/eval/') || req.path === '/payments/webhook',
      })
    );
  }

  app.use('/api/auth', authRoutes(deps));
  app.use('/api/orders', trackingRoutes(deps)); // before orderRoutes, which needs a header token
  app.use('/api/orders', orderRoutes(deps));
  app.use('/api/riders', riderRoutes(deps));
  app.use('/api/payments', paymentRoutes(deps));
  app.use('/api/support', supportRoutes(deps));
  app.use('/api/ops', opsRoutes(deps));
  if (deps.config.EVAL_ENABLED) app.use('/api/eval', evalRoutes(deps));

  // These two must stay last.
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
