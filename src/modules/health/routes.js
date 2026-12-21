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
  router.get('/health', async (_req, res) => {
    const [mongo, redis] = await Promise.all([check(pingMongo), check(pingRedis)]);
    const ok = mongo === 'up' && redis === 'up';
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', mongo, redis });
  });
  return router;
}
