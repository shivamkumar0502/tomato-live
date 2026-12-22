// The API contract as OpenAPI 3.1, served at /openapi.json and shown at /docs.

const id = { type: 'string', pattern: '^[0-9a-f]{24}$', example: '6b2aa94bcd464bc18359f043' };
const point = {
  type: 'object',
  required: ['lat', 'lng'],
  properties: { lat: { type: 'number', example: 12.9716 }, lng: { type: 'number', example: 77.5946 } },
};
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema) => ({ content: { 'application/json': { schema } } });
const body = (schema) => ({ required: true, ...json(schema) });
const pathId = (name, description) => ({ name, in: 'path', required: true, schema: id, description });
const ok = (description, schema) => ({ description, ...(schema && json(schema)) });
const err = (description) => ({ description, ...json(ref('Error')) });

const errors = {
  400: err('Request is not valid. `details` names each wrong field.'),
  401: err('No token, or the token is invalid or expired'),
  403: err('Logged in, but not allowed to do this'),
  404: err('Not found'),
  429: err('Too many requests. See the Retry-After header.'),
};
const pick = (...codes) => Object.fromEntries(codes.map((c) => [c, errors[c]]));

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Tomato Live',
    version: '1.0.0',
    description: [
      'Order dispatch and live tracking backend.',
      '',
      'Log in or use `POST /api/eval/actors`, then press **Authorize** and paste a token.',
      'Every error has the same shape: `{"error": {"code", "message", "details"}}`.',
      'Requests are limited per user: 600 a minute, and 20 a minute per IP for login and register.',
    ].join('\n'),
  },
  servers: [{ url: '/' }],
  tags: [
    { name: 'Auth' }, { name: 'Orders' }, { name: 'Tracking' }, { name: 'Riders' },
    { name: 'Payments' }, { name: 'Support' }, { name: 'Test hooks' }, { name: 'System' },
  ],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'ILLEGAL_TRANSITION' },
              message: { type: 'string', example: 'Order cannot go from PLACED to READY' },
              details: {
                type: 'array',
                items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } },
              },
            },
          },
        },
      },
      Status: { type: 'string', enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] },
      Order: {
        type: 'object',
        properties: {
          id,
          status: ref('Status'),
          total: { type: 'number', example: 240 },
          items: {
            type: 'array',
            items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'integer' }, price: { type: 'number' } } },
          },
          customer_id: id,
          restaurant_id: id,
          rider_id: { oneOf: [id, { type: 'null' }] },
          paid: { type: 'boolean' },
          drop: { oneOf: [point, { type: 'null' }] },
          history: {
            type: 'array',
            items: { type: 'object', properties: { status: ref('Status'), at: { type: 'string', format: 'date-time' } } },
          },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
      Eta: {
        type: 'object',
        properties: {
          phase: { type: 'string', enum: ['WAITING_FOR_RIDER', 'TO_RESTAURANT', 'TO_CUSTOMER', 'DELIVERED', 'CANCELLED'] },
          eta_seconds: { type: ['integer', 'null'] },
          eta_at: { type: ['string', 'null'], format: 'date-time' },
          distance_km: { type: 'number' },
          reason: { type: 'string', description: 'Why there is no estimate, when eta_seconds is null' },
        },
      },
      Delay: {
        type: 'object',
        properties: {
          late: { type: 'boolean' },
          minutes_since_placed: { type: 'integer' },
          promised_minutes: { type: 'integer' },
          reasons: {
            type: 'array',
            items: { type: 'object', properties: { code: { type: 'string', example: 'NO_RIDER_NEARBY' }, detail: { type: 'string' } } },
          },
        },
      },
      Session: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          user: { type: 'object', properties: { id, role: { type: 'string' }, name: { type: 'string' } } },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'], summary: 'Is the server up', security: [],
        responses: { 200: ok('MongoDB and Redis answer'), 503: ok('One of them does not') },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'], summary: 'Create an account', security: [],
        description: 'Admins cannot be created here. A restaurant needs a location.',
        requestBody: body({
          type: 'object',
          required: ['role', 'name', 'email', 'password'],
          properties: {
            role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
            name: { type: 'string' },
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 8 },
            location: point,
            capacity: { type: 'integer', minimum: 1, maximum: 10, description: 'Riders only' },
          },
        }),
        responses: { 201: ok('Created', ref('Session')), 409: err('Email already registered'), ...pick(400, 429) },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'], summary: 'Log in', security: [],
        requestBody: body({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } }),
        responses: { 200: ok('Logged in', ref('Session')), 401: err('Email or password is wrong'), ...pick(400, 429) },
      },
    },
    '/api/auth/me': {
      get: { tags: ['Auth'], summary: 'Who the token belongs to', responses: { 200: ok('The user'), ...pick(401) } },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'], summary: 'Place an order (customer)',
        description: 'Send the same Idempotency-Key again and you get the same order back (200), never a second one. The same key with a different body is 409.',
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', maxLength: 200 } }],
        requestBody: body({
          type: 'object',
          required: ['restaurant_id', 'items'],
          properties: {
            restaurant_id: id,
            items: {
              type: 'array', minItems: 1,
              items: { type: 'object', required: ['name', 'price'], properties: { name: { type: 'string' }, qty: { type: 'integer', default: 1 }, price: { type: 'number' } } },
            },
            drop: point,
          },
        }),
        responses: {
          201: ok('Created', ref('Order')), 200: ok('Same key as before: the existing order', ref('Order')),
          409: err('Key reused with a different body'), ...pick(400, 401, 403, 404, 429),
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'], summary: 'One order', description: 'Only its customer, restaurant, rider, or an admin.',
        parameters: [pathId('id')],
        responses: { 200: ok('The order', ref('Order')), ...pick(401, 403, 404) },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'], summary: 'Move an order to its next status',
        description: [
          'Legal moves: PLACED > ACCEPTED (restaurant, after payment) > READY (restaurant) > PICKED_UP (rider) > DELIVERED (rider).',
          'Cancel: customer or restaurant while PLACED, restaurant while ACCEPTED, admin while READY.',
          'READY starts dispatch.',
        ].join('\n\n'),
        parameters: [pathId('id')],
        requestBody: body({ type: 'object', required: ['status'], properties: { status: ref('Status') } }),
        responses: {
          200: ok('Moved', ref('Order')),
          409: err('ILLEGAL_TRANSITION, PAYMENT_REQUIRED, or changed by someone else at the same moment'),
          ...pick(400, 401, 403, 404),
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Tracking'], summary: 'Live updates (Server-Sent Events)',
        description: [
          'Events: `status` {status, rider_id, at}, `location` {lat, lng, at}, `eta` (see Eta), and `end` when the order is delivered or cancelled. The stream then closes.',
          'Browsers cannot send headers with EventSource, so the token may also be given as `?access_token=`.',
        ].join('\n\n'),
        parameters: [pathId('id'), { name: 'access_token', in: 'query', schema: { type: 'string' } }],
        responses: { 200: { description: 'Stream', content: { 'text/event-stream': {} } }, ...pick(401, 403, 404) },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'], summary: 'Send my position (every 5 s)',
        description: 'Written to Redis only. A rider silent for 60 s goes offline and gets no offers.',
        parameters: [pathId('id', 'Must be your own id')],
        requestBody: body(point),
        responses: { 200: ok('Saved'), ...pick(400, 401, 403) },
      },
    },
    '/api/riders/{id}': {
      get: { tags: ['Riders'], summary: 'Online or not, and where', parameters: [pathId('id')], responses: { 200: ok('Status'), ...pick(401, 403) } },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'], summary: 'Open offers for this rider', parameters: [pathId('id')],
        responses: {
          200: ok('Offers', { type: 'object', properties: { offers: { type: 'array', items: { type: 'object', properties: { offer_id: id, order_id: id } } } } }),
          ...pick(401, 403),
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'], summary: 'Accept an offer (within 30 s)',
        description: 'Exactly one rider can win an order. Accepting the same offer again returns 200 with the same order.',
        parameters: [pathId('id'), pathId('offerId')],
        responses: {
          200: ok('Assigned to you'),
          409: err('OFFER_EXPIRED, OFFER_CANCELLED or ORDER_NOT_AVAILABLE'),
          ...pick(401, 403, 404),
        },
      },
    },
    '/api/riders/nearby': {
      get: {
        tags: ['Riders'], summary: 'Online riders near a point (admin)',
        parameters: ['lat', 'lng', 'radius_km'].map((name) => ({ name, in: 'query', required: name !== 'radius_km', schema: { type: 'number' } })),
        responses: { 200: ok('Nearest first'), ...pick(400, 401, 403) },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'], summary: 'Payment provider events', security: [],
        description: 'Header `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Older than 5 minutes is refused. Each event id is processed once. `amount` may be rupees or paise.',
        parameters: [{ name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } }],
        requestBody: body({
          type: 'object',
          properties: {
            id: { type: 'string' }, type: { type: 'string', example: 'payment.succeeded' },
            data: { type: 'object', properties: { order_id: id, amount: { type: 'number' } } },
          },
        }),
        responses: {
          200: ok('Processed'), 401: err('Signature missing, wrong or too old'),
          409: err('This event was already processed'), 422: err('Amount does not match the order'), ...pick(400, 404),
        },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'], summary: 'Ask about an order (AI)',
        description: 'The AI reads the order only through tools. `status`, `eta` and `delay` always come straight from the database. If the AI is slow, fails or contradicts the data, the answer comes from rules (`answered_by: "rules"`).',
        requestBody: body({ type: 'object', required: ['order_id', 'question'], properties: { order_id: id, question: { type: 'string', maxLength: 500, example: 'Why is my order late?' } } }),
        responses: {
          200: ok('Answer', {
            type: 'object',
            properties: {
              answer: { type: 'string' }, answered_by: { type: 'string', enum: ['ai', 'rules'] },
              tools_used: { type: 'array', items: { type: 'string' } }, status: ref('Status'), eta: ref('Eta'), delay: ref('Delay'),
            },
          }),
          ...pick(400, 401, 403, 404, 429),
        },
      },
    },
    '/api/support/delays': {
      get: { tags: ['Support'], summary: 'Late orders and a count per reason (admin)', responses: { 200: ok('Report'), ...pick(401, 403) } },
    },
    '/api/ops/snapshot': {
      get: {
        tags: ['System'], summary: 'Everything the ops map shows (admin)',
        description: 'Online riders with slots, active orders with ETA and delay, counts per status, and orders with more than one accepted offer (always 0).',
        responses: { 200: ok('Snapshot'), ...pick(401, 403) },
      },
    },
    '/api/eval/actors': {
      post: {
        tags: ['Test hooks'], summary: 'Create test users with tokens', security: [],
        description: 'Only when EVAL_ENABLED=true. Riders start online near `near`.',
        requestBody: body({
          type: 'object',
          properties: {
            riders: { type: 'integer' }, restaurants: { type: 'integer' }, customers: { type: 'integer' },
            near: point, rider_capacity: { type: 'integer', default: 2 },
          },
        }),
        responses: { 201: ok('Users with tokens') },
      },
    },
  },
};
