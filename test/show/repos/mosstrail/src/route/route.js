// The way of a trail, or a part of it: from its point number `start` to its point number `end`.
export function routeOf(trail, start = 0, end = trail.points.length - 1) {
  return { name: trail.name, points: trail.points.slice(start, end + 1) };
}

const RADIUS_KM = 6371;
const rad = (degrees) => (degrees * Math.PI) / 180;

export function kmBetween([lat1, lon1], [lat2, lon2]) {
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * RADIUS_KM * Math.asin(Math.sqrt(h));
}

export const lengthOf = ({ points }) => points.slice(1).reduce((km, p, i) => km + kmBetween(points[i], p), 0);

// Only the metres up: down is free.
export const climbOf = ({ points }) => points.slice(1).reduce((m, p, i) => m + Math.max(0, p[2] - points[i][2]), 0);
