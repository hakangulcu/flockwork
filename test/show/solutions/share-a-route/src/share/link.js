import { decodePoints } from './decode.js';
import { encodePoints } from './encode.js';

const START = 'mosstrail://route';

// The whole route stands in the link: nothing of it lies on a server.
export const linkOf = ({ name, points }) => `${START}?name=${encodeURIComponent(name)}&way=${encodePoints(points)}`;

// Null when the link is broken.
export function routeOfLink(link) {
  if (!link.startsWith(`${START}?`)) return null;
  const parts = new URLSearchParams(link.slice(START.length + 1));
  const points = decodePoints(parts.get('way') ?? '');
  return points && { name: parts.get('name') ?? 'A route', points };
}
