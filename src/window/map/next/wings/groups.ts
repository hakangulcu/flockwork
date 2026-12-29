// Several pieces of work at once: each stands in a frame with a head, in one column or in two. Who stands in which one is dealt when
// the map opens, and with "Tidy up"; in between nobody changes his column. The arithmetic of the places is in hands/column.ts.
import type { Id } from '../../../../shared/protocol';
import { hisOf } from '../hands/column';
import { EDGE, FOOT, ROOF } from './camera';
import { bounds, layout } from './layout';
import { level, type Chat, type Deal, type Frame, type Model, type Msg, type Talk } from './model';
import { half } from './paths';
import { begins } from './pieces';
import { asIfStill } from './rows';
import { farAt } from './text';
import { roomOf } from './tracks';
import { latest } from './world';

// px of the map around the cards of a group; its head, with its name and his order; at its foot what another group told it; and between
// two columns, where the lines run.
export const [PAD, HEAD, SAID, LANE] = [24, 108, 48, 72];
const SAYS = 0.4; // how small a card still says its sentence: a column that fits the height so needs no second one
const CARD = 296; // px of the window: how wide a card has to be at least in two columns, from afar

const tree = (c: Chat): Chat[] => [c, ...c.kids.flatMap(tree)];
const rootOf = (c: Chat): Chat => (c.parent ? rootOf(c.parent) : c);

// Who leads a piece of work with more than one chat or job. Under one chat that leads all of them each of these is a group.
function groupsOf(m: Model): Chat[] {
  const all = m.chats.filter((c) => begins(m, c) && (c.jobs.length || c.kids.some((k) => !k.asked && !begins(m, k))));
  return all.filter((c) => !tree(c).some((q) => q !== c && all.includes(q)));
}
function mark(m: Model, groups: readonly Chat[]): void {
  for (const c of m.chats) c.group = null;
  if (m.deal?.framed) for (const g of groups) for (const c of tree(g)) c.group = g;
}

// px of the map that a column has at most, and both together.
const mostHigh = (m: Model): number => (m.VH - m.top.bottom - ROOF - FOOT) / SAYS;
const mostWide = (m: Model): number => (m.VW - 2 * EDGE) / Math.min(CARD / (2 * half(m)), farAt(m));

type Box = [x0: number, y0: number, x1: number, y1: number];
function around(m: Model, all: readonly Chat[], at: 'now' | 'later'): Box {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x0: number, y0: number, x1: number, y1: number) => void ([b[0], b[1], b[2], b[3]] = [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)]);
  for (const c of all) {
    const [x, y] = at === 'now' ? [c.x, c.y] : [c.X, c.Y];
    add(x - c.ext.L, y - c.U, x + c.ext.R, y + c.D);
    for (const t of c.jobs) {
      const [x, y, high] = [at === 'now' ? t.x : t.X, at === 'now' ? t.y : t.Y, roomOf(m, t)];
      add(x - half(m), y - high, x + half(m), y + high);
    }
  }
  return b;
}

// The map opens, or he pressed "Tidy up": in the order of the map each goes to the column that is shorter, if one has no room for all.
export function deal(m: Model, lay: () => void): void {
  const groups = groupsOf(m);
  const one: Deal = { framed: groups.length > 1, second: new Set(), known: new Set(m.roots.map((c) => c.id)), top: 0, kept: false, old: false };
  [m.deal, m.second] = [one, 0];
  mark(m, groups);
  if (!one.framed || m.roots.length < 2) return;
  lay();
  const his = hisOf(m.places, m.bunches.map((g) => ({ id: g.id, chats: g.chats.map((c) => c.id) })));
  const free = m.roots.filter((c) => !his.has(c.id));
  const highOf = (c: Chat): number => {
    const [, y0, , y1] = around(m, tree(c), 'later');
    return y1 - y0 + level(m, 'gap') + (c.group ? HEAD * m.Z + PAD : 0);
  };
  const high = new Map(free.map((c) => [c.id, highOf(c)]));
  if ([...high.values()].reduce((a, b) => a + b, 0) <= mostHigh(m)) return;
  const [sum, of, second] = [[0, 0] as [number, number], new Map<Id, 0 | 1>(), new Set<Id>()];
  for (const c of free) {
    // Those that he put together stay together.
    const at = (c.bunch ? of.get(c.bunch) : undefined) ?? (sum[1] < sum[0] ? 1 : 0);
    if (c.bunch) of.set(c.bunch, at);
    if (at) second.add(c.id);
    sum[at] += high.get(c.id)!;
  }
  m.deal = { ...one, second };
  lay();
  const [x0, , x1] = bounds(m);
  if (x1 - x0 > mostWide(m)) [m.deal, m.second] = [one, 0];
}

// "Tidy up" while he looks: the columns are dealt from how large all are now, and the cards glide there. Where they begin stays.
export function dealAgain(m: Model): void {
  const { top = null } = m.deal ?? {};
  const now = asIfStill(m, () => {
    deal(m, () => layout(m));
    return m.deal!;
  });
  [m.deal, m.second, m.moving] = [{ ...now, top }, 0, true];
  dealt(m);
}

// Somebody came or went. Who is new stands at the foot of the column that is shorter now, the others stay where they are.
export function dealt(m: Model): void {
  const [groups, was] = [groupsOf(m), m.deal];
  if (was) {
    const framed = was.framed || groups.length > 1;
    const fresh = m.roots.filter((c) => !was.known.has(c.id));
    const gone = [...was.known].some((id) => !m.roots.some((c) => c.id === id));
    if (fresh.length || gone || framed !== was.framed) {
      const second = new Set([...was.second].filter((id) => m.roots.some((c) => c.id === id)));
      if (framed) for (const c of fresh) if (isShorter(m, second)) second.add(c.id);
      m.deal = { framed, second, known: new Set(m.roots.map((c) => c.id)), top: framed === was.framed ? was.top : null, kept: was.kept, old: was.old || framed };
    }
  }
  mark(m, groups);
}
// Those that he put together in one group of his stand in one column: that of the first of them.
export function inOneColumn(m: Model): void {
  if (!isTwo(m)) return;
  const second = new Set(m.deal!.second);
  for (const g of m.bunches) {
    const its = m.roots.filter((c) => g.chats.includes(c));
    for (const c of its) if (second.has(its[0]!.id)) second.add(c.id);
    else second.delete(c.id);
  }
  if ([...second].join() !== [...m.deal!.second].join()) m.deal = { ...m.deal!, second };
}
function isShorter(m: Model, second: ReadonlySet<Id>): boolean {
  if (!m.laid) return false;
  const [one, two] = [false, true].map((x) => m.roots.filter((c) => m.laid!.free.has(c.id) && second.has(c.id) === x).flatMap(tree)) as [Chat[], Chat[]];
  const [x0, y0, x1, y1] = around(m, one, 'later');
  if (two.length) return around(m, two, 'later')[3] < y1;
  return y1 - y0 > mostHigh(m) && 2 * (x1 - x0) + LANE + 2 * PAD + (x0 - m.him.X) <= mostWide(m);
}
// px below its cards: under its last job stand words, and then what another group told it.
export const footOf = (m: Model, root: Chat): number => ((tree(root).some((c) => c.jobs.length) ? 20 : 0) + (toldBy(m, root) ? SAID : 0)) * m.Z;
export const isTwo = (m: Model): boolean => !!m.deal?.framed && m.deal.second.size > 0;
export const isSecond = (m: Model, c: Chat): boolean => isTwo(m) && m.deal!.second.has(rootOf(c).id);

// Two that talk and stand in two groups, or in two columns: that line runs beside the cards, and the words stand with who was told.
export const isBetween = (m: Model, { a, b }: Pick<Talk, 'a' | 'b'>): boolean =>
  !!m.deal?.framed && a.parent !== b && b.parent !== a && (a.group !== b.group || (!a.group && isSecond(m, a) !== isSecond(m, b)));
// The newest word from another group: where it stands, and whose it is. told: who leads the group that it came to, or the single chat.
export function toldBy(m: Model, told: Chat): Msg | null {
  let last: Msg | null = null;
  if (!m.deal?.framed) return null;
  for (const t of m.talks.values()) {
    const x = latest(t);
    if (x && (x.to.group ?? x.to) === told && isBetween(m, t) && (!last || x.at > last.at)) last = x;
  }
  return last;
}
// In two columns no line has room for his words: those to a single chat stand above its card.
export const isOver = (m: Model, c: Chat): boolean => isTwo(m) && c.his && !c.parent && !c.group && !!c.order;

// Where that line runs: out of the group of the one that wrote last, through the lane beside the column or between the two, and in at the
// foot of the other one, where the words are.
export function between(m: Model, t: Pick<Talk, 'a' | 'b' | 'list' | 'owed'>, off: number): [x: number, y: number][] {
  const to = latest(t as Talk)?.to ?? t.b;
  const from = to === t.a ? t.b : t.a;
  const [a, b] = [groundFor(m, from), groundFor(m, to)];
  const y1 = to.group ? b[3] - 30 * m.Z : b[3] + (SAID / 2) * m.Z;
  const y0 = from.group ? Math.max(a[1] + HEAD * m.Z, Math.min(y1, a[3] - PAD)) : Math.max(a[1] + 14, Math.min(y1, a[3] - 14));
  if (a[0] < b[2] && b[0] < a[2]) {
    const lane = Math.min(a[0], b[0]) - 12 - off;
    return [[a[0], y0], [lane, y0], [lane, y1], [b[0], y1]];
  }
  const right = a[2] <= b[0];
  const lane = isTwo(m) ? secondAt(m) - LANE + 14 + off : (right ? a[2] : b[2]) + 14 + off;
  return [[right ? a[2] : a[0], y0], [lane, y0], [lane, y1], [right ? b[0] : b[2], y1]];
}
function groundFor(m: Model, c: Chat): Box {
  const f = m.frames.find((q) => q.root === c.group);
  return f ? [f.x0, f.y0, f.x1, f.y1] : [c.x - half(m), c.y - c.h! / 2, c.x + half(m), c.y + c.h! / 2];
}
// Where the frames of the second column begin.
const secondAt = (m: Model): number => Math.min(...m.roots.filter((q) => m.laid?.free.has(q.id) && isSecond(m, q)).map((q) => q.x - q.ext.L)) - PAD;
// His line to a chat in the second column: over the top of the first one, and down between the two.
export function overTop(m: Model, c: Chat, [px, py]: readonly [number, number], fork: number, y: number): [x: number, y: number][] {
  const left = secondAt(m) - 24;
  const top = (m.deal!.top ?? 0) - 34;
  return [[px, py], [fork, py], [fork, top], [left, top], [left, y], [c.x - half(m), y]];
}

// The frames as the cards stand now. One of them in his hand does not pull it along, and who stands elsewhere is not in it.
export function framesOf(m: Model): Frame[] {
  if (!m.deal?.framed) return [];
  const was = new Map(m.frames.map((f) => [f.root, f]));
  const all = m.chats.filter((c) => c.group === c).map((root): Frame => {
    const its = (c: Chat): Chat[] => [c, ...c.kids.filter((k) => !m.laid?.took.get(k.id)?.gone).flatMap(its)];
    const before = was.get(root);
    if (before && m.held && !m.hand.has(root.id) && tree(root).some((c) => m.hand.has(c.id))) return before;
    const [x0, y0, x1, y1] = around(m, its(root), 'now');
    return { root, x0: x0 - PAD, y0: y0 - HEAD * m.Z, x1: x1 + PAD, y1: y1 + PAD + footOf(m, root) };
  });
  // In a column they are all as wide as the widest.
  for (const second of [false, true]) {
    const col = all.filter((f) => !f.root.parent && m.laid?.free.has(f.root.id) && !m.hand.has(f.root.id) && isSecond(m, f.root) === second);
    const [x0, x1] = [Math.min(...col.map((f) => f.x0)), Math.max(...col.map((f) => f.x1))];
    for (const f of col) [f.x0, f.x1] = [x0, x1];
  }
  return all;
}
