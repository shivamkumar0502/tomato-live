import { Router } from 'express';

async function check(ping) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), 2000);
  });
  try {
    await Promise.race([ping(), timeout]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

export function healthRoutes({ pingMongo, pingRedis }) {
  const router = Router();

  // For the host's health check. Answers at once, without touching MongoDB or Redis.
  // Under heavy load /health below could take over 2 s, and the host would restart
  // a server that was only busy, turning slow answers into errors.
  router.get('/health/live', (_req, res) => res.json({ status: 'ok' }));

  router.get('/health', async (_req, res) => {
    const [mongo, redis] = await Promise.all([check(pingMongo), check(pingRedis)]);
    const ok = mongo === 'up' && redis === 'up';
    // version: the deployed commit (Render sets RENDER_GIT_COMMIT), to see which code is live.
    const version = process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? 'local';
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', mongo, redis, version });
  });
  return router;
}
