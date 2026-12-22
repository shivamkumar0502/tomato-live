import { Queue, Worker } from 'bullmq';
import { Offer, Order, User } from '../../models/index.js';
import { acceptOffer, createOffer, expireOffer, hasFreeSlot } from './offers.js';
import { rankRiders } from './rank.js';
import { orderEvent, orderTopic } from '../../lib/events.js';

export const OFFER_TTL_MS = 30_000;

// Requests only put jobs on the queue. The worker below does the work, in three kinds:
//   offer  - an order is READY, find it a rider
//   expire - 30 seconds are over, take the offer back and try the next rider
//   sweep  - look for anything left behind (no rider was free, or Redis lost the queue)
export function createDispatch({
  redisUrl,
  locations,
  board,
  events,
  radiusKm = 5,
  ttlMs = OFFER_TTL_MS,
  sweepEveryMs = 5000,
  prefix = 'bull',
}) {
  const queue = new Queue('dispatch', {
    prefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 2 },
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 200 },
      removeOnComplete: true,
      removeOnFail: 500,
    },
  });
  queue.on('error', (err) => console.error('dispatch queue:', err.message));

  // MongoDB already has the truth. If adding a job fails, the next sweep finds the order.
  const add = (name, data, options) =>
    queue.add(name, data, options).catch((err) => console.error(`could not queue ${name}:`, err.message));
  // Many slots can free up together, but one sweep per second is enough for all of them.
  const requestSweep = () => add('sweep', {}, { deduplication: { id: 'sweep', ttl: 1000 } });

  async function offerToNextRider(orderId) {
    const order = await Order.findById(orderId).lean();
    if (!order || order.status !== 'READY' || order.riderId || order.offerId) return null;

    const { lat, lng } = order.pickupLocation ?? {};
    // Without a pickup point nobody can be near it. Treat it like "no rider found".
    const nearby =
      lat == null ? [] : (await locations.nearby({ lat, lng, radiusKm, limit: 200 })).map((r) => r.rider_id);
    if (nearby.length > 0) {
      const [free, history] = await Promise.all([
        User.find({ _id: { $in: nearby }, ...hasFreeSlot }).select('_id').lean(),
        Offer.find({ orderId }).select('riderId createdAt').lean(),
      ]);
      const ranked = rankRiders({
        nearby,
        free: free.map((u) => String(u._id)),
        history: history.map((o) => ({ riderId: String(o.riderId), createdAt: o.createdAt })),
      });

      for (const riderId of ranked.slice(0, 10)) {
        const { result: offer, reason } = await createOffer({ orderId, riderId, ttlMs });
        if (offer) {
          await add('expire', { offerId: String(offer._id) }, { delay: ttlMs + 50 });
          await board.add({ riderId, offerId: offer._id, orderId, expiresAt: offer.expiresAt });
          return offer;
        }
        if (reason === 'ORDER_NOT_WAITING') return null; // someone else is handling it
        // RIDER_FULL: another order took the last slot a moment ago, try the next rider
      }
    }

    // Nobody is free. The order goes to the back of the line for the next sweep.
    await Order.updateOne({ _id: orderId }, { lastTriedAt: new Date() });
    return null;
  }

  async function expire(offerId) {
    const { result: offer } = await expireOffer(offerId);
    if (!offer) return;
    await board.remove(offer.riderId, offer._id);
    await offerToNextRider(String(offer.orderId));
  }

  // One broken order must not stop the sweep for all the others.
  async function each(docs, work) {
    for (const { _id } of docs) {
      try {
        await work(String(_id));
      } catch (err) {
        console.error(`sweep skipped ${_id}:`, err.message);
      }
    }
  }

  async function sweep() {
    const late = await Offer.find({ status: 'PENDING', expiresAt: { $lt: new Date(Date.now() - 1000) } })
      .limit(50)
      .select('_id')
      .lean();
    await each(late, expire);

    const waiting = await Order.find({ status: 'READY', riderId: null, offerId: null })
      .sort({ lastTriedAt: 1, _id: 1 })
      .limit(10)
      .select('_id')
      .lean();
    await each(waiting, offerToNextRider);
  }

  let worker;
  let timer;

  return {
    offerToNextRider,
    expire,
    sweep,

    // After an order becomes READY.
    orderReady: (orderId) => add('offer', { orderId: String(orderId) }),

    // After an order is delivered or cancelled: a slot is free for someone who waits.
    async orderEnded(cancelledOffer) {
      if (cancelledOffer) await board.remove(cancelledOffer.riderId, cancelledOffer._id).catch(() => {});
      return requestSweep();
    },

    offersFor: (riderId) => board.list(riderId),

    async accept({ riderId, offerId }) {
      const order = await acceptOffer({ riderId, offerId });
      await board.remove(riderId, offerId).catch(() => {}); // already accepted, this is only tidying
      await events.publish(orderTopic(order._id), orderEvent(order));
      return order;
    },

    start() {
      const handlers = {
        offer: ({ orderId }) => offerToNextRider(orderId),
        expire: ({ offerId }) => expire(offerId),
        sweep,
      };
      worker = new Worker('dispatch', async (job) => void (await handlers[job.name](job.data)), {
        prefix,
        concurrency: 5,
        connection: { url: redisUrl, maxRetriesPerRequest: null }, // BullMQ needs null for workers
      });
      worker.on('error', (err) => console.error('dispatch worker:', err.message));
      worker.on('failed', (job, err) => console.error(`job ${job?.name} failed:`, err.message));
      timer = setInterval(requestSweep, sweepEveryMs);
      requestSweep(); // pick up what was waiting before a restart
    },

    async stop() {
      clearInterval(timer);
      await worker?.close(); // waits for running jobs
      await queue.close();
    },

    clear: () => queue.obliterate({ force: true }), // tests only
  };
}
