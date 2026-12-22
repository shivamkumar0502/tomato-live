import { AppError } from './errors.js';
import { readToken } from '../lib/token.js';

// 401 = we don't know who you are. 403 = we know, but you may not do this.
export function requireAuth(secret, { allowQueryToken = false } = {}) {
  return (req, _res, next) => {
    let [scheme, token] = (req.get('authorization') ?? '').split(' ');
    if (!token && allowQueryToken && typeof req.query.access_token === 'string') {
      [scheme, token] = ['bearer', req.query.access_token];
    }
    if (scheme.toLowerCase() !== 'bearer' || !token) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Send a token as "Authorization: Bearer <token>"');
    }
    try {
      req.user = readToken(token, secret);
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Token is invalid or has expired');
    }
    next();
  };
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!roles.includes(req.user.role)) {
      throw new AppError(403, 'FORBIDDEN', `Only ${roles.join(' or ')} can do this`);
    }
    next();
  };
}
