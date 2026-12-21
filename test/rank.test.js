import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRiders } from '../src/modules/dispatch/rank.js';

const nearby = ['a', 'b', 'c']; // a is the nearest
const at = (riderId, createdAt) => ({ riderId, createdAt });

test('nearest free rider first', () => {
  assert.deepEqual(rankRiders({ nearby, free: ['c', 'b'], history: [] }), ['b', 'c']);
});

test('riders who were asked go last, and the one asked longest ago leads them', () => {
  assert.deepEqual(rankRiders({ nearby, free: nearby, history: [at('a', 100)] }), ['b', 'c', 'a']);
  const all = [at('a', 100), at('b', 200), at('c', 300), at('a', 400)];
  assert.deepEqual(rankRiders({ nearby, free: nearby, history: all }), ['b', 'c', 'a']);
});
