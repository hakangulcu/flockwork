// Reads what encode.js wrote. Null when the text is not whole, so that a broken link opens no wrong route.
export function decodePoints(text) {
  let [lat, lon, up] = [0, 0, 0];
  const points = [];
  for (const step of text.split('_')) {
    const [north, east, rise] = step.split('.').map((n) => parseInt(n, 36));
    if (![north, east, rise].every(Number.isInteger)) return null;
    [lat, lon, up] = [lat + north, lon + east, up + rise];
    points.push([lat / 1000, lon / 1000, up]);
  }
  return points;
}
