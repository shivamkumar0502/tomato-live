import express from 'express';
import { healthRoutes } from './modules/health/routes.js';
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

  // These two must stay last.
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
