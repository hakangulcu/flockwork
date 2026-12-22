// Where the map ends in its window. One that is cut or was moved fades out below the sentence and above the tools (values.css): there
// words stand whole or not at all, a card is closed at the edge, and one that is more than half outside goes. No question can be
// answered there. In px of the window, except where it says so.
import { farY } from './beyond';
import { ease, one, type Chat, type Far, type Model } from './model';
import { elsewhere, half, leadCurves, winged } from './paths';

// Above the lower edge: the last word, where a card is closed, the last middle of one that is still there. Below the sentence: where
// the band ends, the first word, the last middle, where a card is closed.
const [WORDS, SHUT, MIDDLE] = [90, 86, 92];
const [BAND, FIRST, HIGHEST, OPENS] = [20, 16, 14, 22];
const FADE = 26; // px over which the lower band begins
const SIDE = 6; // px at the left and the right where a card is closed
const LAST = 20; // px between the left edge and him

export const isCut = (m: Model): boolean => m.cut && !m.all;
export const isLoose = (m: Model): boolean => !m.auto || isCut(m);
export const closes = (m: Model): boolean => m.auto && isCut(m); // at rest as the app shows it: by hand he sees that it goes on
const floor = (m: Model): number => (isLoose(m) ? m.VH - WORDS : Infinity);
export const isSeen = (m: Model, x: number, y: number): boolean => x > 0 && x < m.VW && y > m.top.bottom && y < (isLoose(m) ? m.VH - MIDDLE + FADE : m.VH); // a point, at least a little of it

// Whether words that belong together stand there: y0 their upper edge, y1 the line they stand on.
export const stands = (m: Model, y0: number, y1: number): boolean => y1 <= floor(m) && (!isCut(m) || y0 >= m.top.bottom + FIRST);

export type Edge = 'above' | 'below' | 'left' | 'right';
interface Body {
  x: number; // on the map
  y: number;
  h: number;
}
// Beyond which edge it lies, more than half of it. On a map that is cut also when its name would not stand there, or sideways a word of it.
function beyondEdge(m: Model, { x, y, h }: Body, name: number): Edge | null {
  if (!isLoose(m)) return null;
  const [mid, X, H] = [y * m.k + m.ty, x * m.k + m.tx, half(m) * m.k];
  const line = mid - (h / 2) * m.k + name * m.k; // that its name stands on
  if (mid > m.VH - MIDDLE || (closes(m) && line > m.VH - WORDS)) return 'below';
  const head = isCut(m) || X - H < m.top.right + 16 ? m.top.bottom : -HIGHEST;
  if (mid < head + HIGHEST || (closes(m) && line - 18 * m.k < head + FIRST)) return 'above';
  const over = closes(m) ? (one(m, 'card-pad') - 4) * m.k - H : 0;
  return X + over < 0 ? 'left' : X - over > m.VW ? 'right' : null;
}
// name: how far below its upper edge the line stands that its name is on, as paint.ts draws it.
const edgeOf = (m: Model, c: Chat): Edge | null => beyondEdge(m, { x: c.x, y: c.y, h: c.h ?? 0 }, 39 + 24 * m.Z);
const farEdge = (m: Model, f: Far): Edge | null => beyondEdge(m, { x: f.here.x, y: farY(f), h: f.h }, 47 * m.Z);
export const farOut = (m: Model, f: Far): boolean => closes(m) && farEdge(m, f) !== null;

// At rest nobody stands there with a piece of his card.
export function ends(m: Model): void {
  for (const c of m.chats) ease(m, c, 'inside', closes(m) && edgeOf(m, c) ? 0 : 1, 13);
}
// What is drawn of a card, on the map.
export function closed(m: Model, c: Chat): [x0: number, y0: number, x1: number, y1: number] {
  const [H, h] = [half(m), c.h! / 2];
  const all: [number, number, number, number] = [c.x - H, c.y - h, c.x + H, c.y + h];
  if (!closes(m)) return all;
  const [x, y] = [(v: number) => (v - m.tx) / m.k, (v: number) => (v - m.ty) / m.k];
  const [x0, y0] = [Math.max(all[0], x(SIDE)), Math.max(all[1], y(m.top.bottom + OPENS))];
  return [x0, y0, Math.max(x0, Math.min(all[2], x(m.VW - SIDE))), Math.max(y0, Math.min(all[3], y(m.VH - SHUT)))];
}

// The chats that lie outside the window, in one word for each direction, most of them first.
export function outside(m: Model): { edge: Edge; n: number }[] {
  const out = new Map<Edge, number>();
  const all = [...m.chats.filter((c) => c.vis > 0.5).map((c) => edgeOf(m, c)), ...m.far.map((f) => farEdge(m, f))];
  for (const e of all) if (e) out.set(e, (out.get(e) ?? 0) + 1);
  return [...out].map(([edge, n]) => ({ edge, n })).sort((a, b) => b.n - a.n);
}
// Which chats these are, as they stand on the map.
export const those = (m: Model, edge: Edge): { x0: number; y0: number; x1: number; y1: number }[] => [
  ...m.chats.filter((c) => edgeOf(m, c) === edge).map((c) => ({ x0: c.x - c.ext.L, y0: c.y - c.h! / 2, x1: c.x + c.ext.R, y1: c.y + c.h! / 2 })),
  ...m.far.filter((f) => farEdge(m, f) === edge).map((f) => ({ x0: f.here.x - half(m), y0: farY(f) - f.h / 2, x1: f.here.x + half(m), y1: farY(f) + f.h / 2 })),
];

// Whether all of a question stands where he can read and press it: not under a band, not beside the window, not under the open side.
export function isClear(m: Model, x0: number, y0: number, x1: number, y1: number, covered: number): boolean {
  const roof = isLoose(m) && (isCut(m) || x0 < m.top.right + 90) ? m.top.bottom + BAND : 0;
  return x0 >= 0 && x1 <= m.VW - covered && y0 >= roof && y1 <= m.VH - (isLoose(m) ? MIDDLE : 0);
}

/* ---------- him ---------- */

export interface Seat {
  x: number; // on the map
  y: number;
  on: Chat | null; // whose line he stands on at the edge; null: he stands where he belongs
}
// Whether all of him stands clear of the sentence and the tools, on a map that is cut.
export const isSeated = (m: Model, { y }: Seat): boolean => {
  const [Y, R] = [y * m.k + m.ty, Math.max(one(m, 'him-r') * m.k, 17)];
  return !closes(m) || (Y - R >= m.top.bottom + BAND && Y + R <= m.VH - WORDS);
};
// Where he is drawn. When his place lies beyond the left edge he slides to that edge, on the line of the one in the middle, or else of
// the next one of his column where no card stands in his way. His place itself stays. Null: there is no such line.
export function seat(m: Model): Seat | null {
  const R = Math.max(one(m, 'him-r') * m.k, 17);
  const at = LAST + R;
  const own: Seat = { x: m.him.x, y: m.him.y, on: null };
  if (own.x * m.k + m.tx >= at - 0.5 || !m.roots.length) return own;
  const [X, Y] = [(v: number) => v * m.k + m.tx, (v: number) => v * m.k + m.ty];
  const cards = m.chats.filter((c) => c.inside > 0.5 && c.vis > 0.3).map((c) => closed(m, c));
  const free = (y: number) => y - R >= m.top.bottom + BAND && y + R <= m.VH - WORDS && !cards.some(([x0, y0, x1, y1]) => X(x0) < at + R + 10 && X(x1) > 0 && Y(y0) < y + R + 4 && Y(y1) > y - R - 4);
  // Its line comes from the left at its own height.
  const comes = (c: Chat) => {
    const s = leadCurves(m, c).at(-1)!;
    return Math.abs(s[1] - c.y) < 1 && Math.abs(s[7] - c.y) < 1;
  };
  const row = m.roots.filter((c) => !elsewhere(c) && c.vis > 0.5 && c.inside > 0.5 && X(c.x - (winged(m, c, 'L') ? c.bow.L + 20 : half(m))) > at + R + 30 && free(Y(c.y)) && comes(c));
  const mid = m.byId.get(m.mid?.id ?? '');
  const near = mid?.is === 'chat' && Y(mid.y) > 0 && Y(mid.y) < m.VH ? Y(mid.y) : m.VH / 2;
  const [on] = row.sort((a, b) => Math.abs(Y(a.y) - near) - Math.abs(Y(b.y) - near));
  return on ? { x: (at - m.tx) / m.k, y: on.y, on } : null;
}
