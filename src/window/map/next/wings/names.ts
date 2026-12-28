// "Fit" on a map that cannot be read as a whole: each card only as large as its name. A layout of its own that leaves no trace in the
// size of reading: it asks where the chats stand there and writes nothing into it. In px of the map, NAMES of them on the screen for each.
import type { Arrange } from '../../../../shared/arranged';
import type { Id } from '../../../../shared/protocol';
import { BUNCH, dropped, intoGroup, isPair, lift, type Bunch, type Held } from '../hands/places';
import { ROOM } from '../hands/column';
import { buildsIn, layout } from './layout';
import { NAMES, clamp, countOf, ease, mix, talkOf, type Chat, type Look, type Model, type NamesView } from './model';
import { half } from './paths';
import { asIfStill } from './rows';
import { wrapAt } from './text';
import { askers, nameLines, stateOf } from './world';

const [LINE, WORD, PAD] = [17, 15, 10]; // px of a name, of the word below it, and what a card is higher than both
const [NEAR, TALKED, NAME] = [7, 24, 19]; // px between two cards, between two that have talked, for the name of a group
const [ABOVE, BELOW, SIDE] = [18, 100, 32]; // px that stay free
const ASIDE = 0.275 / NAMES; // how much of the way that he moved a card to the side is left here

export const newNames = (): NamesView => ({ key: '', box: [0, 0, 0, 0], heads: new Map(), over: false, lettering: null });

// Below the name stands only what he has to know.
export function wordOf(c: Chat): [string, 'waits' | 'failed' | 'vendor'] | null {
  if (c.t.st.k === 'asks') return [c.cut ? 'cut off' : 'asks you', 'waits'];
  if (c.t.st.k === 'failed') return ['failed', 'failed'];
  return c.t.n.work ? [`${c.t.n.work} at work`, 'vendor'] : null;
}
// A dot stands behind the name of one at work.
export const hasDot = (c: Chat): boolean => c.t.st.k === 'works';
export const nameOf = (m: Model, c: Chat): string[] => {
  const room = mix(m, 176, 212) - 24 - (hasDot(c) ? 10 : 0);
  if (c.builds) return [wrapAt(m, c.name.replace(/ · [^·]*$/, ''), 13, 600, room, 1)[0]!, ...buildsIn(m, c, 13, 600, room, wrapAt)]; // else both of the two would read the same
  // Below the lead of its task the line to it says whose it is.
  const name = c.parent && c.parent.now.taskId === c.now.taskId ? c.role : c.name;
  return nameLines(c, name, (s) => wrapAt(m, s, 13, 600, room, 2));
};
export const wordsHigh = (m: Model, c: Chat): number => nameOf(m, c).length * LINE + (wordOf(c) || m.heard?.chats.has(c.id) ? WORD : 0);

// Where each stands in the size of reading. Asked again when somebody came or went, or he moved something.
function readAt(m: Model): void {
  const key = JSON.stringify([m.chats.map((c) => [c.id, c.parent?.id]), [...m.places], m.bunches.map((b) => [b.id, b.all])]);
  if (m.byName!.key === key) return;
  m.byName!.key = key;
  const at = asIfStill(m, () => {
    m.byName = m.held = null;
    layout(m);
    return m.chats.map((c) => ({ x: c.X, y: c.Y }));
  });
  m.chats.forEach((c, i) => (c.read = at[i]!));
}

interface Card {
  c: Chat;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
// By their heights in the size of reading. Those of a group stand together, below its name.
function inOrder(m: Model, all: readonly Chat[]): Chat[] {
  const of = new Map<Bunch | Chat, Chat[]>();
  for (const c of [...all].sort((a, b) => a.read!.y - b.read!.y)) {
    const key = m.bunches.find((b) => b.chats.includes(c)) ?? c;
    of.set(key, [...(of.get(key) ?? []), c]);
  }
  for (const [key, [first]] of of) if ('frame' in key) m.byName!.heads.set(first!.id, key.id);
  return [...of.values()].flat();
}
// Of two that build both answers of a question, the copy stands with the one that asked, whoever leads that one.
const withFirst = (m: Model, c: Chat): Chat | undefined => m.bunches.find((b) => isPair(b.id) && b.chats[1] === c && b.chats[0]!.parent !== c.parent)?.chats[0];
const rowOf = (m: Model, parent: Chat | null): Chat[] => [...(parent ? parent.kids : m.roots).filter((c) => !withFirst(m, c)), ...m.chats.filter((c) => { const first = withFirst(m, c); return first && first.parent === parent; })];
const gapOf = (m: Model, a: Chat, b: Chat): number => (talkOf(m, a, b) ? TALKED : NEAR) / NAMES;
// One below the other, each as high as what stands above it lets it. least: so far one may stand to the left.
function stack(m: Model, all: readonly Chat[], least = -Infinity): Card[] {
  const there: Card[] = [];
  const x = aside(all);
  let last: Card | null = null;
  for (const c of inOrder(m, all)) {
    const cards = treeOf(m, c);
    const dx = Math.max(least, x(c));
    const meets = (a: Card, b: Card) => a.x0 + dx < b.x1 + NEAR / NAMES && a.x1 + dx > b.x0 - NEAR / NAMES;
    let y = last ? last.y1 + gapOf(m, last.c, c) - cards[0]!.y0 : 0;
    for (const a of cards) for (const b of there) if (meets(a, b)) y = Math.max(y, b.y1 + gapOf(m, b.c, a.c) - a.y0);
    for (const a of cards) there.push({ c: a.c, x0: a.x0 + dx, x1: a.x1 + dx, y0: a.y0 + y, y1: a.y1 + y });
    last = there[there.length - cards.length]!;
  }
  return there;
}
// A chat and all that it leads, from its middle.
function treeOf(m: Model, c: Chat): Card[] {
  const [H, h] = [half(m), (wordsHigh(m, c) + PAD) / NAMES / 2];
  const own: Card = { c, x0: -H, x1: H, y0: -h - (m.byName!.heads.has(c.id) ? NAME / NAMES : 0), y1: h };
  const row = rowOf(m, c);
  if (!row.length) return [own];
  const x = 2 * H + mix(m, 76, 120) / NAMES;
  const kids = stack(m, row, 2 * H + NEAR / NAMES - x); // never on their lead
  const its = kids.filter((k) => row.includes(k.c));
  const mid = (Math.min(...its.map((k) => k.y0)) + Math.max(...its.map((k) => k.y1))) / 2;
  return [own, ...kids.map((k) => ({ ...k, x0: k.x0 + x, x1: k.x1 + x, y0: k.y0 - mid, y1: k.y1 - mid }))];
}
// What he placed stands in the column by its height, and a little to the side to which he moved it.
function aside(row: readonly Chat[]): (c: Chat) => number {
  const still = row.filter((c) => !c.away).map((c) => c.read!.x);
  const x = Math.min(...(still.length ? still : row.map((c) => c.read!.x)));
  return (c) => (c.away ? (c.read!.x - x) * ASIDE : 0);
}

export function layNames(m: Model): void {
  readAt(m);
  const view = m.byName!;
  const H = half(m);
  for (const c of m.chats) {
    ease(m, c, 'vis', 1, 5);
    c.t = { ...(c.t ?? { h: 0, name: [], about: [], say: [], end: '', foot: [] }), st: stateOf(m, c), n: countOf(m, c.agents) };
    const h = (wordsHigh(m, c) + PAD) / NAMES;
    ease(m, c, 'h', h, 7);
    c.ext = { L: H, R: H };
    c.U = c.D = h / 2;
  }
  if (m.held) return;
  view.heads = new Map();
  const all = stack(m, rowOf(m, null));
  if (!all.length) return;
  for (const a of all) [a.c.X, a.c.Y] = [(a.x0 + a.x1) / 2, a.y1 - a.c.D];
  const [left, ys] = [Math.min(...m.roots.map((c) => c.X)) - H, m.roots.map((c) => c.Y)];
  [m.him.X, m.him.Y] = [left - mix(m, 90, 130) / NAMES, (Math.min(...ys) + Math.max(...ys)) / 2];
  const r = 20 / NAMES;
  view.box = [m.him.X - r, Math.min(m.him.Y - r, ...all.map((a) => a.y0)), Math.max(...all.map((a) => a.x1)), Math.max(m.him.Y + r, ...all.map((a) => a.y1))];
}

// All of it, as large as it fits. Too much also for that: from its beginning, or as far on as who waits longest for him stands.
export function lookAtNames(m: Model): Look {
  const [x0, y0, x1, y1] = m.byName!.box;
  const top = m.top.bottom + ABOVE;
  const [w, h] = [m.VW - (m.heard ? m.room : 0) - 2 * SIDE, m.VH - top - BELOW];
  const k = clamp(Math.min(w / (x1 - x0), h / (y1 - y0)), 0.93 * NAMES, 1.2 * NAMES);
  m.byName!.over = (x1 - x0) * k > w + 1 || (y1 - y0) * k > h + 1;
  // Who heard a sentence: all of them if they fit, else the one to whom it was said, in the middle.
  if (m.heard) {
    const all = m.chats.filter((c) => m.heard!.chats.has(c.id));
    const first = all.filter((c) => c.id === m.heard!.first);
    const H = half(m);
    const box = (l: readonly Chat[]) => [Math.min(...l.map((c) => c.X)) - H, Math.min(...l.map((c) => c.Y - c.U)), Math.max(...l.map((c) => c.X)) + H, Math.max(...l.map((c) => c.Y + c.D))] as const;
    if (all.length && m.byName!.over) {
      let [a0, b0, a1, b1] = box(all);
      if (first.length && ((b1 - b0) * k > h || (a1 - a0) * k > w)) [a0, b0, a1, b1] = box(first);
      const mid = (lo: number, hi: number, c0: number, c1: number, from: number, long: number) => ((hi - lo) * k <= long + 1 ? from + (long - (lo + hi) * k) / 2 : clamp(from + (long - (c0 + c1) * k) / 2, from + long - hi * k, from - lo * k));
      return [k, mid(x0, x1, a0, a1, SIDE, w), mid(y0, y1, b0, b1, top, h)];
    }
  }
  const [c] = askers(m);
  const put = (lo: number, hi: number, end: number, from: number, long: number) => ((hi - lo) * k <= long + 1 ? from + (long - (lo + hi) * k) / 2 : Math.min(from - lo * k, from + long - end * k));
  return [k, put(x0, x1, c ? c.X + half(m) : x0, SIDE, w), put(y0, y1, c ? c.Y + c.D : y0, top, h)];
}

// He let go of a card here. On a group it comes into it, else it is put in the size of reading directly below the card under which he
// let it go: there the question of its room is asked.
export function droppedOnNames(m: Model, held: Held): Arrange | null {
  const { id, into, own, by } = held;
  const group = m.bunches.find((b) => BUNCH + b.id === id);
  const c = group ? group.chats[0] : m.byId.get(id);
  if (c?.is !== 'chat') return null;
  if (into && !group) return into === own?.id ? null : intoGroup(m, id, into);
  const others = m.chats.filter((q) => !held.all.some(([h]) => h === q));
  if (!others.length) return null;
  const far = (q: Chat) => 4 * Math.max(0, Math.abs(q.x - c.x) - half(m)) + Math.abs(q.y - c.y);
  const near = (all: readonly Chat[]) => [...all].sort((a, b) => far(a) - far(b))[0];
  const over = near(others.filter((q) => q.y < c.y));
  const next = over ?? near(others)!;
  return asIfStill(m, () => {
    m.byName = m.held = null;
    layout(m);
    const hand = lift(m, id as Id);
    if (!hand) return null;
    const y = over ? next.Y + next.card.dn + ROOM + c.U : next.Y - next.U - ROOM - c.D;
    hand.by = { x: by.x / ASIDE, y: y - c.Y };
    hand.into = null;
    for (const [q, qx, qy] of hand.all) [q.x, q.y] = [q.X, q.Y] = [qx + hand.by.x, qy + hand.by.y];
    return dropped(m, hand);
  });
}
