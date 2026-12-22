import { EventEmitter } from 'node:events';

// Live updates go through Redis pub/sub, not straight from one function to another.
// Today there is one server, but with two, a rider's ping on server A still reaches
// a customer watching on server B.
//
// Redis gets one subscription per topic, however many browsers watch it. This
// process then hands each message to its local listeners.
export function createEvents({ publisher, subscriber, prefix = 'events:' }) {
  const local = new EventEmitter();
  local.setMaxListeners(0); // one listener per open stream, so no fixed limit
  const watchers = new Map(); // topic -> number of local listeners

  subscriber.on('message', (channel, message) => {
    if (!channel.startsWith(prefix)) return;
    try {
      local.emit(channel.slice(prefix.length), JSON.parse(message));
    } catch (err) {
      console.error('bad event on', channel, err.message);
    }
  });

  return {
    // A lost live update is not worth failing a request over: the database is
    // already correct, and the next update brings the watcher up to date.
    publish: (topic, data) =>
      publisher.publish(prefix + topic, JSON.stringify(data)).catch((err) => console.error('publish failed:', err.message)),

    // Returns a function that stops listening. Safe to call more than once.
    async subscribe(topic, handler) {
      local.on(topic, handler);
      const count = (watchers.get(topic) ?? 0) + 1;
      watchers.set(topic, count);
      if (count === 1) await subscriber.subscribe(prefix + topic);

      let stopped = false;
      return async () => {
        if (stopped) return;
        stopped = true;
        local.off(topic, handler);
        const left = watchers.get(topic) - 1;
        if (left > 0) return watchers.set(topic, left);
        watchers.delete(topic);
        await subscriber.unsubscribe(prefix + topic).catch(() => {});
      };
    },
  };
}

export const orderTopic = (orderId) => `order:${orderId}`;
export const riderTopic = (riderId) => `rider:${riderId}`;

// What a status change looks like on the wire.
export const orderEvent = (order) => ({
  status: order.status,
  rider_id: order.riderId ? String(order.riderId) : null,
  at: new Date(),
});
