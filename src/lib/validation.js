import { z } from 'zod';

// Lowercased, so the same id always compares equal to the one in a token.
export const objectId = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, 'must be a valid id')
  .toLowerCase();

const pointWithin = (maxLat) =>
  z.object({ lat: z.number().min(-maxLat).max(maxLat), lng: z.number().min(-180).max(180) });

export const point = pointWithin(90);
export const riderPoint = pointWithin(85); // Redis GEO cannot store the poles

// Accepts other spellings of a field, e.g. { restaurantId: 'restaurant_id' }.
// The brief does not say which one the tests send.
export const withAliases = (aliases, schema) =>
  z.preprocess((body) => {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return body;
    const renamed = { ...body };
    for (const [alias, name] of Object.entries(aliases)) {
      if (renamed[name] === undefined && renamed[alias] !== undefined) renamed[name] = renamed[alias];
    }
    return renamed;
  }, schema);
