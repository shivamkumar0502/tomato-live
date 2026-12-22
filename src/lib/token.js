import { createSecretKey } from 'node:crypto';
import jwt from 'jsonwebtoken';

const ALGORITHM = 'HS256';

// Measured under load: turning the secret string into a key on every request was
// 11% of all CPU, because the library first tries it as a public key and fails.
// So the key is made once per secret.
const keys = new Map();
function keyFor(secret) {
  let key = keys.get(secret);
  if (!key) {
    key = createSecretKey(Buffer.from(secret));
    keys.set(secret, key);
  }
  return key;
}

// Riders send the same token every second. Once a token has been checked, its
// result is kept until the token expires, so checking it again costs almost nothing.
// Only valid tokens are kept. Oldest entries go first once the cache is full.
const MAX_CACHED = 10_000;
const verified = new Map(); // token -> { secret, user, expiresAt }

export function signToken(user, secret) {
  return jwt.sign({ role: user.role }, keyFor(secret), {
    algorithm: ALGORITHM,
    subject: String(user._id),
    expiresIn: '7d',
  });
}

// Naming the algorithm stops a token from choosing a weaker one for itself.
export function readToken(token, secret, now = Date.now()) {
  const hit = verified.get(token);
  if (hit && hit.secret === secret && hit.expiresAt > now) return hit.user;

  const payload = jwt.verify(token, keyFor(secret), {
    algorithms: [ALGORITHM],
    clockTimestamp: Math.floor(now / 1000), // the same clock as the cache check above
  });
  const user = { id: payload.sub, role: payload.role };
  if (verified.size >= MAX_CACHED) verified.delete(verified.keys().next().value);
  verified.set(token, { secret, user, expiresAt: payload.exp * 1000 });
  return user;
}
