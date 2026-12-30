// Where the map ends in its window. One that is cut or was moved fades out below the sentence and above the tools (values.css): there
// words stand whole or not at all, a card is closed at the edge, and one that is more than half outside goes. No question can be
// answered there. In px of the window, except where it says so.
import { ENDED } from '../../../counts';
import { farY } from './beyond';
import { TABS, isOn, isThere } from './focus';
import { ease, one, type Card, type Chat, type Far, type Look, type Model, type Shut } from './model';
import { elsewhere, forkX, half, leadCurves, moved, winged } from './paths';
import { CLOSE } from './steps';
import { farAt, firstOf, wrap } from './text';
import { UP, groundOf, trackAt, type Track } from './tracks';
import { askers, badOnes, brokenOnes, endedOnes, plural, wantHim } from './world';

// Above the lower edge: the last word, where a card is closed, the last middle of one that is still there. Below the sentence: where
// the band ends, the first word, the last middle, where a card is closed.
const [WORDS, SHUT, MIDDLE] = [90, 86, 92];
const [BAND, FIRST, HIGHEST, OPENS] = [20, 16, 14, 22];
// In a card at rest: how far below the sentence its first word begins, how far above the lower edge its last one stands.
const [BEGINS, ENDS] = [34, 100];
const FADE = 26; // px over which the lower band begins
export const SIDE = 6; // px at the left and the right where a card is closed
const LAST = 20; // px between the left edge and him
const TWO_ROWS = 66; // px: so much of the lower band the tools have
const STANDS = 1; // px a second: slower than this a card stands

// Where the map ends below. Two rows of tools stand in the lower band; a third one takes its height from the map.
export const low = (m: Model): number => m.VH - m.foot;
// high: of all rows of tools, in px. It gets less only when he looks elsewhere: with less room a word of theirs can go, and with more it
// would come back, again and again. Says true when the map has another height.
export function toolsAre(m: Model, high: number): boolean {
  const foot = Math.max(0, high - TWO_ROWS);
  const at = [m.VW, m.VH, m.side, m.k, m.tx, m.ty].join();
  if (foot === m.foot || (foot < m.foot && at === m.footAt)) return false;
  [m.foot, m.footAt] = [foot, at];
  return true;
}

export const isCut = (m: Model): boolean => (m.all ? m.all.over : m.cut);
export const isLoose = (m: Model): boolean => !m.auto || isCut(m) || m.short;
export const rests = (m: Model): boolean => m.auto || m.chosen;
export const closes = (m: Model): boolean => !m.isles && rests(m) && (isCut(m) || m.short); // at rest as the app shows it: by hand he sees that it goes on
export const rightOf = (m: Model): number => m.VW - m.side; // the side counts as outside
// Whether the band at the top lies over what begins at x0: over the whole width of a map that is cut, else beside the sentence.
const row = (m: Model): number => (m.isles ? TABS : 0); // there the tabs lie over it
const isUnder = (m: Model, x0: number): boolean => isCut(m) || x0 < m.top.right + 90;
export const isTopped = (m: Model, c: { x: number }): boolean => isUnder(m, (c.x - half(m)) * m.k + m.tx);
function isShort(m: Model): boolean {
  if (m.isles || !rests(m) || isCut(m) || (m.auto && !m.side)) return false;
  const goesOut = (c: { x: number }, y0: number, y1: number, [begins, ends]: readonly [number, number] = [OPENS, SHUT]) => {
    const [x, H, top, end] = [c.x * m.k + m.tx, half(m) * m.k, y0 * m.k + m.ty, y1 * m.k + m.ty];
    if (x - H < -0.5 || x + H > rightOf(m) + 0.5) return true;
    return !m.auto && (end > low(m) - ends + 0.5 || (top < m.top.bottom + begins - 0.5 && isTopped(m, c)));
  };
  return m.chats.some((c) => c.vis >= 0.5 && goesOut(c, c.y - c.h! / 2, c.y + c.h! / 2)) || m.jobs.some((t) => t.vis >= 0.5 && goesOut(t, ...lettersOf(m, t), JOB_STANDS));
}
const floor = (m: Model): number => (isLoose(m) ? low(m) - WORDS : Infinity);
export const isSeen = (m: Model, x: number, y: number): boolean => x > 0 && x < rightOf(m) && y > (isUnder(m, x) ? m.top.bottom : 0) && y < (isLoose(m) ? low(m) - MIDDLE + FADE : m.VH); // a point, at least a little of it

// Whether words that belong together stand there: y0 their upper edge, y1 the line they stand on.
// card: they stand on it.
export const stands = (m: Model, y0: number, y1: number, card: Chat | null = null): boolean =>
  card && closes(m) ? y1 <= low(m) - ENDS && y0 >= (isTopped(m, card) ? m.top.bottom : -HIGHEST) + BEGINS : y1 <= floor(m) && (!isCut(m) || y0 >= m.top.bottom + FIRST);

export type Edge = 'above' | 'below' | 'left' | 'right';
interface Body {
  x: number; // on the map
  y: number;
  h: number;
}
// Beyond which edge it lies, more than half of it. On a map that is cut also when its name would not stand there, or sideways a word of it.
// pad: px between its side and its words. stands: how far these stay from the head and from the lower edge. closed: it stands whole or not at all.
function beyondEdge(m: Model, { x, y, h }: Body, first: number, last: number, pad = one(m, 'card-pad'), stands = [BEGINS, ENDS] as const, closed = closes(m)): Edge | null {
  if (!isLoose(m)) return null;
  const [mid, X, H] = [y * m.k + m.ty, x * m.k + m.tx, half(m) * m.k];
  const top = mid - (h / 2) * m.k;
  if (mid > low(m) - MIDDLE || (closed && top + last * m.k > low(m) - stands[1])) return 'below';
  const head = (closes(m) ? isUnder(m, X - H) : isCut(m) || X - H < m.top.right + 16) ? m.top.bottom : row(m) - HIGHEST;
  if (mid < head + HIGHEST || (closed && top + first * m.k < head + stands[0])) return 'above';
  const over = closed ? (pad - 4) * m.k - H : 0;
  return X + over < 0 ? 'left' : X - over > rightOf(m) ? 'right' : null;
}
// first, last: how far below its upper edge its name begins, and the last line of it stands, as paint.ts draws them.
export function edgeOf(m: Model, c: Chat): Edge | null {
  return beyondEdge(m, { x: c.x, y: c.y, h: c.h ?? 0 }, 39 + 10 * m.Z, 39 + 24 * m.Z * Math.max(1, c.t?.name.length ?? 1));
}
// A job stands there whole, or it is counted. It has no edge, so it may come nearer than a card. The one that is open always stands there.
const JOB_STANDS = [20, 90] as const;
const lettersOf = (m: Model, t: Track): [y0: number, y1: number] => [t.y - (UP - 12) * m.Z, t.y + (t.now ? 48 : 25) * m.Z];
export function trackEdge(m: Model, t: Track): Edge | null {
  const [, y0, , y1] = groundOf(m, t);
  const [first, last] = lettersOf(m, t);
  return beyondEdge(m, { x: t.x, y: (y0 + y1) / 2, h: y1 - y0 }, first - y0, last - y0, 10, JOB_STANDS, closes(m) && trackAt(m, m.sel) !== t);
}
const farEdge = (m: Model, f: Far): Edge | null => (closes(m) ? edgeOf(m, f.here) : null) ?? beyondEdge(m, { x: f.here.x, y: farY(f), h: f.h }, (BEGINS - OPENS) / m.k, 47 * m.Z); // with its chat, and all of it or nothing
export const farOut = (m: Model, f: Far): boolean => closes(m) && farEdge(m, f) !== null;

// At rest nobody stands there with a piece of his card.
export function ends(m: Model): void {
  m.short = isShort(m);
  // Whatever moves the map meanwhile, and whatever stops it: only where the card is drawn counts, so nothing can leave it without buttons.
  for (const [id, was] of m.brings) {
    const c = m.byId.get(id);
    const at: Look | null = c?.is === 'chat' ? [m.k, c.x * m.k + m.tx, c.y * m.k + m.ty] : null;
    if (!at || (was && Math.abs(at[0] - was[0]) * 900 + Math.hypot(at[1] - was[1], at[2] - was[2]) < STANDS * m.dt)) m.brings.delete(id);
    else m.brings.set(id, at);
  }
  for (const t of m.jobs) ease(m, t, 'inside', closes(m) && trackEdge(m, t) ? 0 : 1, 13);
  for (const c of m.chats) {
    const out = closes(m) && edgeOf(m, c) !== null;
    ease(m, c, 'inside', out ? 0 : 1, 13);
    c.shut = out ? null : shutOf(m, c);
    c.begins = out || c.shut ? null : beginOf(m, c);
    const y0 = out ? -Infinity : closed(m, c)[1];
    c.opens = y0 > c.y - (c.h ?? 0) / 2 + 0.5 ? y0 : null;
  }
}
// It shows as many lines as have room, and never an empty foot. Its buttons and what it counts are not there then: of its question or
// of what went wrong stands the beginning.
function shutOf(m: Model, c: Chat): Shut | null {
  const top = c.y - (c.h ?? 0) / 2;
  if (!closes(m) || !c.t || (top + c.h!) * m.k + m.ty <= low(m) - SHUT) return null;
  const { Z } = m;
  const has = (y: number) => y * m.k + m.ty <= low(m) - ENDS;
  const [size, room] = [one(m, 'type-words'), 2 * half(m) - 2 * one(m, 'card-pad')];
  const box = (c.folded ? c.askF : c.askH) > 0;
  const weight = c.folded || (c.asks === null && c.now.state !== 'crashed') ? 400 : 500;
  const all = box ? wrap(m, c.inShort || c.asks || '', size, weight, room, c.folded ? 2 : 5) : c.t.say;
  let end = top + 39 + c.t.name.length * 24 * Z;
  const about = c.t.about.filter((_, i) => has(end + (i + 1) * 20 * Z));
  end += about.length * 20 * Z;
  const from = top + 47 + (c.t.name.length * 24 + c.t.about.length * 20) * Z;
  const n = all.filter((_, i) => has(from + (i + 1) * 21 * Z)).length;
  if (n) end = from + n * 21 * Z;
  const y1 = Math.min(end + 16 * Z, (low(m) - SHUT - m.ty) / m.k);
  return { y1, enter: Math.min(c.y, y1 - 20 / m.k), about, say: n ? firstOf(m, all, n, size, weight, room) : [], weight };
}
// By hand a card goes on under the band. Its buttons are not there then, nor is the question over them: so it begins on the card, in as
// many lines as have room.
function beginOf(m: Model, c: Chat): string[] | null {
  const high = c.folded ? c.askF : c.askH;
  if (!high || !c.t || m.isles || !isLoose(m) || closes(m)) return null;
  const [y, { Z }] = [(v: number) => (c.y + c.askY + v) * m.k + m.ty, m];
  if (y(high) <= low(m) - MIDDLE) return null;
  const [size, weight, room] = [one(m, 'type-words'), c.folded ? 400 : 500, 2 * half(m) - 2 * one(m, 'card-pad')];
  const all = wrap(m, c.inShort || c.asks || '', size, weight, room, c.folded ? 2 : 5);
  const n = all.filter((_, i) => (i + 1) * 21 * Z <= high && stands(m, y(0), y((i + 1) * 21 * Z - 14))).length; // askY is 14 below the last line
  return n ? firstOf(m, all, n, size, weight, room) : null;
}
// What is drawn of a card, on the map.
export function closed(m: Model, c: Chat): [x0: number, y0: number, x1: number, y1: number] {
  const [H, h] = [half(m), c.h! / 2];
  const all: [number, number, number, number] = [c.x - H, c.y - h, c.x + H, c.y + h];
  if (!closes(m)) return all;
  const [x, y] = [(v: number) => (v - m.tx) / m.k, (v: number) => (v - m.ty) / m.k];
  const x0 = Math.max(all[0], x(SIDE));
  let y0 = Math.max(all[1], y(isTopped(m, c) ? m.top.bottom + OPENS : SIDE));
  // Its first row has no room there (paint.ts): the card opens above its name.
  if (y0 > all[1] && !stands(m, (all[1] + 22) * m.k + m.ty, (all[1] + 33) * m.k + m.ty, c)) y0 = Math.max(y0, all[1] + 39 - 6 * m.Z);
  return [x0, y0, Math.max(x0, Math.min(all[2], x(rightOf(m) - SIDE))), Math.max(y0, c.shut?.y1 ?? Math.min(all[3], y(low(m) - SHUT)))];
}

export const isWhole = (m: Model, c: Chat): boolean => {
  const [x0, y0, x1, y1] = closed(m, c);
  return c.inside > 0.5 && x1 - x0 > 2 * half(m) - 1 && y1 - y0 > c.h! - 1;
};

// Those beyond that edge who need him, only of the most urgent kind: who asks, in the order of askers, else who failed, the last one first,
// else who ended with a question. While the map shows who heard a sentence nobody is counted, and not connected nobody knows.
export function needingAt(m: Model, edge: Edge): { is: 'asks' | 'failed' | 'ended'; chats: Chat[] } {
  const there = (all: Chat[]) => (m.heard || m.offline ? [] : all.filter((c) => isThere(m, c) && edgeOf(m, c) === edge));
  const asks = there(askers(m));
  if (asks.length) return { is: 'asks', chats: asks };
  const failed = there(brokenOnes(m)).sort((a, b) => b.last - a.last);
  return failed.length ? { is: 'failed', chats: failed } : { is: 'ended', chats: there(endedOnes(m)) };
}
export interface Outside {
  edge: Edge;
  n: number;
  asks: number;
  failed?: number; // where nobody asks
  ended?: number; // with a question to him, where nobody failed either
  cut?: true | undefined;
  jobs?: number; // of agents, beside these chats
}
// The chats that lie outside the window, in one word for each direction. asks: how many of them wait for him;
// cut: one of these was cut off, and asks nothing.
export function outside(m: Model): Outside[] {
  const out = new Map<Edge, number>([['above', 0], ['below', 0], ['left', 0], ['right', 0]]); // always in this order: a word stands where it stood before a press
  // One of another project that talks with two chats here has two cards: it is outside when both are.
  const far = m.far.filter((f) => isOn(m, f.here) && (!m.heard || m.heard.chats.has(f.id))).map((f) => ({ id: f.id, edge: farEdge(m, f) }));
  const all = [...m.chats.filter((c) => isThere(m, c) && (!m.heard || m.heard.chats.has(c.id))).map((c) => edgeOf(m, c)), ...far.filter((f, i) => far.findIndex((q) => q.id === f.id) === i && far.every((q) => q.id !== f.id || q.edge)).map((f) => f.edge)];
  for (const e of all) if (e) out.set(e, (out.get(e) ?? 0) + 1);
  const jobs = new Map<Edge, number>();
  for (const t of m.heard ? [] : m.jobs) {
    const edge = t.vis > 0.5 && isOn(m, t.lead) ? trackEdge(m, t) : null;
    if (edge) jobs.set(edge, (jobs.get(edge) ?? 0) + (t.now ? 1 : t.rest.length));
  }
  return [...out].filter(([edge, n]) => n || jobs.has(edge)).map(([edge, n]) => {
    const { is, chats } = needingAt(m, edge);
    return { edge, n, asks: 0, ...(chats.length ? { [is]: is === 'failed' ? chats.reduce((sum, c) => sum + badOnes(m, c), 0) : chats.length } : {}), cut: (is === 'asks' && chats.some((c) => c.cut)) || undefined, ...(jobs.has(edge) ? { jobs: jobs.get(edge)! } : {}) };
  });
}
// Where he pressed one of these words, and when. The words move when one of them goes, so another one comes under the pointer: a press at
// the same place soon after goes on in the same direction. at: ms.
export interface Pressed {
  edge: Edge;
  x: number;
  y: number;
  at: number;
}
const [AGAIN_MS, BESIDE] = [1500, 6];
export const sameWay = (was: Pressed | null, now: Omit<Pressed, 'edge'>): Edge | null => (was && now.at - was.at < AGAIN_MS && Math.hypot(now.x - was.x, now.y - was.y) < BESIDE ? was.edge : null);
// What the tools say of them. calls: who needs him, in the words and the colour (is) of the head of the map; whole: what a screen reader
// hears. isNarrow: beside an open side little is free, and the tools have to stay in two rows: no "chats", and when somebody asks in more
// than one direction, there only who asks.
export function wordsOf(all: readonly Outside[], isHeard: boolean, isNarrow: boolean): { edge: Edge; words: string; calls: string; is: 'asks' | 'failed'; whole: string }[] {
  const several = all.filter((o) => o.asks).length > 1;
  return all.map(({ edge, n, asks, failed, ended, cut, jobs = 0 }) => {
    const where = edge === 'left' || edge === 'right' ? `to the ${edge}` : edge;
    const is = failed ? 'failed' : 'asks';
    const [count, calls] = [isHeard ? `${n} of them` : [n || !jobs ? plural(n, 'chat') : '', jobs ? plural(jobs, 'job') : ''].filter(Boolean).join(' and '), asks ? `${asks} ${wantHim(asks, !!cut)}` : failed ? `${failed} failed` : ended ? `${ended} ${ENDED}` : ''];
    const comma = calls && ', ';
    const whole = `${count} ${where}${comma}${calls}`;
    if (isNarrow && several && asks) return { edge, words: '', calls: `${calls} ${where}`, is, whole };
    return { edge, words: `${isNarrow && !isHeard ? n + jobs : count} ${where}${comma}`, calls, is, whole };
  });
}
// Whether no card at all is in sight when he looks at it so, with everybody at his place.
export function isBare(m: Model, [k, tx, ty]: Look): boolean {
  const chats = m.chats.filter((c) => isThere(m, c)).map((c) => ({ ...c, x: c.X, y: c.Y }));
  const then = { ...m, k, tx, ty, chats };
  then.short = isShort(then);
  return chats.length > 0 && chats.every((c) => edgeOf(then, c) !== null);
}
// Which chats and jobs these are, as they stand on the map.
export const those = (m: Model, edge: Edge): { x0: number; y0: number; x1: number; y1: number }[] => [
  ...m.jobs.filter((t) => !m.heard && isOn(m, t.lead) && trackEdge(m, t) === edge).map((t) => groundOf(m, t)).map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 })),
  ...m.chats.filter((c) => isOn(m, c) && edgeOf(m, c) === edge && (!m.heard || m.heard.chats.has(c.id))).map((c) => ({ x0: c.x - c.ext.L, y0: c.y - c.h! / 2, x1: c.x + c.ext.R, y1: c.y + c.h! / 2 })),
  ...m.far.filter((f) => isOn(m, f.here) && farEdge(m, f) === edge && (!m.heard || m.heard.chats.has(f.id))).map((f) => ({ x0: f.here.x - half(m), y0: farY(f) - f.h / 2, x1: f.here.x + half(m), y1: farY(f) + f.h / 2 })),
];

// Down to where the band at the top lies over what begins at x0.
export const roof = (m: Model, x0: number): number => (isLoose(m) && isUnder(m, x0) ? m.top.bottom + BAND : row(m));
// How high something that lies on the map may begin: clear of the sentence.
export const highest = (m: Model, x0: number): number => (isUnder(m, x0) ? m.top.bottom + OPENS : row(m) + 8);
// Whether all of a question stands where he can read and press it: not under a band, not beside the window, not under the open side.
export function isClear(m: Model, x0: number, y0: number, x1: number, y1: number, covered: number): boolean {
  return x0 >= 0 && x1 <= m.VW - covered && y0 >= roof(m, x0) && y1 <= (isLoose(m) ? low(m) - MIDDLE : m.VH);
}
// Of what he holds, something lies over that card.
export const isUnderHand = (m: Model, c: Chat): boolean => m.hand.size > 0 && !m.hand.has(c.id) && m.chats.some((q) => m.hand.has(q.id) && q.x - q.ext.L < c.x + half(m) && q.x + q.ext.R > c.x - half(m) && q.y - q.U < c.y + c.h! / 2 && q.y + q.D > c.y - c.h! / 2);
// On the free map: whether its buttons, on the card as high as it is with them, cannot stand there now, so the card itself has to say what it
// asks. full: that card. Not while the map glides: then they are only shut.
export function isMute(m: Model, c: Chat, full: Card): boolean {
  if (!m.isles || !(c.folded ? c.askF : c.askH)) return false;
  if (!(m.alive && c.steps.all ? c.steps.all.on : m.k > farAt(m) * CLOSE) || isUnderHand(m, c)) return true;
  if (!isLoose(m)) return false;
  const from = c.y - full.h / 2 + 61 + (full.name.length * 24 + full.about.length * (c.builds ? 23 : 20) + full.say.length * 21) * m.Z; // askY in paint.ts
  const [x, H] = [c.x * m.k + m.tx, (half(m) - one(m, 'card-pad')) * m.k];
  return !isClear(m, x - H, from * m.k + m.ty, x + H, (from + (c.folded ? c.askF : c.askH)) * m.k + m.ty, m.side);
}
// The buttons of a question are there only while all of it is: at the edge its first lines stand on the card alone (shutOf). y0, y1: of
// the box that has the question and the buttons. While the map slides after a drop they come once the map and the card stand: the
// time that a button has to stand still before a press counts (allowGuard.ts) begins then, and not in the last px of the way. Nor are they
// there while its card fades, as another task is on, or from so far that he cannot read them.
export const canAnswer = (m: Model, c: Chat, x0: number, y0: number, x1: number, y1: number, covered: number): boolean => m.near >= 0.5 && isOn(m, c) && (!m.isles || c.vis >= 0.99) && (c.steps.all?.a ?? 0) >= 0.5 && c.inside >= 0.99 && !c.shut && !c.mute && !m.brings.has(c.id) && isClear(m, x0, y0, x1, y1, covered);

/* ---------- him ---------- */

export interface Seat {
  x: number; // on the map
  y: number;
  on: Chat | null; // whose line he stands on at the edge; null: he stands where he belongs
}
// Where he is drawn, on a map that is cut; his place itself stays. Above and below he stands at that edge, as near to his place as all of
// him is clear, and his lines start there. When his place lies beyond the left edge he slides to that edge: at his own height, or where the
// first card leaves no room for that, on the line of the one in the
// middle, or else of the next one of his column where no card stands in his way. Null: there is no such line.
export function seat(m: Model): Seat | null {
  const slid = m.slid;
  m.slid = false;
  m.hisX = m.hisY = null;
  moved(m);
  if (m.isles) return null;
  const R = Math.max(one(m, 'him-r') * m.k, 17);
  const at = LAST + R;
  const own: Seat = { x: m.him.x, y: m.him.y, on: null };
  const [X, Y] = [(v: number) => v * m.k + m.tx, (v: number) => v * m.k + m.ty];
  const cards = [...m.chats.filter((c) => c.inside > 0.5 && c.vis > 0.3).map((c) => closed(m, c)), ...m.jobs.filter((t) => t.inside > 0.5 && t.vis > 0.3).map((t) => groundOf(m, t))];
  const [hi, lo] = [m.top.bottom + BAND + R, low(m) - WORDS - R];
  const free = (y: number, x = at) => y >= hi && y <= lo && !cards.some(([x0, y0, x1, y1]) => X(x0) < x + R + 10 && X(x1) > x - at && Y(y0) < y + R + 4 && Y(y1) > y - R - 4);
  if (X(own.x) >= at - 0.5 || !m.roots.length) {
    const y = Y(own.y);
    if (!closes(m) || !m.roots.length || (y >= hi && y <= lo)) return own;
    const spots = [hi, lo, ...cards.flatMap(([, y0, , y1]) => [Y(y0) - R - 4, Y(y1) + R + 4])].filter((v) => free(v, X(own.x)));
    if (!spots.length) return null;
    m.hisY = (spots.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a)) - m.ty) / m.k;
    moved(m);
    return { ...own, y: m.hisY };
  }
  // He stands at the edge at his own height, and all of his lines begin there. By hand only as long as one sees where they fork, or when he
  // stood there at rest: he does not jump because the map is moved. Above or below the
  // window that is the end next to his place: it is where he stood before the window got narrower, as the list of chats makes it.
  const first = Math.min(...m.roots.filter((c) => c.vis > 0.3 && !c.away).map((c) => X(c.x - half(m))));
  const y = Y(own.y);
  const high = (closes(m) && y < hi ? [hi, lo] : closes(m) && y > lo ? [lo, hi] : [y]).find((v) => free(v));
  m.slid = high !== undefined && first > at + R + 20 && (closes(m) || slid);
  if (high !== undefined && first > at + R + 20 && (m.slid || X(forkX(m)) > 0)) {
    m.hisX = (at - m.tx) / m.k;
    if (high === y) return { ...own, x: m.hisX };
    m.hisY = (high - m.ty) / m.k;
    moved(m);
    return { ...own, x: m.hisX, y: m.hisY };
  }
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
