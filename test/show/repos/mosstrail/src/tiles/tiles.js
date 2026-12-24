// The map is made of square pictures. A tile has the name zoom/x/y, as on every web map.
export function tileOf([lat, lon], zoom) {
  const n = 2 ** zoom;
  const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  return `${zoom}/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(y * n)}`;
}

// All tiles that the points of a route lie on, each once.
export const tilesOf = ({ points }, zoom = 14) => [...new Set(points.map((p) => tileOf(p, zoom)))];
