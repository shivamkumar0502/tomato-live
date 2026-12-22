// A simple, explainable estimate. Pure function, so it is easy to test.
//
// Assumptions, written down so they can be argued with:
// - Roads are about 1.3 times longer than a straight line in a city.
// - A rider averages 20 km/h in traffic.
// - Food is ready when the rider arrives (the order is READY before anyone is asked).
export const ROAD_FACTOR = 1.3;
export const SPEED_KMH = 20;

const EARTH_RADIUS_KM = 6371;
const toRad = (deg) => (deg * Math.PI) / 180;

// Straight-line distance between two points on the earth (haversine formula).
export function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

const hasPoint = (p) => p != null && p.lat != null && p.lng != null;
const round = (n, places) => Number(n.toFixed(places));

// Answers "when will my food arrive?" for one moment in time.
// When there is no honest number, eta_seconds is null and `reason` says why.
export function estimateEta({ status, riderId, rider, pickup, drop, now = Date.now() }) {
  if (status === 'DELIVERED') return { phase: 'DELIVERED', eta_seconds: 0, eta_at: null, distance_km: 0 };
  if (status === 'CANCELLED') return { phase: 'CANCELLED', eta_seconds: null, eta_at: null, reason: 'ORDER_CANCELLED' };
  if (!riderId) return { phase: 'WAITING_FOR_RIDER', eta_seconds: null, eta_at: null, reason: 'NO_RIDER_YET' };

  const phase = status === 'PICKED_UP' ? 'TO_CUSTOMER' : 'TO_RESTAURANT';
  if (!hasPoint(rider)) return { phase, eta_seconds: null, eta_at: null, reason: 'RIDER_LOCATION_UNKNOWN' };
  if (!hasPoint(drop)) return { phase, eta_seconds: null, eta_at: null, reason: 'NO_DROP_LOCATION' };

  // Before pickup the trip has two legs: rider -> restaurant -> customer.
  const straight =
    phase === 'TO_CUSTOMER' || !hasPoint(pickup)
      ? distanceKm(rider, drop)
      : distanceKm(rider, pickup) + distanceKm(pickup, drop);
  const km = straight * ROAD_FACTOR;
  const seconds = Math.round((km / SPEED_KMH) * 3600);
  return { phase, eta_seconds: seconds, eta_at: new Date(now + seconds * 1000), distance_km: round(km, 2) };
}
