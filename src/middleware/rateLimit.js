import { AppError } from './errors.js';
import { readToken } from '../lib/token.js';

// Counts requests per caller per minute in Redis (a "fixed window": the count
// starts again at each new window). Same limit on every server, because the
// count is shared, not kept in one process.
//
// If Redis is unreachable, requests are let through: being slow to block abuse
// is better than turning every customer away.
export function createRateLimiter(redis, { prefix = 'rate:' } = {}) {
  return function limit({ name, max, windowSec = 60, key, skip = () => false }) {
    return async (req, res, next) => {
      if (skip(req)) return next();
      const now = Math.floor(Date.now() / 1000);
      const window = Math.floor(now / windowSec);
      const redisKey = `${prefix}${name}:${key(req)}:${window}`;

      let count;
      try {
        const results = await redis.multi().incr(redisKey).expire(redisKey, windowSec + 5).exec();
        if (results[0][0]) throw results[0][0];
        count = results[0][1];
      } catch (err) {
        console.error('rate limit check failed, letting the request through:', err.message);
        return next();
      }

      const resetIn = (window + 1) * windowSec - now;
      res.set('RateLimit-Limit', String(max));
      res.set('RateLimit-Remaining', String(Math.max(0, max - count)));
      res.set('RateLimit-Reset', String(resetIn));
      if (count > max) {
        res.set('Retry-After', String(resetIn));
        throw new AppError(429, 'RATE_LIMITED', `Too many requests, try again in ${resetIn} s`);
      }
      next();
    };
  };
}

// Who is calling: the user in the token, or else the IP address. By user, so that
// many riders behind one network (or one test machine) each get their own limit.
export function callerKey(secret) {
  return (req) => {
    const [, headerToken] = (req.get('authorization') ?? '').split(' ');
    const token = headerToken ?? (typeof req.query.access_token === 'string' ? req.query.access_token : null);
    if (token) {
      try {
        return `user:${readToken(token, secret).id}`;
      } catch {
        // a bad token is counted by IP, and gets its 401 from the route
      }
    }
    return `ip:${req.ip}`;
  };
}
