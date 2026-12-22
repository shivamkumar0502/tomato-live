import { AppError } from './errors.js';
import { readToken } from '../lib/token.js';

// Where request counts are kept. Both count per key per window ("fixed window":
// the count starts again at each new window).
//
// memoryCounter: in this process. No network call, so the cheapest. Right while one
//   server runs; with several, each would allow the full limit.
// redisCounter: shared by every server, one Redis round trip per request.
// Measured under load, the Redis call was a visible part of CPU, so memory is the default.
export function memoryCounter() {
  const counts = new Map();
  let lastSweep = 0;
  return (key, windowSec, now) => {
    if (now - lastSweep > windowSec) {
      // Forget past windows, so the map does not grow forever.
      lastSweep = now;
      const current = Math.floor(now / windowSec);
      for (const k of counts.keys()) if (!k.endsWith(`:${current}`)) counts.delete(k);
    }
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count;
  };
}

export function redisCounter(redis) {
  return async (key, windowSec) => {
    const results = await redis.multi().incr(key).expire(key, windowSec + 5).exec();
    if (results[0][0]) throw results[0][0];
    return results[0][1];
  };
}

// If counting fails, requests are let through: being slow to block abuse is
// better than turning every customer away.
export function createRateLimiter(counter, { prefix = 'rate:' } = {}) {
  return function limit({ name, max, windowSec = 60, key, skip = () => false }) {
    return async (req, res, next) => {
      if (skip(req)) return next();
      const now = Math.floor(Date.now() / 1000);
      const window = Math.floor(now / windowSec);

      let count;
      try {
        count = await counter(`${prefix}${name}:${key(req)}:${window}`, windowSec, now);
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
