// The points of a route as a short text for a link. Each point says only how far it is from the one before.
export function encodePoints(points) {
  let [lat, lon, up] = [0, 0, 0];
  return points
    .map((p) => {
      const now = [Math.round(p[0] * 1000), Math.round(p[1] * 1000), Math.round(p[2])];
      const step = [now[0] - lat, now[1] - lon, now[2] - up];
      [lat, lon, up] = now;
      return step.map((n) => n.toString(36)).join('.');
    })
    .join('_');
}
