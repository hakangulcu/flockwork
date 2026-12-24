const rad = (degrees) => (degrees * Math.PI) / 180;
const deg = (radians) => (radians * 180) / Math.PI;

// Where something stands. hour: the star time of the place, 0 to 24. Height and direction in degrees: north is 0, east 90.
export function placeOf({ ra, dec }, lat, hour) {
  const turn = rad((hour - ra) * 15);
  const height = Math.asin(Math.sin(rad(dec)) * Math.sin(rad(lat)) + Math.cos(rad(dec)) * Math.cos(rad(lat)) * Math.cos(turn));
  const direction = Math.atan2(-Math.sin(turn) * Math.cos(rad(dec)), Math.sin(rad(dec)) * Math.cos(rad(lat)) - Math.cos(rad(dec)) * Math.cos(turn) * Math.sin(rad(lat)));
  return { height: deg(height), direction: (deg(direction) + 360) % 360 };
}
