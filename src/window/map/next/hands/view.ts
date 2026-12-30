// How the window goes along with his hands: near its edge the map moves on under what he holds, and when all goes back into the
// order of the app he does not lose his place.
import type { Spot } from '../../arrange';
import { anew, byHand, forHim } from '../wings/camera';
import { edgeOf, isCut, low, rests, roof } from '../wings/edge';
import { isOn, onIsle } from '../wings/focus';
import { isleBy } from '../wings/free';
import type { Chat, Model } from '../wings/model';
import { half } from '../wings/paths';
import { hasName } from '../wings/steps';
import { askers } from '../wings/world';
import { lift } from './places';

const NEAR = 48; // px from the edge of the window
const EDGE = 24; // px that what has to be whole stands inside the edge
const TOOLS = 68; // px at the lower edge: the map fades out above its tools
const FASTEST = 900; // px a second, at the edge itself and outside it

// He moves a card and not the map: while he holds it he sees all that goes on beyond the edges, and after it the map ends there as before.
// So far away that no card has its name it is always the map that he moves.
export function grab(m: Model, id: string): void {
  const c = m.byId.get(id);
  const name = isleBy(m, id);
  const isAway = c?.is === 'chat' ? !isOn(m, c) : !!name && (onIsle(m) ?? name) !== name; // a small card stands for it, or for its task
  const held = isAway || (c?.is === 'chat' && !hasName(m, c.h!)) ? null : lift(m, id);
  if (!held) return;
  const rest = rests(m);
  byHand(m);
  m.held = { ...held, rest }; // until he moves the map (byHand)
}
export function release(m: Model): void {
  const rest = m.held?.rest;
  m.held = null;
  if (rest) m.chosen = true;
}

// at: the pointer, in px of the window; wide: as much of it as nothing covers. Says true while the map goes along. It ends when the
// outermost of the other cards stands NEAR inside that edge: farther out there is nothing to carry it to.
export function along(m: Model, at: Spot, wide: number): boolean {
  if (!m.held) return false;
  const others = m.chats.filter((c) => isOn(m, c) && !m.held!.all.some(([h]) => h === c));
  if (!others.length) return false;
  const go = (v: number, size: number, way: number, lo: number, hi: number) => {
    const into = (d: number) => Math.min(1, Math.max(0, 1 - d / NEAR));
    const by = FASTEST * (into(v) - into(size - v)) * m.dt;
    return by > 0 ? Math.min(by, Math.max(0, NEAR - lo * m.k - way)) : Math.max(by, Math.min(0, size - NEAR - hi * m.k - way));
  };
  const [H, xs, ys] = [half(m), others.map((c) => c.x), (d: number) => others.map((c) => c.y + (d * c.h!) / 2)];
  const [x, y] = [go(at.x, wide, m.tx, Math.min(...xs) - H, Math.max(...xs) + H), go(at.y, m.VH, m.ty, Math.min(...ys(-1)), Math.max(...ys(1)))];
  if (!x && !y) return false;
  [m.tx, m.ty] = [m.tx + x, m.ty + y];
  return true;
}

// How far something has to move to stand whole in the window, clear of the sentence at the top left and of the tools. What is
// larger than the window stays.
function into(m: Model, x0: number, y0: number, x1: number, y1: number, wide: number): Spot {
  const by = (lo: number, hi: number, from: number, to: number) => (hi - lo > to - from - 2 * EDGE ? 0 : lo < from + EDGE ? from + EDGE - lo : Math.min(0, to - EDGE - hi));
  const x = by(x0, x1, 0, wide);
  return { x, y: by(y0, y1, roof(m, x0 + x), low(m) - TOOLS) };
}

// The card that he let go may have gone down behind another one: then the map moves until it stands whole, and else not. So it does for the
// first one in sight who asks: a card that is cut has no buttons, and the others that made room moved it. Both, or else only his.
export function whole(m: Model, id: string, wide: number): void {
  const c = m.byId.get(id);
  if (c?.is !== 'chat' || m.all) return;
  const box = (...all: Chat[]) => {
    const [xs, y0, y1] = [all.map((q) => q.X), all.map((q) => q.Y - q.h! / 2), all.map((q) => q.Y + q.h! / 2)];
    return [(Math.min(...xs) - half(m)) * m.k + m.tx, Math.min(...y0) * m.k + m.ty, (Math.max(...xs) + half(m)) * m.k + m.tx, Math.max(...y1) * m.k + m.ty] as const;
  };
  const first = askers(m).find((q) => isOn(m, q) && edgeOf(m, { ...q, x: q.X, y: q.Y }) === null); // where they come to stand
  const both = first && first !== c ? box(c, first) : null;
  const fits = both && both[2] - both[0] <= wide - 2 * EDGE && both[3] - both[1] <= low(m) - TOOLS - roof(m, both[0]) - 2 * EDGE;
  const by = into(m, ...(fits ? both : box(c)), wide);
  if (!by.x && !by.y) return;
  m.aim = [m.k, m.tx + by.x, m.ty + by.y];
  m.brings = new Map(askers(m).map((q) => [q.id, null]));
}

// The zoom stays, and the chat nearest to the middle stays where he sees it, while all others go back around it.
export function stay(m: Model, wide: number): void {
  if (m.all) return; // there all of it is in the window
  forHim(m);
  const [x, y] = [(wide / 2 - m.tx) / m.k, (m.VH / 2 - m.ty) / m.k];
  const far = (c: Chat) => Math.hypot(c.x - x, c.y - y);
  const [c] = m.chats.filter((q) => isOn(m, q)).sort((a, b) => far(a) - far(b));
  m.stays = c ? { id: c.id, x: c.x * m.k + m.tx, y: c.y * m.k + m.ty, more: null, wide, look: [m.k, m.tx, m.ty] } : null;
}
// All agents with their names, or only those with news. The size stays: a map that is cut stays cut, and on another one the chat in the
// middle keeps its place.
export function moreNames(m: Model, wide: number): void {
  m.names = !m.names;
  anew(m);
  if (m.auto && isCut(m)) return;
  stay(m, wide);
  if (m.stays) m.stays.more = { x: 0, y: 0 };
}
// Is that chat in a group, then he looked at the group: how much farther the map goes so that its name and all its cards stand in
// the window. Of a group that is higher than the window only the chat keeps its place.
function toGroup(m: Model, c: Chat, x: number, y: number, wide: number): Spot {
  const g = m.bunches.find((b) => b.all.includes(c.id));
  if (!g) return { x: 0, y: 0 };
  const its = m.chats.filter((q) => g.all.includes(q.id));
  const [sx, sy] = [(v: number) => x + (v - c.X) * m.k, (v: number) => y + (v - c.Y) * m.k];
  const [top, end] = [sy(Math.min(...its.map((q) => q.Y - q.h! / 2), ...g.chats.map((q) => q.Y - q.U)) - m.head), sy(Math.max(...its.map((q) => q.Y + q.h! / 2)))];
  if (end - top > low(m) - TOOLS - 2 * EDGE) return { x: 0, y: 0 };
  return into(m, sx(Math.min(...its.map((q) => q.X)) - half(m)), top, sx(Math.max(...its.map((q) => q.X)) + half(m)), end, wide);
}
// Each frame, after the layout. Until all stand in that order, or he looks elsewhere.
export function stays(m: Model): void {
  const s = m.stays;
  if (!s) return;
  const c = m.byId.get(s.id);
  if (c?.is !== 'chat' || m.held || m.auto || m.aim || m.k !== s.look[0] || m.tx !== s.look[1] || m.ty !== s.look[2]) return void (m.stays = null);
  if (!m.places.size) s.more ??= toGroup(m, c, s.x, s.y, s.wide);
  if (s.more) {
    const by = m.alive ? 1 - Math.exp(-7 * m.dt) : 1;
    for (const k of ['x', 'y'] as const) {
      const step = Math.abs(s.more[k]) < 0.4 ? s.more[k] : s.more[k] * by;
      s[k] += step;
      s.more[k] -= step;
    }
    if (s.more.x || s.more.y) m.moving = true;
  }
  [m.tx, m.ty] = [s.x - c.x * m.k, s.y - c.y * m.k];
  s.look = [m.k, m.tx, m.ty];
  if (s.more && !s.more.x && !s.more.y && c.x === c.X && c.y === c.Y) m.stays = null;
}
