// The judges' test, run by you: 100 riders, 300 orders in 2 minutes, then checks
// that no order got two riders and no rider carried more than their capacity.
//
//   npm run load -- https://tomato-live-itbh.onrender.com
//
// Options (env): RIDERS=100 ORDERS=300 MINUTES=2 POLL_MS=1000
// Creates about 140 users and 300 orders in your database each run. Run it rarely.
import { createHmac, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// HTTP/1.1, as in smoke.js: see README, Known issues.
if (!process.env.SMOKE_HTTP2) {
  const { Agent, setGlobalDispatcher } = await import('undici');
  setGlobalDispatcher(new Agent({ allowH2: false, connections: 200 }));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runLoad(base, {
  riders: riderCount = 100,
  orders: orderCount = 300,
  minutes = 2,
  pollMs = 1000,
  webhookSecret = 'whsec_aiopen_r2_test',
  log = console.log,
  finishWithinMs = 180_000,
} = {}) {
  base = base.replace(/\/+$/, '');
  const timings = new Map(); // endpoint -> durations in ms
  const failures = new Map(); // "endpoint status" -> count

  // Like a real app: a request that got no answer or a 502/503 is tried again,
  // up to 3 times. Order creation is safe to repeat (Idempotency-Key).
  async function call(name, method, path, options = {}) {
    for (let attempt = 1; ; attempt++) {
      const res = await callOnce(name, method, path, options);
      if (![0, 502, 503].includes(res.status) || attempt === 3) return res;
      await sleep(1000 * attempt);
    }
  }

  async function callOnce(name, method, path, { token, body, headers = {}, raw } = {}) {
    const started = Date.now();
    let status = 0;
    let json = null;
    try {
      const res = await fetch(base + path, {
        method,
        headers: {
          ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}),
          ...(token && { Authorization: `Bearer ${token}` }),
          ...headers,
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal: AbortSignal.timeout(30_000),
      });
      status = res.status;
      json = await res.json().catch(() => null);
    } catch {
      status = 0; // network error or timeout
    }
    const list = timings.get(name) ?? [];
    list.push(Date.now() - started);
    timings.set(name, list);
    if (status === 0 || status >= 500 || status === 429) { // counted per attempt, retries included
      const key = `${name} ${status || 'no answer'}`;
      failures.set(key, (failures.get(key) ?? 0) + 1);
    }
    return { status, body: json };
  }

  // Each run in its own spot, so riders from earlier runs are not in range.
  const near = { lat: 12.8 + Math.random() * 0.4, lng: 77.4 + Math.random() * 0.4 };
  const actors = await call('eval actors', 'POST', '/api/eval/actors', {
    body: { riders: riderCount, restaurants: 10, customers: 50, near, rider_capacity: 2 },
  });
  if (actors.status !== 201) throw new Error(`could not create users: ${actors.status} ${JSON.stringify(actors.body)}`);
  const { riders, restaurants, customers } = actors.body;
  log(`created ${riders.length} riders, ${restaurants.length} restaurants, ${customers.length} customers`);

  // What the riders saw. The server decides; this only checks its answers.
  const winners = new Map(); // order id -> set of rider ids told "accepted"
  const carrying = new Map(); // rider id -> orders held right now
  let mostCarried = 0;
  let overCapacity = 0;
  const delivered = new Set();
  let running = true;

  // Each rider circles slowly around their own start point (about 200 m), so the
  // server sees moving riders, not parked ones.
  const spot = (i) => {
    const angle = Date.now() / 60_000 + i;
    return {
      lat: near.lat + ((i % 10) - 5) * 0.001 + 0.002 * Math.sin(angle),
      lng: near.lng + (Math.floor(i / 10) - 5) * 0.001 + 0.002 * Math.cos(angle),
    };
  };

  async function ride(rider, i) {
    let lastPing = 0;
    await sleep(Math.random() * pollMs); // do not all start in the same millisecond
    while (running) {
      if (Date.now() - lastPing > 5000) {
        lastPing = Date.now();
        await call('rider location', 'POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: spot(i) });
      }
      const res = await call('rider offers', 'GET', `/api/riders/${rider.id}/offers`, { token: rider.token });
      for (const offer of res.body?.offers ?? []) {
        const accepted = await call('accept offer', 'POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { token: rider.token });
        if (accepted.status !== 200) continue;
        const set = winners.get(offer.order_id) ?? new Set();
        set.add(rider.id);
        winners.set(offer.order_id, set);
        const now = (carrying.get(rider.id) ?? 0) + 1;
        carrying.set(rider.id, now);
        mostCarried = Math.max(mostCarried, now);
        if (now > rider.capacity) overCapacity++;
        deliver(rider, offer.order_id); // not awaited: keep taking offers while riding
      }
      await sleep(pollMs);
    }
  }

  async function deliver(rider, orderId) {
    await sleep(2000 + Math.random() * 3000);
    await moveTo(orderId, rider.token, 'PICKED_UP');
    await sleep(2000 + Math.random() * 3000);
    const done = await moveTo(orderId, rider.token, 'DELIVERED');
    carrying.set(rider.id, carrying.get(rider.id) - 1);
    if (done) delivered.add(orderId);
  }

  // Moves an order, and if the answer was lost or refused, asks the server where
  // it really is (a retried move that already happened gets 409, not 200).
  async function moveTo(orderId, token, status) {
    const moved = await call('order status', 'POST', `/api/orders/${orderId}/status`, { token, body: { status } });
    if (moved.status === 200) return true;
    const now = await call('get order', 'GET', `/api/orders/${orderId}`, { token });
    return now.body?.status === status;
  }

  async function placeOrder(i) {
    const customer = customers[i % customers.length];
    const restaurant = restaurants[i % restaurants.length];
    const created = await call('create order', 'POST', '/api/orders', {
      token: customer.token,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { restaurant_id: restaurant.id, items: [{ name: 'Biryani', qty: 1, price: 250 }], drop: { lat: near.lat + 0.02, lng: near.lng + 0.02 } },
    });
    if (created.status !== 201) return null;
    const id = created.body.id;
    const raw = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: id, amount: created.body.total } });
    const t = Math.floor(Date.now() / 1000);
    const signature = `t=${t},v1=${createHmac('sha256', webhookSecret).update(`${t}.${raw}`).digest('hex')}`;
    await call('payment webhook', 'POST', '/api/payments/webhook', { raw, headers: { 'X-Signature': signature } });
    for (const status of ['ACCEPTED', 'READY']) {
      if (!(await moveTo(id, restaurant.token, status))) return null;
    }
    return id;
  }

  const started = Date.now();
  const riding = riders.map(ride);
  log(`placing ${orderCount} orders over ${minutes} min...`);
  const gap = (minutes * 60_000) / orderCount;
  const placing = [];
  for (let i = 0; i < orderCount; i++) {
    placing.push(placeOrder(i));
    await sleep(gap);
  }
  const ready = (await Promise.all(placing)).filter(Boolean);
  log(`${ready.length} of ${orderCount} orders reached READY in ${((Date.now() - started) / 1000).toFixed(0)} s. Waiting for deliveries...`);

  const end = Date.now() + finishWithinMs;
  let lastReport = 0;
  while (delivered.size < ready.length && Date.now() < end) {
    if (Date.now() - lastReport > 15_000) {
      lastReport = Date.now();
      log(`  delivered ${delivered.size} of ${ready.length}`);
    }
    await sleep(1000);
  }
  running = false;
  await Promise.all(riding);
  await sleep(6000); // let the last deliveries finish

  // Results
  const doubles = [...winners.values()].filter((set) => set.size > 1).length;
  const percentile = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];
  log('\nendpoint             calls    p50     p95');
  for (const [name, list] of timings) {
    log(`${name.padEnd(18)} ${String(list.length).padStart(6)} ${String(percentile(list, 0.5)).padStart(6)} ms ${String(percentile(list, 0.95)).padStart(6)} ms`);
  }
  if (failures.size) {
    log('\nerrors (5xx, 429 or no answer):');
    for (const [key, count] of failures) log(`  ${key}: ${count}`);
  }

  const result = {
    ready: ready.length,
    assigned: winners.size,
    delivered: delivered.size,
    doubleAssignments: doubles,
    overCapacity,
    mostCarried,
    seconds: Math.round((Date.now() - started) / 1000),
  };
  log(`\nREADY ${result.ready}/${orderCount}, assigned ${result.assigned}, delivered ${result.delivered}, in ${result.seconds} s`);
  log(`${doubles === 0 ? '✅' : '❌'} double assignments: ${doubles}`);
  log(`${overCapacity === 0 ? '✅' : '❌'} riders over capacity: ${overCapacity} (most held at once: ${mostCarried})`);
  log(`${result.delivered === orderCount ? '✅' : '⚠️'} every order delivered: ${result.delivered}/${orderCount}`);
  result.ok = doubles === 0 && overCapacity === 0 && result.delivered === orderCount;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = (name, fallback) => Number(process.env[name] ?? fallback);
  const result = await runLoad(process.argv[2] ?? 'http://localhost:3000', {
    riders: env('RIDERS', 100),
    orders: env('ORDERS', 300),
    minutes: env('MINUTES', 2),
    pollMs: env('POLL_MS', 1000),
    webhookSecret: process.env.WEBHOOK_SECRET,
  });
  process.exit(result.ok ? 0 : 1);
}
