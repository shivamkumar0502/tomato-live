import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_AGE_SECONDS = 5 * 60;

// Header looks like: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
// Returns null when the signature is good, otherwise the reason it is not.
export function signatureProblem({ header, rawBody, secret, now = Date.now() }) {
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match || !rawBody) return 'signature is missing or malformed';
  const [, timestamp, received] = match;

  // The raw bytes, never re-made JSON: one extra space would change the hash.
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
  // === stops at the first wrong character, and that timing gives hints to an
  // attacker. This comparison always takes the same time.
  if (!timingSafeEqual(expected, Buffer.from(received, 'hex'))) return 'signature does not match';

  // The time is part of what was signed, so an attacker cannot refresh it.
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return 'signature is too old';
  return null;
}
