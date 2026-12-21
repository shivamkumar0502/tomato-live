# Architecture

One deployable with separate modules. Built so far: auth, orders, payments, rider locations, eval hooks.

```mermaid
flowchart LR
  Client -->|JWT| API[Express API]
  API --> Mongo[(MongoDB: users, orders, offers, webhook events)]
  API --> Redis[(Redis: latest rider positions)]
  Provider[Payment provider] -->|signed webhook| API
  Sweeper[Sweeper, every 5 s] -->|removes riders silent for 60 s| Redis
```

## Data model

| Collection | Holds | Rule kept by a unique index |
|---|---|---|
| users | All four roles; riders also have `capacity` and `activeOrders` | One account per email |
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
3. A repeated event id breaks a unique index. It gets `200 {"duplicate": true}` and changes nothing.

A wrong amount rolls everything back, so a corrected retry still works. Payment does not accept the order; it only allows the restaurant to. Refunds for a paid order that is cancelled are not modelled.

## How location writes scale

- 100 riders pinging every 5 seconds is 20 writes per second. They go to Redis only, in one round trip each, and never touch MongoDB.
- Each ping overwrites the last one, so memory depends on the number of riders, not the number of pings.
- `GEOSEARCH` returns riders nearest first. A sorted set of last-ping times finds silent riders without scanning everyone.
- The cost: there is no location history, and a Redis restart forgets positions. Riders are back with their next ping, within 5 seconds.
- To grow further, split the two keys by city.
