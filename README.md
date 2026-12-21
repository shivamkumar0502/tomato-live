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
| `GET /api/orders/:id` | People on the order, admin | |
| `POST /api/orders/:id/status` | Depends on the move | `{status}` |
| `POST /api/payments/webhook` | Payment provider, signed with `X-Signature` | See the problem statement |
| `POST /api/riders/:id/location` | That rider | `{lat, lng}` |
| `GET /api/riders/:id/offers` | That rider, admin | |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider | |
| `GET /api/riders/:id` | That rider, admin | |
| `GET /api/riders/nearby?lat=&lng=&radius_km=` | Admin | |
| `POST /api/eval/actors` | Test hook, needs `EVAL_ENABLED=true` | See the problem statement |

Send the token as `Authorization: Bearer <token>`. Every error looks like `{"error": {"code", "message"}}`.

Demo logins, one per role: `DEMO_PASSWORD=choose-one npm run seed`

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
| M5 Live tracking and ETA | Planned |
| M6 Payment webhook | Done |
| M7 AI support | Planned |
| G1 Integration tests for dispatch races | Done, `test/dispatch.test.js` |

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 21 Dec | Claude | Architecture discussion; generated the Day 1 setup, models and tests |
| 21 Dec | Claude | Generated Day 2: auth, orders, state machine, eval hook, CI and tests |
| 21 Dec | Claude | Generated Day 3: payment webhook, rider locations, offline sweep and tests |
| 21 Dec | Claude | Generated Day 4: dispatch queue, offers, expiry and race tests |
