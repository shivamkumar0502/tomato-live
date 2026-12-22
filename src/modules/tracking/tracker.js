import { Order } from '../../models/index.js';
import { orderTopic, riderTopic } from '../../lib/events.js';
import { estimateEta } from './eta.js';

const HEARTBEAT_MS = 15_000;
const FINAL = new Set(['DELIVERED', 'CANCELLED']);

// Server-Sent Events: one long HTTP response the server keeps writing to.
// Each message is "event: <name>\ndata: <json>\n\n". The browser's EventSource
// reads them and reconnects by itself if the connection drops.
//
// Events sent to the client:
//   status   - { status, rider_id, at }
//   location - { lat, lng, at }       the assigned rider moved
//   eta      - see eta.js
//   end      - the order is delivered or cancelled; the stream then closes
export function createTracker({ events, locations }) {
  const open = new Set(); // close functions of every open stream, for shutdown

  async function stream({ orderId, req, res }) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // stops proxies from holding messages back
    });
    res.flushHeaders();

    const send = (event, data) => !res.writableEnded && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    let state = null; // { status, riderId, pickup, drop, rider }
    let stopOrder = null;
    let stopRider = null;
    let closed = false;
    const early = []; // events that arrive before the first snapshot is sent

    const sendEta = () => send('eta', estimateEta({ ...state }));

    async function close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      open.delete(close);
      await Promise.all([stopOrder?.(), stopRider?.()]);
      if (!res.writableEnded) res.end();
    }

    async function followRider(riderId, { readNow = false } = {}) {
      if (stopRider || closed) return;
      if (readNow) {
        // Just assigned: show where the rider is now instead of waiting for the next ping.
        const found = await locations.get(riderId);
        if (found.location) {
          state.rider = found.location;
          send('location', { ...found.location, at: found.last_seen });
        }
      }
      stopRider = await events.subscribe(riderTopic(riderId), ({ lat, lng, at }) => {
        state.rider = { lat, lng };
        send('location', { lat, lng, at });
        sendEta();
      });
    }

    async function onOrderEvent(event) {
      if (!state) return early.push(event);
      state.status = event.status;
      state.riderId = event.rider_id;
      send('status', event);
      if (state.riderId) await followRider(state.riderId, { readNow: true });
      sendEta();
      if (FINAL.has(state.status)) {
        send('end', { status: state.status });
        await close();
      }
    }

    const heartbeat = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), HEARTBEAT_MS);
    open.add(close);
    req.on('close', close);

    // Listen first, then read. Anything that changes after the read arrives as an
    // event, so nothing can be missed in between.
    stopOrder = await events.subscribe(orderTopic(orderId), onOrderEvent);
    const order = await Order.findById(orderId).lean();
    const riderId = order.riderId ? String(order.riderId) : null;
    const found = riderId ? await locations.get(riderId) : null;
    state = {
      status: order.status,
      riderId,
      pickup: order.pickupLocation,
      drop: order.dropLocation,
      rider: found?.location ?? null,
    };

    send('status', { status: state.status, rider_id: riderId, at: order.updatedAt });
    if (state.rider) send('location', { ...state.rider, at: found.last_seen });
    if (riderId) await followRider(riderId);
    sendEta();

    if (FINAL.has(state.status)) {
      send('end', { status: state.status });
      return close();
    }
    for (const event of early.splice(0)) await onOrderEvent(event);
  }

  return {
    stream,
    openStreams: () => open.size,
    closeAll: () => Promise.all([...open].map((close) => close())),
  };
}
