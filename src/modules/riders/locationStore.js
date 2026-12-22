export const OFFLINE_AFTER_MS = 60_000;

// Finding silent riders and removing them must be one step. Otherwise a rider who
// pings in between would be removed too. Redis runs a script without interruption.
const SWEEP = `
local silent = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 500)
if #silent > 0 then
  redis.call('ZREM', KEYS[1], unpack(silent))
  redis.call('ZREM', KEYS[2], unpack(silent))
end
return silent`;

// Two Redis keys hold every rider's latest position:
//   geo  - rider id -> position, answers "who is near this point?"
//   seen - rider id -> last ping time, answers "who has gone silent?"
// A ping overwrites the old values, so this stays small however many pings arrive.
export function createLocationStore(redis, { prefix = 'riders:' } = {}) {
  const geo = `${prefix}geo`;
  const seen = `${prefix}seen`;
  const isOnline = (lastSeen, now) => lastSeen !== null && now - Number(lastSeen) < OFFLINE_AFTER_MS;

  // multi().exec() reports errors inside its result, so they must be looked for.
  async function run(multi) {
    const results = await multi.exec();
    const failed = results.find(([err]) => err);
    if (failed) throw failed[0];
    return results.map(([, value]) => value);
  }

  // riders: [{ id, lat, lng }]. One ping or a hundred, it is one trip to Redis.
  async function save(riders, now = Date.now()) {
    if (riders.length === 0) return;
    // Redis wants longitude first.
    await run(
      redis
        .multi()
        .geoadd(geo, ...riders.flatMap((r) => [r.lng, r.lat, r.id]))
        .zadd(seen, ...riders.flatMap((r) => [now, r.id]))
    );
  }

  async function get(riderId, now = Date.now()) {
    const [[position], lastSeen] = await run(redis.multi().geopos(geo, riderId).zscore(seen, riderId));
    if (!position || lastSeen === null) return { online: false, location: null, last_seen: null };
    return {
      online: isOnline(lastSeen, now),
      location: { lat: Number(position[1]), lng: Number(position[0]) },
      last_seen: new Date(Number(lastSeen)),
    };
  }

  // Online riders around a point, nearest first.
  async function nearby({ lat, lng, radiusKm, limit = 50 }, now = Date.now()) {
    const found = await redis.geosearch(
      geo, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', limit, 'WITHDIST'
    );
    if (found.length === 0) return [];
    // The sweep runs every few seconds, so also check the exact time here.
    const lastSeen = await redis.zmscore(seen, ...found.map(([id]) => id));
    return found
      .filter((_, i) => isOnline(lastSeen[i], now))
      .map(([id, km]) => ({ rider_id: id, distance_km: Number(km) }));
  }

  // Takes riders who were silent for 60 seconds offline. Returns their ids.
  const sweep = (now = Date.now()) => redis.eval(SWEEP, 2, geo, seen, now - OFFLINE_AFTER_MS);

  // Every online rider and where they are, for the ops map.
  async function listOnline(limit = 500, now = Date.now()) {
    const ids = await redis.zrangebyscore(seen, now - OFFLINE_AFTER_MS, '+inf', 'LIMIT', 0, limit);
    if (ids.length === 0) return [];
    const positions = await redis.geopos(geo, ...ids);
    return ids
      .map((id, i) => positions[i] && { id, lat: Number(positions[i][1]), lng: Number(positions[i][0]) })
      .filter(Boolean);
  }

  return { save, get, nearby, sweep, listOnline };
}

export function startSweeper(store, everyMs = 5000) {
  const timer = setInterval(() => {
    store.sweep().catch((err) => console.error('sweep failed:', err.message));
  }, everyMs);
  return () => clearInterval(timer);
}
