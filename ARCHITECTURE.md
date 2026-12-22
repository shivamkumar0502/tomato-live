# Architecture

One deployable (an Express app with its dispatch worker in the same process) split into modules under `src/modules`: auth, orders, payments, riders, dispatch, tracking, support and eval. Each module owns its routes and logic; MongoDB holds what must not be lost, Redis holds what changes every few seconds.

**Contents:** [Data model](#data-model) · [Order states](#order-states) · [Payments](#payments) · [Location writes](#how-location-writes-scale) · [Dispatch](#dispatch) · [Live tracking](#live-tracking) · [AI support](#ai-support) · [Rate limiting](#rate-limiting) · [Performance](#performance-on-the-free-plan)

```mermaid
flowchart LR
  Client -->|JWT| API[Express API]
  API --> Mongo[(MongoDB: users, orders, offers, webhook events)]
  API --> Redis[(Redis: latest rider positions)]
  Provider[Payment provider] -->|signed webhook| API
  API -->|order is READY| Queue[[BullMQ queue]]
  Queue --> Worker[Dispatch worker]
  Worker -->|nearest riders| Redis
  Worker -->|offers, in transactions| Mongo
  Sweeper[Sweeper, every 5 s] -->|removes riders silent for 60 s| Redis
  API -->|status and location events| PubSub[(Redis pub/sub)]
  PubSub -->|SSE| Customer
  API -->|tool calls on one order| Gemini
```

## Data model

| Collection | Holds | Rule kept by a unique index |
|---|---|---|
| users | All four roles; riders also have `capacity` and `usedSlots` | One account per email |
| orders | Items, total, status, history | One order per customer + idempotency key |
| offers | An order offered to a rider | One pending and one accepted offer per order |
| webhookevents | Processed payment events | One row per event id |

## Order states

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant, after payment
  ACCEPTED --> READY: restaurant
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: assigned rider
  PLACED --> CANCELLED: customer or restaurant
  ACCEPTED --> CANCELLED: restaurant
  READY --> CANCELLED: admin
```

An admin can make any legal move.

## Decisions and trade-offs

- **Idempotency by insert, not by lookup.** Looking up first leaves a gap for a parallel request. We insert, and a unique index rejects the second one.
- **Status changes compare and set.** The update filter includes the status we read, so of two simultaneous changes only one succeeds. The other gets 409.
- **Transactions only when an order ends.** Freeing the rider's slot must happen together with the status change. Other moves touch one document, which MongoDB already updates atomically.
- **Tokens are not checked against the database.** This saves a query per request. The cost: a token stays valid until it expires (7 days).
- **Item prices come from the request.** The contract has no menu endpoint. A real system would read prices from the restaurant's menu.

## Payments

1. Check the HMAC over the raw request bytes, then the signed timestamp (5 minutes at most).
2. In one transaction, save the event id and mark the order as paid.
3. A repeated event id breaks a unique index. It is rejected with `409 WEBHOOK_REPLAYED` and changes nothing.

`amount` is accepted in rupees or paise, because the brief does not say which.

A wrong amount rolls everything back, so a corrected retry still works. Payment does not accept the order; it only allows the restaurant to. Refunds for a paid order that is cancelled are not modelled.

## How location writes scale

- 100 riders pinging every 5 seconds is 20 writes per second. They go to Redis only, in one round trip each, and never touch MongoDB.
- Each ping overwrites the last one, so memory depends on the number of riders, not the number of pings.
- `GEOSEARCH` returns riders nearest first. A sorted set of last-ping times finds silent riders without scanning everyone.
- The cost: there is no location history, and a Redis restart forgets positions. Riders are back with their next ping, within 5 seconds.
- To grow further, split the two keys by city.

## Dispatch

```mermaid
sequenceDiagram
  participant R as Restaurant
  participant A as API
  participant Q as Queue
  participant W as Worker
  participant X as Rider
  R->>A: status READY
  A->>Q: job "offer"
  A-->>R: 200
  Q->>W: offer
  W->>W: nearest online rider with a free slot
  W->>X: offer (30 s)
  alt accepted in time
    X->>A: accept
    A->>A: transaction: offer + order
  else 30 s pass
    Q->>W: expire
    W->>W: free the slot, ask the next rider
  end
```

### Why an order never gets two riders

1. An offer is made only if the order is `READY`, has no rider and has no current offer. The order is marked in the same transaction.
2. Accepting needs an offer that is still `PENDING` and an order that still has no rider, again in one transaction. Two at once: MongoDB lets one through, and the other runs again, finds nothing to update and gets 409.
3. Two unique indexes on `offers` (one pending, one accepted per order) would stop a bug in 1 or 2.

### Why a rider never gets more than their capacity

The slot is taken when the offer is made, not when it is accepted: `usedSlots` goes up only if it is below `capacity`, checked and changed in one step. The cost: a rider who ignores an offer has one slot blocked for up to 30 seconds.

### What happens when a rider accepts after the timeout

The accept filter includes `expiresAt > now`, so it fails with `409 OFFER_EXPIRED` even if the expiry job is late. The order moves to the next rider.

### Surge

When orders outnumber free riders:

1. **Wider net.** No free rider within `DISPATCH_RADIUS_KM` (5): look within `DISPATCH_SURGE_RADIUS_KM` (10). Nearer riders still come first.
2. **No line jumping.** A new order that finds a free rider, while older orders already wait for one, does not take it. It joins the line, and the sweep serves the line oldest first. This costs the new order up to a second.

Trade-off: the line is city-wide. A real system would keep one line per zone, so a wait in one area does not slow another.

### When things break

- **The queue is lost** (Redis restart): MongoDB still knows which orders wait. A sweep every 5 seconds finds them, and offers that should have expired.
- **No rider is free:** the order waits, and is tried again by the sweep and whenever a slot is freed.
- **Everyone was asked:** start again with the rider who was asked the longest ago.

These are tested on purpose in `test/failures.test.js` (failure drills): a worker that crashed right after making an offer, Redis forgetting every rider position, a worker that was down while orders became READY, and a late accept after the expiry job was lost. In each, no order is lost and no rider goes over capacity.

## Live tracking

```mermaid
flowchart LR
  Rider -->|ping every 5 s| API
  API -->|publish rider:id| PubSub[(Redis pub/sub)]
  API -->|publish order:id on status change| PubSub
  PubSub --> Tracker
  Tracker -->|SSE: status, location, eta| Customer
```

- **SSE, not WebSocket.** Updates only flow from server to customer, SSE works over plain HTTP, and the browser reconnects by itself.
- **Redis pub/sub between them.** With more than one server, a ping that lands on one server still reaches a customer connected to another.
- **No missed updates.** The tracker subscribes first, then reads the order, so a change in between arrives as an event.
- **A stream follows its rider** from the moment one is assigned, and closes itself when the order is delivered or cancelled.

### ETA

`distance x 1.3 (roads are not straight) / 20 km/h`. Before pickup the distance is rider to restaurant plus restaurant to customer. When there is no honest number (no rider yet, rider location unknown) `eta_seconds` is `null` and `reason` says why, rather than a guess.

Trade-off: no traffic or road data. A routing API would be more accurate, but adds a paid dependency and a network call per ping.

## AI support

```mermaid
sequenceDiagram
  participant C as Customer
  participant A as API
  participant G as Gemini
  C->>A: POST /api/support/ask
  A->>A: check access, load facts (order, rider, ETA, delay)
  A->>G: question + tool list
  G->>A: call get_order_status, get_eta, ...
  A->>G: tool results, from the facts
  G->>A: answer
  A->>A: check the answer does not claim another status
  A-->>C: answer + status, eta, delay from the database
```

**Why it cannot invent a status**

1. Gemini sees only tool results, and the tools only read the facts of the order the user may see. It cannot ask for another order.
2. The reply always includes `status`, `eta` and `delay` straight from the database, next to the answer.
3. An answer that says delivered, cancelled or picked up when the order is not, is thrown away.
4. No key, a timeout, an error or a rejected answer: the answer comes from rules instead (`answered_by: "rules"`). Support never goes down with the AI.

### Delay reasons

`classifyDelay` compares how long the order has been in its current stage with a limit per stage (`LIMITS` in `delays.js`), and gives a code for each problem:

| Code | When |
|---|---|
| `AWAITING_PAYMENT` | Not paid 10 min after ordering |
| `RESTAURANT_NOT_ACCEPTING` | Paid, not accepted in 5 min |
| `KITCHEN_SLOW` | Accepted, not ready in 20 min |
| `NO_RIDER_NEARBY` | Ready, no free rider found in 3 min |
| `RIDERS_NOT_ACCEPTING` | Ready, offers expired without an answer |
| `RIDER_SLOW_TO_PICKUP` | Rider assigned, not picked up in 15 min |
| `DELIVERY_SLOW` | Picked up, not delivered in 30 min |
| `RIDER_LOCATION_STALE` | The rider has sent no location for 60 s |

Ops sees all late orders and a count per code at `GET /api/support/delays`. The limits are fixed numbers; a real system would learn them per restaurant and time of day.

## Rate limiting

A fixed window per minute, counted in the server's memory by default (`RATE_LIMIT_STORE=memory`). With more than one server, `RATE_LIMIT_STORE=redis` keeps one shared count (`INCR rate:<name>:<caller>:<minute>`), at the cost of a Redis round trip per request; profiling showed that cost, and one server runs here.

- **By user, not by IP.** The judges' simulator runs 100 riders from one machine; an IP limit would block all of them together.
- **Generous.** A rider pings every 5 s and polls offers about once a second, well under 600 a minute.
- **Login and register by IP**, 20 a minute, against password guessing.
- **Fails open.** If counting fails, requests go through.
- Trade-off: a fixed window allows a burst at the edge of two minutes. A sliding window is fairer but costs more Redis work per request.

## Performance on the free plan

Render's free instance gets 0.15 CPU. Profiling the full judges' load (100 riders, 300 orders in 2 minutes) with Node's `--cpu-prof` showed:

- The code itself is fast: on a normal machine every endpoint answers in under 10 ms (p95).
- The whole run needed 20.1 s of CPU in 137 s, about 0.147 CPU on average: right at Render's limit, so requests queued.
- The biggest single cost was the JWT library: it turned the secret into a key on every request (first trying it as a public key and failing), and each request was checked twice (rate limit and auth).

Fix: the key is made once, and a verified token is remembered until it expires. Riders send the same token every second, so most checks now cost nothing. Same load: **12.9 s of CPU, 36% less**.

Trade-off of the cache: a token stays valid until it expires, which was already true (no logout list). Only valid tokens are kept, at most 10,000.

Second round, from the same profile:

- Order reads use `.lean()`: plain objects instead of full Mongoose documents.
- Rate limits are counted in memory instead of Redis: one network round trip less per request.
- Render checks `/health/live`, which answers at once. `/health` pings MongoDB and Redis, and under heavy load could take over 2 s; Render then restarted a server that was only busy, which showed up as bursts of 502.
- The database moved next to the server (see README, Deploy): MongoDB in Mumbai and the server in Singapore added a sea crossing to every query, and a transaction makes several.
