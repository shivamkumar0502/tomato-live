# Tomato Live

Order dispatch and live tracking backend for a food delivery city: orders, payments, nearest-rider dispatch with zero double assignment, live tracking with ETA, and an AI support assistant that answers only from real order data.

- **Live:** https://tomato-live-itbh.onrender.com (free plan: the first request after a quiet spell can take up to a minute)
- **Ops map:** https://tomato-live-itbh.onrender.com/ops: log in with the demo admin and press **Start demo** to watch riders being dispatched, driving and delivering, all through the real API
- **API docs:** https://tomato-live-itbh.onrender.com/docs
- **Design:** [ARCHITECTURE.md](ARCHITECTURE.md)

Stack: Node.js 22, Express 5, MongoDB (Atlas), Redis (GEO, pub/sub, BullMQ queue), Server-Sent Events, Gemini.

## Test logins

| Role | Email | Password |
|---|---|---|
| Customer | `customer@tomato.test` | `tomato-demo-2026` |
| Restaurant | `restaurant@tomato.test` | `tomato-demo-2026` |
| Rider | `rider@tomato.test` | `tomato-demo-2026` |
| Admin | `admin@tomato.test` | `tomato-demo-2026` |

These are demo accounts on the live server. For many users with tokens at once, use the test hook `POST /api/eval/actors` (enabled on the live server).

## Try it

```bash
BASE=https://tomato-live-itbh.onrender.com
TOKEN=$(curl -s $BASE/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"customer@tomato.test","password":"tomato-demo-2026"}' | jq -r .token)
curl -s $BASE/api/auth/me -H "Authorization: Bearer $TOKEN"
```

Or open [/docs](https://tomato-live-itbh.onrender.com/docs), press **Authorize**, paste a token and call any endpoint from the page. `npm run smoke -- $BASE` runs one order through every step and prints each check.

## Feature status

| Requirement | Status | Where |
|---|---|---|
| M1 Auth and roles, validation, one error format | Done | `src/modules/auth`, `src/middleware` |
| M2 Order state machine, idempotent creation | Done | `src/modules/orders` |
| M3 Rider locations, offline after 60 s | Done | `src/modules/riders` |
| M4 Dispatch: nearest rider, 30 s offers, safe in parallel | Done | `src/modules/dispatch` |
| M5 Live tracking and ETA | Done | `src/modules/tracking` |
| M6 Signed payment webhook, processed once | Done | `src/modules/payments` |
| M7 AI support with tool calls, delay reasons | Done | `src/modules/support` |
| G1 Integration tests for dispatch races | Done | `test/dispatch.test.js` |
| G2 Simulator: 300 orders, 100 moving riders | Done | `scripts/load.js` |
| Bonus: rate limiting | Done | `src/middleware/rateLimit.js` |
| Bonus: surge-aware assignment | Done | `src/modules/dispatch/dispatch.js`, `test/surge.test.js` |
| Failure drills: worker crash, lost positions, worker downtime | Done | `test/failures.test.js` |
| Bonus: batching two orders | Not built | |

## Load test on the live server

`npm run load -- https://tomato-live-itbh.onrender.com`: 100 moving riders, 300 orders in 2 minutes, on Render's free plan (0.15 CPU).

| Check | Result |
|---|---|
| Orders delivered | 300 / 300 |
| Double assignments | 0 |
| Riders over capacity | 0 |
| Errors | 0 |
| p95 per endpoint | about 3 s (the free CPU is the limit; the same load on a normal machine: under 10 ms) |

The first run delivered 122 of 300 with over 700 errors. Profiling and fixing it took CPU use down 44%: see [Performance on the free plan](ARCHITECTURE.md#performance-on-the-free-plan).

## API

| Endpoint | Who | Body |
|---|---|---|
| `POST /api/auth/register` | Anyone | `{role, name, email, password}`, plus `location` for a restaurant |
| `POST /api/auth/login` | Anyone | `{email, password}` |
| `GET /api/auth/me` | Logged in | |
| `POST /api/orders` + `Idempotency-Key` header | Customer | `{restaurant_id, items: [{name, qty, price}], drop: {lat, lng}}` (`drop` is optional) |
| `GET /api/orders/:id` | People on the order, admin | |
| `POST /api/orders/:id/status` | Depends on the move | `{status}` |
| `GET /api/orders/:id/track` | People on the order, admin | Server-Sent Events. Token as header or `?access_token=` |
| `POST /api/riders/:id/location` | That rider | `{lat, lng}` |
| `GET /api/riders/:id/offers` | That rider, admin | |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider | |
| `GET /api/riders/:id` | That rider, admin | |
| `GET /api/riders/nearby?lat=&lng=&radius_km=` | Admin | |
| `POST /api/payments/webhook` | Payment provider, signed with `X-Signature` | `{id, type, data: {order_id, amount}}` |
| `POST /api/support/ask` | People on the order, admin | `{order_id, question}` |
| `GET /api/support/delays` | Admin | Late active orders and a count per reason |
| `POST /api/eval/actors` | Test hook, needs `EVAL_ENABLED=true` | `{riders, restaurants, customers, near, rider_capacity}` |
| `GET /health`, `GET /health/live` | Anyone | Full check (and deployed commit), instant check |
| `GET /api/ops/snapshot` | Admin | Riders, active orders with ETA, counts, double assignments |
| `GET /ops` | Anyone (data needs admin login) | Ops map with a live demo |
| `GET /docs`, `GET /openapi.json` | Anyone | |

Send the token as `Authorization: Bearer <token>`. Every error looks like `{"error": {"code", "message", "details"}}`.

Order body field names are not given in the brief, so `restaurantId`, `quantity` and `drop_location` are accepted too. A webhook `amount` may be in rupees or paise.

## Live tracking

```js
const stream = new EventSource(`/api/orders/${id}/track?access_token=${token}`);
stream.addEventListener('status', (e) => console.log(JSON.parse(e.data)));
stream.addEventListener('location', (e) => console.log(JSON.parse(e.data)));
stream.addEventListener('eta', (e) => console.log(JSON.parse(e.data)));
stream.addEventListener('end', () => stream.close());
```

| Event | Data |
|---|---|
| `status` | `{status, rider_id, at}` |
| `location` | `{lat, lng, at}` of the assigned rider |
| `eta` | `{phase, eta_seconds, eta_at, distance_km}`, or `eta_seconds: null` with a `reason` |
| `end` | Sent when the order is delivered or cancelled; the stream then closes |

## Run locally

Needs Node 20.19+, Redis, and a MongoDB Atlas URL.

```bash
npm install
cp .env.example .env    # fill in MONGO_URL and JWT_SECRET; the rest has defaults
npm run dev
curl localhost:3000/health
```

`.env.example` lists every setting with a comment. Only `MONGO_URL`, `REDIS_URL`, `JWT_SECRET` and `WEBHOOK_SECRET` are required. Without `GEMINI_API_KEY`, support answers come from rules.

Demo logins in your own database: `DEMO_PASSWORD=tomato-demo-2026 npm run seed`

## Tests

```bash
npm test
```

71 tests against a real in-memory MongoDB and Redis, run by GitHub Actions on every push. They cover the state machine (all 36 status pairs), races (parallel accepts, accept against expiry and against cancel, 20 parallel creates with one key), forged and replayed webhooks, the AI falling back when it fails or contradicts the data, and a small version of the load test. Needs Redis running locally; the first run downloads a MongoDB binary.

Scripts: `npm run smoke -- <url>` (one full order), `npm run load -- <url>` (judges' load), `node --env-file=.env scripts/ai-check.js` (times real Gemini calls to pick a model).

## Deploy

1. Render: **New > Blueprint**, pick this repo. `render.yaml` creates the app and Redis in Singapore.
2. Paste your Atlas `MONGO_URL` when asked. Put the cluster in AWS Singapore too: every query crosses that distance. In Atlas, allow access from `0.0.0.0/0`.
3. Add `GEMINI_API_KEY`. Health check path: `/health/live`.
4. Check `https://<your-app>.onrender.com/health`, then `npm run smoke -- https://<your-app>.onrender.com`.

## Rate limits

600 requests a minute per user (by token, so many riders on one network each get their own), and 20 a minute per IP on login and register. Over the limit: `429` with `Retry-After`. The payment webhook and the eval hook are not limited. Counted in memory (one server); set `RATE_LIMIT_STORE=redis` when running several. If counting fails, requests are let through.

## Known issues

- **HTTP/2 clients on Render.** Node 26's `fetch` talks HTTP/2 to Render. While a tracking stream is open on that connection, Render's edge holds back the body of a POST sent on the same connection until the stream closes. GET requests and HTTP/1.1 clients (curl, Python `requests`, Postman, browsers) are not affected. Found with `npm run smoke`, which uses HTTP/1.1; `SMOKE_HTTP2=1` shows the problem. The server handles both.
- **Free plan speed.** Under the full load test requests take about 1 s (p50), because the free instance has 0.15 CPU. Correctness does not change.
- **AI answers** take 3 to 7 s (two Gemini calls). After 8 s the rule-based answer is used.

## AI usage log

Claude (Anthropic) was used throughout as a pair programmer: it proposed designs and wrote most of the code and tests. I chose the stack, ran the tests and scripts locally and against the live server, deployed it, and merged each pull request.

| Date | Tool | Used for |
|---|---|---|
| 21 Dec | Claude | Architecture discussion; generated the Day 1 setup, models and tests |
| 21 Dec | Claude | Generated Day 2: auth, orders, state machine, eval hook, CI and tests |
| 21 Dec | Claude | Generated Day 3: payment webhook, rider locations, offline sweep and tests |
| 21 Dec | Claude | Generated Day 4: dispatch queue, offers, expiry and race tests |
| 22 Dec | Claude | Generated Day 5: live tracking, ETA, webhook replay handling, Render blueprint |
| 22 Dec | Claude | Generated the smoke test script, and traced a stuck request on the live server to HTTP/2 |
| 22 Dec | Claude | Generated Day 6: AI support with Gemini tool calls, rule fallback, delay classification |
| 22 Dec | Claude | Traced slow AI answers on the live server to model thinking time; added timing script |
| 23 Dec | Claude | Generated Day 7: OpenAPI docs, rate limiting, load test script |
| 23 Dec | Claude | Profiled CPU under full load; JWT checks were 15% of it. Cached verified tokens: CPU down 36% |
| 23 Dec | Claude | Lean order reads, in-memory rate limits, instant health check for Render, retries in the load test |
| 23 Dec | Claude | Final README; moving riders in the simulator |
| 23 Dec | Claude | Ops page: live map, order list with ETA and delays, SSE viewer, in-browser demo |
| 23 Dec | Claude | Surge-aware dispatch (wider radius, no line jumping) and failure drill tests |

My choices: MongoDB over Postgres (I know it better and can explain it), JavaScript over TypeScript, Render, Gemini. Choices made from measurements on the live server: `gemini-2.5-flash` after timing six models (stable over fastest), and moving the database to Singapore after the load test.
