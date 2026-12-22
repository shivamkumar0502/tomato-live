import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { readToken, signToken } from '../src/lib/token.js';

const secret = 'a-secret-that-is-at-least-32-characters';

test('a token reads the same the second time, from the cache', () => {
  const token = signToken({ _id: 'u1', role: 'rider' }, secret);
  assert.deepEqual(readToken(token, secret), { id: 'u1', role: 'rider' });
  assert.deepEqual(readToken(token, secret), { id: 'u1', role: 'rider' });
});

test('a cached token is still refused under another secret, and after it expires', () => {
  const token = signToken({ _id: 'u2', role: 'customer' }, secret);
  readToken(token, secret);
  assert.throws(() => readToken(token, 'another-secret-that-is-32-characters-long'));
  const eightDays = Date.now() + 8 * 24 * 3600 * 1000;
  assert.throws(() => readToken(token, secret, eightDays));
});

test('forged and expired tokens are refused', () => {
  assert.throws(() => readToken(jwt.sign({ sub: 'x', role: 'admin' }, 'wrong-secret'), secret));
  assert.throws(() => readToken(jwt.sign({ sub: 'x', role: 'admin' }, null, { algorithm: 'none' }), secret));
  const old = jwt.sign({ sub: 'x', role: 'admin', exp: Math.floor(Date.now() / 1000) - 10 }, secret);
  assert.throws(() => readToken(old, secret));
});
