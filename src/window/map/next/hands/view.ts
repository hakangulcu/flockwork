// How the window goes along with his hands: near its edge the map moves on under what he holds, and when all goes back into the
// order of the app he does not lose his place.
import type { Spot } from '../../arrange';
import { byHand, pan } from '../wings/camera';
import type { Chat, Model } from '../wings/model';

const NEAR = 48; // px from the edge of the window
const FASTEST = 900; // px a second, at the edge itself

// at: the pointer, in px of the window; wide: as much of it as nothing covers. Says true while the map goes along.
export function along(m: Model, at: Spot, wide: number): boolean {
  if (!m.held) return false;
  const speed = (v: number, size: number) => {
    if (v < -NEAR || v > size + NEAR) return NaN; // it has left the window
    const into = (d: number) => Math.min(1, Math.max(0, 1 - d / NEAR));
    return FASTEST * (into(v) - into(size - v));
  };
  const [x, y] = [speed(at.x, wide), speed(at.y, m.VH)];
  if (!x && !y || Number.isNaN(x + y)) return false;
  pan(m, x * m.dt, y * m.dt);
  return true;
}

// The zoom stays, and the chat nearest to the middle stays where he sees it, while all others go back around it.
export function stay(m: Model, wide: number): void {
  byHand(m);
  const [x, y] = [(wide / 2 - m.tx) / m.k, (m.VH / 2 - m.ty) / m.k];
  const far = (c: Chat) => Math.hypot(c.x - x, c.y - y);
  const [c] = [...m.chats].sort((a, b) => far(a) - far(b));
  m.stays = c ? { id: c.id, x: c.x * m.k + m.tx, y: c.y * m.k + m.ty, look: [m.k, m.tx, m.ty] } : null;
}
// Each frame, after the layout. Until all stand in that order, or he looks elsewhere.
export function stays(m: Model): void {
  const s = m.stays;
  if (!s) return;
  const c = m.byId.get(s.id);
  if (c?.is !== 'chat' || m.held || m.auto || m.aim || m.k !== s.look[0] || m.tx !== s.look[1] || m.ty !== s.look[2]) return void (m.stays = null);
  [m.tx, m.ty] = [s.x - c.x * m.k, s.y - c.y * m.k];
  s.look = [m.k, m.tx, m.ty];
  if (!m.places.size && c.x === c.X && c.y === c.Y) m.stays = null;
}
