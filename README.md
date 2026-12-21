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

## Tests

```bash
npm test
```

The first run downloads a MongoDB binary for the in-memory test database.

## Feature status

| Requirement | Status |
|---|---|
| Project setup, data model, error format, health check | Done |
| M1 Auth and roles | Planned |
| M2 Order state machine, idempotent creation | Planned (unique index done) |
| M3 Rider locations | Planned |
| M4 Dispatch | Planned (offer indexes done) |
| M5 Live tracking and ETA | Planned |
| M6 Payment webhook | Planned (event model done) |
| M7 AI support | Planned |

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 21 Dec | Claude | Architecture discussion; generated the Day 1 setup, models and tests |
