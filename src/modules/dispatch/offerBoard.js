// The open offers of each rider, kept in Redis because riders ask for them all the
// time. 100 riders asking every second would use up the free MongoDB limit alone.
//
// This is only a noticeboard. Accepting is always decided in MongoDB, so an old entry
// can do no harm. If a write here fails, the offer expires and the next rider gets it.
export function createOfferBoard(redis, { prefix = 'offers:' } = {}) {
  const key = (riderId) => `${prefix}${riderId}`;

  return {
    async add({ riderId, offerId, orderId, expiresAt }) {
      const ttl = expiresAt.getTime() - Date.now() + 5000;
      await redis
        .multi()
        .hset(key(riderId), String(offerId), JSON.stringify([String(orderId), expiresAt.getTime()]))
        .pexpire(key(riderId), Math.max(ttl, 1)) // cleans itself up
        .exec();
    },

    remove: (riderId, offerId) => redis.hdel(key(riderId), String(offerId)),

    async list(riderId, now = Date.now()) {
      const entries = Object.entries(await redis.hgetall(key(riderId)));
      return entries
        .map(([offerId, value]) => [offerId, ...JSON.parse(value)])
        .filter(([, , expiresAt]) => expiresAt > now)
        .map(([offerId, orderId]) => ({ offer_id: offerId, order_id: orderId }));
    },
  };
}
