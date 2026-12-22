// Runs one order from start to finish against a running server, the way the
// judges' tests will, and prints each step.
//
//   node scripts/smoke.js https://tomato-live-itbh.onrender.com
//
// Needs EVAL_ENABLED=true on the server. Creates test users and one order each run.
import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';

const DEFAULT_SECRET = 'whsec_aiopen_r2_test';

// SMOKE_HTTP1=1 makes fetch use HTTP/1.1 only, one request per connection at a time.
// Used to check whether a request stuck behind an open stream is an HTTP/2 effect.
if (process.env.SMOKE_HTTP1) {
  const { Agent, setGlobalDispatcher } = await import('undici');
  setGlobalDispatcher(new Agent({ allowH2: false }));
}

export async function runSmoke(base, { webhookSecret = DEFAULT_SECRET, log = console.log, offerWaitMs = 75_000 } = {}) {
  base = base.replace(/\/+$/, '');
  const results = [];

  async function step(name, work) {
    const started = Date.now();
    try {
      const detail = await work();
      results.push({ name, ok: true });
      log(`✅ ${name} (${Date.now() - started} ms)${detail ? ` - ${detail}` : ''}`);
    } catch (err) {
      results.push({ name, ok: false });
      log(`❌ ${name} - ${err.message}`);
      throw err;
    }
  }

  async function call(method, path, { token, body, headers = {}, raw } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { text };
    }
    return { status: res.status, body: json };
  }

  // A request on a brand new connection, never shared with an open stream.
  function callFresh(method, path, { token, body } = {}) {
    const url = new URL(base + path);
    const client = url.protocol === 'https:' ? https : http;
    const data = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = client.request(
        url,
        {
          method,
          agent: false,
          headers: {
            ...(data && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }),
            ...(token && { Authorization: `Bearer ${token}` }),
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => {
            let json;
            try {
              json = JSON.parse(text);
            } catch {
              json = { text };
            }
            resolve({ status: res.statusCode, body: json });
          });
        }
      );
      req.setTimeout(20_000, () => req.destroy(new Error(`${method} ${path} timed out`)));
      req.on('error', reject);
      req.end(data);
    });
  }

  async function timed(work) {
    const started = Date.now();
    try {
      await work();
      return `${Date.now() - started} ms`;
    } catch (err) {
      return `failed after ${Date.now() - started} ms (${err.name})`;
    }
  }

  function expect(res, status, what) {
    if (res.status !== status) {
      throw new Error(`${what}: expected ${status}, got ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    }
    return res.body;
  }

  const sign = (raw, secret = webhookSecret, t = Math.floor(Date.now() / 1000)) =>
    `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;

  // A point of its own each run, so riders from earlier runs are not nearby.
  const near = { lat: 12.9 + Math.random() * 0.2, lng: 77.5 + Math.random() * 0.2 };
  const drop = { lat: near.lat + 0.01, lng: near.lng + 0.01 };
  let restaurant, customer, riders, order;

  try {
    await step('server is healthy (a sleeping free server can take a minute)', async () => {
      // A free server that was asleep answers 502 or 503 while it starts. Wait for it.
      const end = Date.now() + 90_000;
      let res;
      for (;;) {
        res = await call('GET', '/health').catch((err) => ({ status: 0, body: { text: err.message } }));
        if (res.status === 200 || Date.now() > end || ![0, 502, 503].includes(res.status)) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      const body = expect(res, 200, 'health');
      return `mongo ${body.mongo}, redis ${body.redis}`;
    });

    await step('test users are created', async () => {
      const body = expect(
        await call('POST', '/api/eval/actors', { body: { riders: 2, restaurants: 1, customers: 1, near, rider_capacity: 2 } }),
        201,
        'eval actors'
      );
      [restaurant] = body.restaurants;
      [customer] = body.customers;
      riders = body.riders;
      if (!restaurant?.token || !customer?.token || riders.length !== 2) throw new Error('missing users or tokens');
    });

    await step('order is created once, even when sent twice', async () => {
      const key = randomUUID();
      const send = () =>
        call('POST', '/api/orders', {
          token: customer.token,
          headers: { 'Idempotency-Key': key },
          body: { restaurant_id: restaurant.id, items: [{ name: 'Masala Dosa', qty: 2, price: 120 }], drop },
        });
      order = expect(await send(), 201, 'first create');
      const again = expect(await send(), 200, 'second create');
      if (again.id !== order.id) throw new Error('the retry made a second order');
      for (const field of ['id', 'status', 'total']) if (!(field in order)) throw new Error(`order JSON has no ${field}`);
      return `order ${order.id}, total ${order.total}`;
    });

    await step('restaurant cannot accept before payment', async () => {
      const res = await call('POST', `/api/orders/${order.id}/status`, { token: restaurant.token, body: { status: 'ACCEPTED' } });
      expect(res, 409, 'accept before payment');
    });

    await step('forged payment webhook is refused', async () => {
      const raw = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
      expect(await call('POST', '/api/payments/webhook', { raw, headers: { 'X-Signature': sign(raw, 'wrong-secret') } }), 401, 'forged');
    });

    await step('signed payment is accepted, and its replay refused', async () => {
      const raw = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
      const headers = { 'X-Signature': sign(raw) };
      expect(await call('POST', '/api/payments/webhook', { raw, headers }), 200, 'payment');
      expect(await call('POST', '/api/payments/webhook', { raw, headers }), 409, 'replay');
    });

    await step('riders are online near the restaurant', async () => {
      for (const [i, rider] of riders.entries()) {
        const at = { lat: near.lat + 0.002 * (i + 1), lng: near.lng };
        expect(await call('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: at }), 200, 'location');
      }
    });

    await step('restaurant accepts and marks the order ready', async () => {
      for (const status of ['ACCEPTED', 'READY']) {
        expect(await call('POST', `/api/orders/${order.id}/status`, { token: restaurant.token, body: { status } }), 200, status);
      }
    });

    let rider;
    await step('the nearest rider gets an offer and accepts it', async () => {
      const end = Date.now() + offerWaitMs;
      while (Date.now() < end) {
        for (const candidate of riders) {
          const { offers } = expect(await call('GET', `/api/riders/${candidate.id}/offers`, { token: candidate.token }), 200, 'offers');
          const offer = offers.find((o) => o.order_id === order.id);
          if (!offer) continue;
          const path = `/api/riders/${candidate.id}/offers/${offer.offer_id}/accept`;
          expect(await call('POST', path, { token: candidate.token }), 200, 'accept');
          rider = candidate;
          const assigned = expect(await call('GET', `/api/orders/${order.id}`, { token: customer.token }), 200, 'order');
          if (assigned.rider_id !== rider.id) throw new Error('order does not show the rider');
          return `rider ${riders.indexOf(rider) + 1} of 2`;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error('no offer arrived. Is the worker running?');
    });

    await step('customer sees live status, location and ETA, then the stream closes', async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      const started = Date.now();
      const timeline = []; // what arrived and when, to explain a failure
      log(`   node ${process.version}, undici ${process.versions.undici}, http/1.1 only: ${Boolean(process.env.SMOKE_HTTP1)}`);
      try {
        const res = await fetch(`${base}/api/orders/${order.id}/track?access_token=${customer.token}`, { signal: controller.signal });
        if (res.status !== 200) throw new Error(`track: got ${res.status}`);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        const seen = new Set();
        let buffer = '';
        let driving = null;
        let driveError = null;
        const drive = async () => {
          // Diagnosis: is a request slow because the stream is open, and is it only fetch?
          const viaFetch = await timed(() => fetch(`${base}/health`, { signal: AbortSignal.timeout(8000) }).then((r) => r.text()));
          const viaNewConnection = await timed(() => callFresh('GET', '/health'));
          log(`   while the stream is open: /health with fetch ${viaFetch}, on a new connection ${viaNewConnection}`);
          for (const status of ['PICKED_UP', 'DELIVERED']) {
            const took = Date.now();
            // SMOKE_POST_WITH_FETCH=1 sends these the way most test clients would.
            const send = process.env.SMOKE_POST_WITH_FETCH ? call : callFresh;
            expect(await send('POST', `/api/orders/${order.id}/status`, { token: rider.token, body: { status } }), 200, status);
            timeline.push(`${status} took ${Date.now() - took} ms`);
          }
          timeline.push(`DELIVERED sent@${((Date.now() - started) / 1000).toFixed(1)}s`);
        };
        let lastEta = null;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop();
          for (const block of blocks) {
            const name = /^event: (.+)$/m.exec(block)?.[1];
            if (!name) continue;
            seen.add(name);
            timeline.push(`${name}@${((Date.now() - started) / 1000).toFixed(1)}s`);
            if (name === 'eta') lastEta = JSON.parse(/^data: (.+)$/m.exec(block)[1]);
          }
          // Once the stream is live, drive the order to the end and watch it follow.
          // Not awaited: the stream keeps being read meanwhile, as a real app would.
          if (!driving && seen.has('eta')) {
            driving = drive().catch((err) => {
              driveError = err;
              controller.abort(); // stop waiting for a stream that will not end
            });
          }
        }
        await driving;
        if (driveError) throw driveError;
        for (const name of ['status', 'location', 'eta', 'end']) if (!seen.has(name)) throw new Error(`no "${name}" event`);
        return `last ETA phase ${lastEta?.phase}`;
      } catch (err) {
        const now = await call('GET', `/api/orders/${order.id}`, { token: customer.token });
        throw new Error(
          `${err.message}\n   events received: ${timeline.join(', ') || 'none'}` +
            `\n   order status on the server: ${now.body.status}`
        );
      } finally {
        clearTimeout(timer);
      }
    });

    await step('order ends DELIVERED with its full history', async () => {
      const done = expect(await call('GET', `/api/orders/${order.id}`, { token: customer.token }), 200, 'order');
      const history = done.history.map((h) => h.status).join(' > ');
      if (done.status !== 'DELIVERED') throw new Error(`status is ${done.status}`);
      return history;
    });
  } catch {
    // The failed step was already printed. Later steps depend on it, so stop here.
  }

  const passed = results.filter((r) => r.ok).length;
  log(`\n${passed} of ${results.length} steps passed${passed === results.length && passed === 11 ? ' 🎉' : ''}`);
  return { ok: passed === 11 && results.length === 11, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2] ?? 'http://localhost:3000';
  const { ok } = await runSmoke(base, { webhookSecret: process.env.WEBHOOK_SECRET ?? DEFAULT_SECRET });
  process.exit(ok ? 0 : 1);
}
