# Tomato Live

Order dispatch and live tracking backend for a food delivery city.

Stack: Node.js, Express, MongoDB, Redis.

## Run locally

Needs Node 20.19+, a MongoDB Atlas URL and Redis.

```bash
npm install
cp .env.example .env   # then fill in the values
npm run dev
curl localhost:3000/health
```

## API so far

| Endpoint | Who | Body |
|---|---|---|
| `POST /api/auth/register` | Anyone | `{role, name, email, password}`, plus `location` for a restaurant |
| `POST /api/auth/login` | Anyone | `{email, password}` |
| `GET /api/auth/me` | Logged in | |
| `POST /api/orders` + `Idempotency-Key` header | Customer | `{restaurant_id, items: [{name, qty, price}], drop: {lat, lng}}` (`drop` is optional) |
| `GET /api/orders/:id/track` | People on the order, admin | Server-Sent Events. Token as header or `?access_token=` |
| `GET /api/orders/:id` | People on the order, admin | |
| `POST /api/orders/:id/status` | Depends on the move | `{status}` |
| `POST /api/payments/webhook` | Payment provider, signed with `X-Signature` | See the problem statement |
| `POST /api/riders/:id/location` | That rider | `{lat, lng}` |
| `GET /api/riders/:id/offers` | That rider, admin | |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider | |
| `GET /api/riders/:id` | That rider, admin | |
| `GET /api/riders/nearby?lat=&lng=&radius_km=` | Admin | |
| `POST /api/support/ask` | People on the order, admin | `{order_id, question}` |
| `GET /api/support/delays` | Admin | Late active orders and a count per reason |
| `GET /docs` | Anyone | Interactive API docs; the spec is at `/openapi.json` |
| `POST /api/eval/actors` | Test hook, needs `EVAL_ENABLED=true` | See the problem statement |

Send the token as `Authorization: Bearer <token>`. Every error looks like `{"error": {"code", "message"}}`.

Demo logins, one per role: `DEMO_PASSWORD=choose-one npm run seed`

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

## Deploy

1. Render: **New > Blueprint**, pick this repo. `render.yaml` creates the app and Redis.
2. Paste your Atlas `MONGO_URL` when asked. In Atlas, allow access from `0.0.0.0/0`. Put the cluster in the same region as the app (AWS Singapore for Render's Singapore): every query crosses that distance.
3. Check `https://<your-app>.onrender.com/health`.
4. Run one full order against it: `npm run smoke -- https://<your-app>.onrender.com`

## Load test

`npm run load -- https://<your-app>.onrender.com` runs the judges' scenario: 100 riders, 300 orders in 2 minutes. It reports latency per endpoint and checks that no order got two riders and no rider went over capacity. It adds about 140 users and 300 orders to the database each run.

## Rate limits

600 requests a minute per user (by token, so many riders on one network each get their own), and 20 a minute per IP on login and register. Over the limit: `429` with `Retry-After`. The payment webhook and the eval hook are not limited. Counted in memory (one server); set `RATE_LIMIT_STORE=redis` when running several. If counting fails, requests are let through.

## Checking the AI

`node --env-file=.env scripts/ai-check.js` times real Gemini calls with your key. Support answers from rules if the AI takes more than 8 s in total.

## Known issues

**HTTP/2 clients on Render.** Node 26's `fetch` talks HTTP/2 to Render. While a tracking stream is open on that connection, Render's edge holds back the body of a POST sent on the same connection until the stream closes. GET requests and HTTP/1.1 clients (curl, Python `requests`, Postman, browsers' separate requests) are not affected. Found with `npm run smoke`, which now uses HTTP/1.1; `SMOKE_HTTP2=1` shows the problem. The server itself handles both.

## Tests

```bash
npm test
```

Needs Redis running. The first run downloads a MongoDB binary for the in-memory test database.

## Feature status

| Requirement | Status |
|---|---|
| Project setup, data model, error format, health check | Done |
| M1 Auth and roles | Done |
| M2 Order state machine, idempotent creation | Done |
| M3 Rider locations | Done |
| M4 Dispatch | Done |
| M5 Live tracking and ETA | Done |
| M6 Payment webhook | Done |
| M7 AI support and delay reasons | Done |
| G1 Integration tests for dispatch races | Done, `test/dispatch.test.js` |

## AI usage log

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
