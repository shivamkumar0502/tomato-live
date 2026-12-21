import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startLocations } from './helpers.js';

const { locations, stop } = startLocations();
after(stop);

const start = 1_800_000_000_000; // a fixed clock, so no test has to wait 60 seconds
const centre = { lat: 12.97, lng: 77.59, radiusKm: 5 };
const ids = (riders) => riders.map((r) => r.rider_id);

test('nearest first, outside the radius ignored, silent for 60 seconds means offline', async () => {
  await locations.save(
    [
      { id: 'far', lat: 12.99, lng: 77.59 },
      { id: 'near', lat: 12.971, lng: 77.59 },
      { id: 'other-city', lat: 25.6, lng: 85.1 },
    ],
    start
  );
  assert.deepEqual(ids(await locations.nearby(centre, start)), ['near', 'far']);

  await locations.save([{ id: 'far', lat: 12.99, lng: 77.59 }], start + 30_000);
  assert.equal((await locations.get('near', start + 59_999)).online, true);
  // Even before the sweep runs, a silent rider is not offered to anyone.
  assert.deepEqual(ids(await locations.nearby(centre, start + 60_000)), ['far']);

  assert.deepEqual((await locations.sweep(start + 60_000)).sort(), ['near', 'other-city']);
  assert.deepEqual(await locations.sweep(start + 60_000), []);
  assert.equal((await locations.get('near', start + 60_000)).location, null);

  // One new ping and the rider is back.
  await locations.save([{ id: 'near', lat: 12.971, lng: 77.59 }], start + 61_000);
  assert.deepEqual(ids(await locations.nearby(centre, start + 61_000)), ['near', 'far']);
});
