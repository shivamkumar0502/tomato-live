# Architecture

One deployable with separate modules. Built so far: auth, orders, eval hooks.

```mermaid
flowchart LR
  Client -->|JWT| API[Express API]
  API --> Mongo[(MongoDB: users, orders, offers, webhook events)]
  API --> Redis[(Redis)]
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
