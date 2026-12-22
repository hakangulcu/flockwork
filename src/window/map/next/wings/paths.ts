// The curves of the map: from a chat to its agents, from him to the leads and on to those they lead, between two that talk.
import { calm, clamp, lerp, talkOf, wide, type Agent, type Chat, type Model, type Trip } from './model';

export type Curve = [number, number, number, number, number, number, number, number]; // of Bézier: from, two hands, to
export const at = (p: Curve, u: number): [number, number] => {
  const v = 1 - u;
  const [a, b, c, d] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
};
const back = (s: Curve): Curve => [s[6], s[7], s[4], s[5], s[2], s[3], s[0], s[1]];
export const reversed = (l: readonly Curve[]): Curve[] => l.map(back).reverse();
export function part(s: Curve, u: number): Curve {
  const p = (i: number, j: number) => lerp(s[i]!, s[j]!, u);
  const [ax, ay, bx, by, cx, cy] = [p(0, 2), p(1, 3), p(2, 4), p(3, 5), p(4, 6), p(5, 7)];
  const [dx, dy, ex, ey] = [lerp(ax, bx, u), lerp(ay, by, u), lerp(bx, cx, u), lerp(by, cy, u)];
  return [s[0], s[1], ax, ay, dx, dy, lerp(dx, ex, u), lerp(dy, ey, u)];
}

export const half = (m: Model): number => wide(m, 'card-w') / 2;
export const winged = (m: Model, c: Chat, side: 'L' | 'R'): boolean => c.ext[side] > half(m) + 5;

export function agentCurve(m: Model, a: Agent): Curve {
  if (a.up && a.chat.open > 0.5 && !calm(m, a.chat)) return [a.up.x, a.up.y, a.up.x + 2 * a.sg, lerp(a.up.y, a.y, 0.8), lerp(a.up.x, a.x, 0.2), a.y, a.x, a.y];
  const c = a.chat;
  const h = c.h ?? 0;
  const [x0, y0] = [c.x + lerp(half(m), a.sg * half(m), c.open), c.y + clamp((a.y - c.y) * 0.12, -h * 0.36, h * 0.36)];
  const d = a.x - x0;
  return [x0, y0, x0 + d * 0.62, y0, a.x - d * 0.55, a.y, a.x, a.y];
}

// A straight trunk and a bend. early: it bends at the start, so that words can stand on the level of the chat.
function fork(m: Model, px: number, py: number, c: Chat, early: boolean): Curve[] {
  const cl = c.x - half(m);
  const straight = (x0: number, y: number, x1: number): Curve => [x0, y, lerp(x0, x1, 0.33), y, lerp(x0, x1, 0.67), y, x1, y];
  if (Math.abs(c.y - py) < 1) return [straight(px, py, cl)];
  if (early) {
    const q = px + Math.min(wide(m, 'fork'), (cl - px) * 0.85);
    return [[px, py, (px + q) / 2, py, (px + q) / 2, c.y, q, c.y], straight(q, c.y, cl)];
  }
  const f = cl - Math.min(wide(m, 'fork'), (cl - px) * 0.8);
  return [straight(px, py, f), [f, py, (f + cl) / 2, py, (f + cl) / 2, c.y, cl, c.y]];
}
// From him to several chats goes one trunk along all of them, with a branch to each.
function trunk(m: Model, c: Chat): Curve[] {
  const [px, py] = [m.him.x + m.v['him-r'][0]!, m.him.y];
  const line = (x0: number, y0: number, x1: number, y1: number): Curve => [x0, y0, lerp(x0, x1, 0.33), lerp(y0, y1, 0.33), lerp(x0, x1, 0.67), lerp(y0, y1, 0.67), x1, y1];
  const cl = c.x - half(m);
  if (Math.abs(c.y - py) < 1) return [line(px, py, cl, py)];
  const t = px + Math.min(44, (cl - px) / 3);
  const r = Math.min(22, Math.abs(c.y - py) / 2, t - px);
  const s = c.y > py ? 1 : -1;
  return [line(px, py, t - r, py), [t - r, py, t - r / 2, py, t, py + (s * r) / 2, t, py + s * r], line(t, py + s * r, t, c.y - s * r), [t, c.y - s * r, t, c.y - (s * r) / 2, t + r / 2, c.y, t + r, c.y], line(t + r, c.y, cl, c.y)];
}
export const leadCurves = (m: Model, c: Chat): Curve[] => (c.parent ? fork(m, c.parent.x + half(m), c.parent.y, c, false) : m.roots.length > 3 ? trunk(m, c) : fork(m, m.him.x + m.v['him-r'][0]!, m.him.y, c, true));

export function talkCurves(m: Model, a: Chat, b: Chat): Curve[] {
  if (a.parent === b) return reversed(leadCurves(m, a));
  if (b.parent === a) return leadCurves(m, b);
  const H = half(m);
  const row = a.parent === b.parent ? (a.parent ? a.parent.kids : m.roots) : [];
  const apart = Math.abs(row.indexOf(a) - row.indexOf(b));
  if (row.length && apart === 1) {
    const d = b.y > a.y ? 1 : -1;
    const x = a.x - H + 34;
    const [y0, y1] = [a.y + (d * (a.h ?? 0)) / 2, b.y - (d * (b.h ?? 0)) / 2];
    return [[x, y0, x, lerp(y0, y1, 0.33), x, lerp(y0, y1, 0.67), x, y1]];
  }
  if (Math.abs(a.x - b.x) < 40) {
    const s = winged(m, a, 'R') || winged(m, b, 'R') ? -1 : 1;
    const [x0, x1, q] = [a.x + s * H, b.x + s * H, 60 + apart * 16];
    return [[x0, a.y + 20, x0 + s * q, a.y + 20, x1 + s * q, b.y - 20, x1, b.y - 20]];
  }
  const s = b.x > a.x ? 1 : -1;
  const [x0, x1] = [a.x + s * H, b.x - s * H];
  return [[x0, a.y, lerp(x0, x1, 0.5), a.y, lerp(x0, x1, 0.5), b.y, x1, b.y]];
}

// The way of what is on its way.
export function tripCurves(m: Model, p: Trip['path']): Curve[] {
  if ('result' in p) return [back(agentCurve(m, p.result)), ...(p.result.up && !calm(m, p.result.chat) ? [back(agentCurve(m, p.result.up))] : [])];
  if ('order' in p) return leadCurves(m, p.order);
  if ('back' in p) return reversed(leadCurves(m, p.back));
  const t = talkOf(m, p.from, p.to);
  const l = t ? talkCurves(m, t.a, t.b) : talkCurves(m, p.from, p.to);
  return !t || t.a === p.from ? l : reversed(l);
}
