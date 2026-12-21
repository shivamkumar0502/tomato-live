// Decides who is asked next. Pure function: no database, easy to test.
//
// nearby:  rider ids, nearest first
// free:    ids of riders with an empty slot
// history: earlier offers of this order, [{ riderId, createdAt }]
//
// Riders who were not asked yet come first, nearest first. If everyone was asked,
// start again with whoever was asked the longest ago.
export function rankRiders({ nearby, free, history }) {
  const freeIds = new Set(free);
  const lastAsked = new Map();
  for (const { riderId, createdAt } of history) {
    const time = new Date(createdAt).getTime();
    lastAsked.set(riderId, Math.max(time, lastAsked.get(riderId) ?? 0));
  }
  return nearby
    .filter((id) => freeIds.has(id))
    .sort((a, b) => (lastAsked.get(a) ?? 0) - (lastAsked.get(b) ?? 0)); // sort keeps ties in distance order
}
