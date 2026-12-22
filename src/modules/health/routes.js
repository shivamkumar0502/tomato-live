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
    // version: the deployed commit (Render sets RENDER_GIT_COMMIT), to see which code is live.
    const version = process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? 'local';
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', mongo, redis, version });
  });
  return router;
}
