// The words on the lines of the map: what stands there, and where. Words are whole or not there, and nothing else stands where they
// stand: no card, no other words, no line (map-b's note of 22 Dec). Those with a room of their own stay in it: what he told a chat, on
// the line before its card; two that talk and stand below each other; a lead with one that it leads, along the level line. The
// words of all other talks take a free place beside their line (beside.ts) in a fixed order. A place is looked for only when all
// stands still and something changed, never because he moves or zooms the map, and is kept while it is free. paint.ts draws it.
import { ground } from '../hands/places';
import { crossesTasks, talkIsOn } from './focus';
import { asIsle, isleOf, nameGround } from './free';
import { KEPT, along, boxAt, fromEdge, isAlone, lineOf, longOf, meets, over, placeOf, stands, type Box, type Line, type Side, type Size, type Spot } from './beside';
import { wanted } from './camera';
import { closes, isClear, rests } from './edge';
import { foldedWords } from './layout';
import { isOnWay, orderOf, waysOf } from './heard';
import { ahead, calm, isLive, level, mix, one, viewOf, wide, type Agent, type Chat, type Colour, type Look, type Model, type Msg, type Say, type Talk } from './model';
import { elsewhere, half, inLine, hisX, hisY, jobCurves, lastBend, leadCurves, lineY, ownFrom, talkCurves, winged, type Curve } from './paths';
import { width, wrap } from './text';
import { groundOf } from './tracks';
import { cap, isLarge, lastOf, latest, leadOf, plural, saying, short, since, when } from './world';

export interface Row {
  s: string;
  y: number; // from the top of its block
  size: number;
  weight: number;
  colour: Colour;
}
export interface Block {
  id: string;
  key: string; // another one: other words, or another place
  of: string; // what a press on it opens: a talk, or him
  who: readonly [Chat] | readonly [Chat, Chat];
  box: Box;
  right: boolean; // aligned right: it stands left of its line
  rows: readonly Row[];
  whole: boolean; // the words themselves, not only how many messages
  newest: boolean; // of the last message
  to?: number; // how far to the right it may be put, when he stands at the edge of the window on that line
  after?: string; // the block without which it does not stand: an older message never stands without the newest
}
export interface Shown {
  block: Block;
  a: number; // 1: it is there
}
// A line between two that talk, as it is drawn.
export interface TalkLine {
  t: Talk;
  way: readonly Curve[];
  from: Chat | null; // who got the last word; null: nobody knows, and it has no head
  hot: boolean;
  lead: Chat | null;
  passing: boolean; // it only shows because he points at it, or has one of the two open
}
type Hit = [id: string, x: number, y: number, w: number, h: number];
export interface Lettering {
  lines: TalkLine[];
  blocks: Block[];
  hits: Hit[]; // the lines themselves
  rooms: Hit[]; // where the words have a room, while they are drawn
  levels: Hit[]; // the line of a lead, while no words of that talk are drawn
  tips: Map<string, { t: Talk; last: Msg; at: readonly [number, number]; level?: readonly [number, number] }>; // where a talk whose words found no place says them when he points at it; level: from where to where the line of its lead is its own to press
  orders: Map<string, { c: Chat; own: Line }>; // the same for an order of his without words: beside its own part of the line
}
// own: in a room of its own, u px along it.
interface Place {
  form: number; // 0: all its words, 1: in a narrower block, COUNT and NUMBER: less than the words
  side: Side | 'own';
  u: number;
}
export interface Known {
  now: Lettering | null; // while nothing changes
  is: number[]; // what that came from
  at: ReturnType<typeof numbers>; // where all stood in the last frame
  looked: { at: ReturnType<typeof numbers>; k: number; news: number[]; fits: boolean; window: string; outs: string } | null; // what stood there when places were looked for
  places: Map<string, Place>;
  outs: ReadonlySet<string>; // chats that lay outside a map that is cut, when places were looked for: their talks name them
  titles: Map<string, Spot & { form: number }>; // beside lines that come from one of these: where only from whom and when stands
  gone: Set<string>; // something came too near while the map moved: these come back when it stands
  tried: string; // for which of the passing lines a place was looked for
  lines: Map<string, Line>;
  forms: Map<string, { is: string; all: (Form | null)[] }>;
  reads: boolean; // near enough to read
  came: boolean; // since this frame
  heard: Model['heard']; // whose ways they keep clear of
}
interface Form {
  size: Size;
  rows: Row[];
}
interface Way {
  place: Place;
  blocks: Block[];
  room: Box; // nobody else may stand there
}
interface Item {
  id: string;
  rank: number; // who chooses first
  at: number;
  who: Block['who'];
  of: string;
  beside: readonly Chat[]; // its own room begins at these
  line: Line | undefined;
  passing: boolean;
  own(): Iterable<Way>; // in its own room, the best first
  after?: string; // it only stands with this one
  forms: ((Form & { key: string }) | null)[]; // beside its line; none: it stands in its own room or nowhere
}

const STILL = 6; // px a second: slower than this it stands, for the eye
const CHANGED = 1.5; // px that something stands elsewhere than when places were looked for
const COUNT = 2; // the form that says only how many messages; along the line of a lead: only whom and when
const NUMBER = 3; // there: only how many messages
const TEAM = 24; // px from words along the line of a lead to its agents, else they read as words of one of them
const [ROOM, WIRE] = [8, 6]; // px from words in their own room to cards and to lines
const [OUT, IN] = [8, 4.2]; // how fast words go and come: 0.13 s and 0.24 s

/* ---------- the lines ---------- */

const pair = (a: Chat, b: Chat) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`);
export const thick = (m: Model, { t, hot }: Pick<TalkLine, 't' | 'hot'>): number => (t.now ? one(m, 'line-talk') + Math.min(2.2, t.count * 0.06) : one(m, 'line-talk', 1)) * (hot ? 1.25 : 1);
// The head of a line that is so wide, and the line as it ends before it: there it lies up to 7 px beside the way itself.
export function headed(way: readonly Curve[], wide: number, k: number): { line: Curve[]; ux: number; uy: number; long: number; high: number } {
  const e = way.at(-1)!;
  const [dx, dy] = [e[6] - e[4], e[7] - e[5]];
  const d = Math.hypot(dx, dy) || 1;
  const [ux, uy, q] = [dx / d, dy / d, Math.max(1, 0.8 / k)];
  const w = wide * Math.min(1, k / 0.8); // from far the line grows against the map already, and its head only once
  const [long, high] = [(9 + w) * q, (3.6 + w * 0.62) * q];
  const cut = Math.min(long + 1.3, d * 2);
  const near = Math.min(cut, d * 0.6);
  return { line: [...way.slice(0, -1), [e[0], e[1], e[2], e[3], e[4] - ux * near, e[5] - uy * near, e[6] - ux * cut, e[7] - uy * cut]], ux, uy, long, high };
}
// While the last word is on its way the line still shows the one before.
const ARRIVES = 950; // ms
const onItsWay = (m: Model, t: Talk) => !t.owed && m.clock - (latest(t)?.sent ?? -Infinity) < ARRIVES;
// Whether the words of one of them come on their line before that moment.
export const arrives = (m: Model, clock: number): boolean => m.trips.some((q) => 'from' in q.path && m.clock - q.t0 < ARRIVES && clock - q.t0 >= ARRIVES);
function talkLines(m: Model): TalkLine[] {
  const many = m.chats.length > one(m, 'many');
  const isOn = (id: string) => id === m.hov || id === m.sel;
  // On the part that several talks share only the newest is drawn.
  const newest = new Map<Chat, number>();
  for (const q of m.talks.values()) {
    const lead = q.now && leadOf(q);
    if (lead) newest.set(lead, Math.max(newest.get(lead) ?? -Infinity, q.last));
  }
  const out: TalkLine[] = [];
  for (const t of m.talks.values()) {
    if (!talkIsOn(m, t)) continue;
    const last = latest(t);
    const shown = onItsWay(m, t) ? (t.list.at(-2) ?? last) : last;
    const [a, b] = shown ? [shown.from, shown.to] : [t.a, t.b];
    const [lead, hot] = [leadOf(t), isOn(t.key)];
    const all = talkCurves(m, a, b);
    // Among many chats an old talk between two that stand apart shows when one points at it, or at one of the two.
    const passing = !crossesTasks(m, t) && many && !t.now && !lead && !inLine(m, a, b) && (all.length > 1 || Math.abs(all[0]![0] - all[0]![2]) > 1);
    if (passing && !hot && ![t.a.id, t.b.id].some(isOn)) continue;
    const shares = lead && newest.get(lead)! > t.last && all.length > 1 && !(t.a === lead ? t.b : t.a).away;
    out.push({ t, way: shares ? (a === lead ? all.slice(1) : all.slice(0, -1)) : all, from: shown ? a : null, hot, lead, passing });
  }
  return out.sort((p, q) => p.t.last - q.t.last);
}
// Every line that is drawn between cards, as it is drawn.
function wiresOf(m: Model, known: Known, talks: readonly TalkLine[]): Map<string, Line & { passing?: boolean }> {
  const out = new Map<string, Line>();
  const put = (id: string, way: readonly Curve[]) => out.set(id, lineOf(id, way, known.lines.get(id)));
  for (const c of m.chats) if ((c.parent || c.his) && !m.loud.has(c.id)) put(c.parent ? pair(c, c.parent) : `you|${c.id}`, leadCurves(m, c));
  for (const t of m.jobs) put(t.id, jobCurves(m, t));
  for (const { id, way } of waysOf(m)) put(`heard ${id}`, way); // no words stand on a way
  for (const l of talks) if (l.t.now || l.hot || !l.lead) put(l.t.key, l.from ? headed(l.way, thick(m, { t: l.t, hot: false }), 1).line : l.way);
  return (known.lines = out);
}

/* ---------- what else stands there ---------- */

interface Thing {
  id: string; // whose it is
  box: Box;
  lane?: boolean; // only for its own words on the level line: between the names above and below, where all others have no room at all
}
function thingsOf(m: Model): Thing[] {
  const [H, Z] = [half(m), m.Z];
  const out: Thing[] = m.isles ? nameGround(m).map((b) => ({ id: 'you', box: [...b] as Box })) : [{ id: 'you', box: [hisX(m) - 64, hisY(m) - 40, hisX(m) + 64, hisY(m) + 62] }];
  for (const c of m.chats) {
    if (m.isles && c.vis < 0.3) continue;
    const put = (x0: number, y0: number, x1: number, y1: number) => out.push({ id: c.id, box: [c.x + x0, c.y + y0, c.x + x1, c.y + y1] });
    for (const b of ground(m, c)) put(...b);
    if (c.open > 0.02 && c.agents.length)
      for (const [x0, x1, up] of [[-c.ext.L, -H, level(m, 'lane') * Z], [H, c.ext.R, level(m, 'lane') * Z * (c.lane ?? 0)]] as const)
        for (const [y0, y1] of [[-c.wing.up, -up - ROOM], [34 + ROOM, c.wing.dn]] as const) if (x1 - x0 > 5 && y0 < y1) out.push({ id: c.id, lane: true, box: [c.x + x0, c.y + y0, c.x + x1, c.y + y1] });
    // Words beside the names at the left may go past the edge of the wing, and the count of a team at the right.
    if (c.open > 0.02 && !calm(m, c)) {
      if (winged(m, c, 'L')) for (const [y0, y1] of [[-c.wing.up, -40], [40, c.wing.dn]] as const) if (y0 < y1) put(-c.ext.L - 120, y0, -c.ext.L, y1);
      if (c.groups.length && winged(m, c, 'R')) put(c.ext.R, -c.wing.up, c.ext.R + 60, c.wing.dn);
    }
    const folded = c.open < 0.98 && ahead(c) ? foldedWords(m, c) : [];
    if (folded.length) put(H + 34, c.foldH + 8, H + 34 + Math.max(...folded.map((s) => width(m, s, one(m, 'type-small')))), c.foldH + 24 + (folded.length - 1) * 18 * Z);
  }
  for (const t of m.jobs) out.push({ id: t.id, box: groundOf(m, t) });
  for (const { frame: f, chats } of m.bunches) {
    const x = Math.min(...chats.map((c) => c.x - H));
    out.push({ id: '', box: [x, f.y, x + 2 * H, f.y + m.head] });
  }
  return out;
}
export const isHidden = (m: Model, a: Agent): boolean => a.app < 0.02 || a.hp === undefined || (a.chat.open < 0.02 && !isLive(a)) || (a.chat.open > 0.98 && !calm(m, a.chat) && !!a.indent && a.hp < 2);
// The dots at the right of a chat, and the names beside them, each as far as the wing goes.
function agentsOf(m: Model, c: Chat): Box[] {
  const out: Box[] = [];
  const names = c.open > 0.5;
  for (const a of c.agents) {
    if (a.sg < 0 || a.app < 0.5 || isHidden(m, a)) continue;
    out.push([a.gx - 4, a.gy - 4, a.gx + 4, a.gy + 4]);
    if (!names) continue;
    if (calm(m, c)) {
      if (a.note && (a.na ?? 0) > 0.02) out.push([a.gx, c.y + a.ny! - a.note.h / 2, c.x + c.ext.R, c.y + a.ny! + a.note.h / 2]);
    } else if (a.w! > 0.5) {
      const high = Math.max(8.5 * (a.nl ?? 1) + 4 * m.Z, a.hp! / 2 - 4);
      out.push([a.gx, a.y - high, c.x + c.ext.R, a.y + high]);
    }
  }
  return out;
}
export function inSight(m: Model, b: Box, [k, tx, ty]: Look = [m.k, m.tx, m.ty]): boolean {
  const [x0, y0, x1, y1] = [b[0] * k + tx, b[1] * k + ty, b[2] * k + tx, b[3] * k + ty];
  return y0 >= 8 && isClear(m, x0 - 8, y0, x1 + 8, y1, m.side) && y1 <= m.VH - 8 && !(x0 < m.top.right + 12 && y0 < m.top.bottom + 10); // small letters stand up to 4 above it
}

/* ---------- the words ---------- */

// Small letters are drawn a little larger than the map when one looks from far, so that one can read them.
const small = (m: Model, s: string, weight = 400) => width(m, s, one(m, 'type-small'), weight) * 1.09;
// Lines about equally long, and no more of them.
function even(m: Model, s: string, weight: number, room: number, most: number): string[] {
  const words = one(m, 'type-words');
  let out = wrap(m, s, words, weight, room, most);
  const all = out.join(' ');
  for (let r = room - 8; r >= 96 && out.length > 1; r -= 8) {
    const next = wrap(m, s, words, weight, r, most + 1);
    if (next.length > out.length || next.join(' ') !== all) break;
    out = next;
  }
  return out;
}
const cut = (l: readonly string[]) => !!l.at(-1)?.endsWith('…');
// All words of it, then all of them in a narrower block; what is said about them stands above or below. Then only the count.
function formsOf(m: Model, text: string, weight: number, about: string, above: boolean, colour: Colour, count: string): (Form | null)[] {
  const [Z, words, less] = [m.Z, one(m, 'type-words'), one(m, 'type-small')];
  const block = (lines: readonly string[], room: number): Form => {
    const says = wrap(m, about, less, 400, room, 2);
    const [n, o] = [lines.length * 20, says.length * 17];
    const rows = [
      ...lines.map((s, i): Row => ({ s, y: (15 + i * 20 + (above ? o : 0)) * Z, size: words, weight, colour })),
      ...says.map((s, i): Row => ({ s, y: (13 + i * 17 + (above ? 0 : n)) * Z, size: less, weight: 400, colour: 'ink3' })),
    ];
    return { size: [Math.max(...lines.map((l) => width(m, l, words, weight)), ...says.map((l) => small(m, l))), (n + o) * Z], rows };
  };
  const [all, slim] = [even(m, text, weight, 200, 3), even(m, text, weight, 140, 4)];
  return [
    text ? block(all, 200) : null,
    text && !cut(slim) && slim.length > all.length ? block(slim, 140) : null,
    count ? { size: [small(m, count), 17 * Z], rows: [{ s: count, y: 13 * Z, size: less, weight: 400, colour: 'ink3' }] } : null,
  ];
}
const titleOf = (m: Model, who: string, at: string, room: number): string[] => {
  const title = [...wrap(m, `${who},`, one(m, 'type-small'), 500, room / 1.09, 2)];
  if (small(m, `${title.at(-1)} ${at}`, 500) <= room) title.push(`${title.pop()} ${at}`);
  else title.push(at);
  return title;
};
const isAll = (title: readonly string[], who: string, at: string): boolean => title.length < 3 && title.join(' ') === `${who}, ${at}`;
const oneRow = (m: Model, s: string, colour: Colour = 'ink3', weight = 400, y = 13): Row => ({ s, y, size: one(m, 'type-small'), weight, colour });

// Words of an order stand beside this part only: beside the rest they would be read as those of another chat.
export const ownPart = (m: Model, c: Chat): Line => {
  const way = leadCurves(m, c);
  return lineOf(`own|${c.id}`, way.slice(ownFrom(m, c, way)));
};

// One of the two lies outside the window: who, as one says it beside the time of a message.
function lies(known: Known, { from, to }: Msg): string | null {
  const [a, b] = [known.outs.has(from.id), known.outs.has(to.id)];
  return a === b ? null : b ? `to ${short(to)}` : `from ${short(from)}`;
}

function itemsOf(m: Model, known: Known, talks: readonly TalkLine[], wires: ReadonlyMap<string, Line>, tips: Lettering['tips']): Item[] {
  const [H, Z] = [half(m), m.Z];
  const isOn = (id: string) => id === m.hov || id === m.sel;
  const out: Item[] = [];
  const kept = (id: string, is: string, make: () => (Form | null)[]) => {
    const had = known.forms.get(id);
    const all = had?.is === is ? had.all : make();
    known.forms.set(id, { is, all });
    return all.map((f) => f && { ...f, key: is });
  };
  const rankOf = (t: Talk) => (isOn(t.key) ? 3 : t.owed ? 2 : t.now ? 1 : 0);

  for (const { t, way, lead, passing } of talks) {
    const last = latest(t);
    if (!last) continue;
    const line = wires.get(t.key);
    const count = `${plural(t.count, 'message')}, ${t.owed ? since(m, t, last) : when(m, last.at)}`;
    const item = { rank: rankOf(t), at: t.last, who: [t.a, t.b] as const, of: t.key, passing };
    if (lead && !(t.a === lead ? t.b : t.a).away) {
      const own = alongLead(m, known, t, lead, last, count);
      if (own) {
        tips.set(t.key, { t, last, at: [own.x + 60, lineY(lead)], level: [own.x, own.end] });
        for (const [id, ways, after] of own.parts) out.push({ ...item, id, after, beside: [lead], line, own: ways, forms: [] });
      } else if (line) tips.set(t.key, { t, last, at: along(line, 0.5) });
      continue;
    }
    if (!line) continue;
    const colour: Colour = t.now ? 'ink' : 'ink2';
    const weight = t.now ? 500 : 400;
    const end = lies(known, last);
    const about = `${end ?? short(last.from)}, ${since(m, t, last)}`;
    const forms = kept(t.key, [last.at, last.text, weight, about, count, Z, m.KF].join('|'), () => formsOf(m, last.text, weight, about, false, colour, end ? '' : count));
    // The minute that a question waits is no other word.
    for (const f of forms) if (f) f.key = `${last.at}|${weight}|${end ?? ''}`;
    const s = way[0]!;
    const below = way.length === 1 && Math.abs(s[0] - s[6]) <= 1 && Math.abs(s[2] - s[0]) <= 1 && inLine(m, t.a, t.b);
    tips.set(t.key, { t, last, at: along(line, 0.5) });
    out.push({ ...item, id: t.key, beside: [t.a, t.b], line, forms, own: below ? () => between(m, known, t, last, s) : () => [] });
  }
  for (const c of m.roots) {
    const order = orderOf(m, c);
    if (!order || !c.his || c.vis < 0.05 || (isleOf(m, c)?.seen ?? 1) < 0.05) continue;
    const id = `you|${c.id}`;
    const lines = kept(id, [order.at, order.text, Z, m.KF].join('|'), () => formsOf(m, order.text, 400, `You, ${when(m, order.at)}`, true, 'ink', ''));
    out.push({ id, rank: 0, at: order.at, who: [c], of: 'you', beside: [c], passing: false, line: ownPart(m, c), forms: lines, own: () => asIsle(m, c, () => [...beforeCard(m, c, order)]) });
  }
  return out.filter((o) => !m.heard || isOnWay(m, o.of === 'you' ? o.id : o.of)).sort((p, q) => q.rank - p.rank || q.at - p.at);

  // What he told it last, on the level part of the line before its card.
  function* beforeCard(m: Model, c: Chat, order: Say): Iterable<Way> {
    const [wing, y, way] = [winged(m, c, 'L'), lineY(c), leadCurves(m, c)];
    const right = wing ? c.x - c.bow.L - 14 : c.x - H - 26;
    const [from, end] = [way[lastBend(way)]![0], way.at(-1)!];
    if (Math.abs(end[6] - c.x + H) > 1 || Math.abs(end[1] - y) > 1 || Math.abs(end[7] - y) > 1) return; // it comes in elsewhere
    const w = Math.min(wing ? mix(m, 228, 290) : mix(m, 240, 330), right - hisX(m) - one(m, 'him-r') - (m.roots.length > 3 ? 58 : Math.abs(y - hisY(m)) < 1 ? 40 : wide(m, 'fork') + 14), right - from - 14);
    if (w < 100) return;
    const words = one(m, 'type-words');
    const lines = wrap(m, order.text, words, 400, w, level(m, 'order'));
    const said = `You, ${when(m, order.at)}`;
    const top = y - 28 - lines.length * 20 * Z;
    const box: Box = [right - w, top, right - w + Math.max(small(m, said), ...lines.map((l) => width(m, l, words))), y - 11];
    const rows = [oneRow(m, said), ...lines.map((s, i): Row => ({ s, y: 14 + (i + 1) * 20 * Z, size: words, weight: 400, colour: 'ink' }))];
    const room: Box = m.cut ? [box[0], top, right, box[3]] : box;
    yield { place: { form: 0, side: 'own', u: 0 }, room, blocks: [{ to: right, id: `you|${c.id}`, key: `${order.at}|own`, of: 'you', who: [c], box, right: false, rows, whole: true, newest: true }] };
  }
}

// Below each other: the last words of each stand on his own side of the open line. After some quiet minutes it is closed.
function* between(m: Model, known: Known, t: Talk, last: Msg, s: Curve): Iterable<Way> {
  const [H, Z, less] = [half(m), m.Z, one(m, 'type-small')];
  const [x, top, bottom] = [s[0] + 25, Math.min(s[1], s[7]), Math.max(s[1], s[7])];
  const [upper, lower] = t.a.y < t.b.y ? [t.a, t.b] : [t.b, t.a];
  if (upper.listOn || m.far.some((f) => f.here === (f.below ? upper : lower))) return; // that stands there
  const room = 2 * H - 81;
  const large = isLarge(m, t, last);
  const all = plural(t.count, 'message');
  const blocks: Block[] = [];
  const newer = !t.now ? 'all' : last.from === upper ? 'up' : 'dn';
  const put = (id: string, key: string, y0: number, high: number, rows: Row[]) =>
    blocks.push({ id: `${t.key}:${id}`, key, of: t.key, who: [t.a, t.b], right: false, rows, whole: true, newest: id === newer, after: id === newer ? undefined : `${t.key}:${newer}`, box: [x, y0, x + Math.max(...rows.map((r) => (r.size === less ? small(m, r.s, r.weight) : width(m, r.s, r.size, r.weight)))), y0 + high] });
  // Its words, and one line about them.
  const say = (id: string, msg: Msg, newest: boolean, about: string, y: (high: number, size: number) => number) => {
    const o = saying(m, msg, room, large && msg === last, newest);
    const n = (o.lines.length - 1) * o.lh;
    const high = o.size + n + 20 * Z + 4;
    const end = lies(known, msg);
    const time = `, ${since(m, t, msg)}`;
    if (end) about = `${wrap(m, end, less, 400, room - small(m, time), 1)[0]}${time}`;
    put(id, `${o.key}|${end ?? ''}`, y(n, o.size) - o.size, high, [...o.lines.map((s, i): Row => ({ s, y: o.size + i * o.lh, size: o.size, weight: o.weight, colour: o.large || (t.now && msg === last) ? 'ink' : 'ink2' })), oneRow(m, about, 'ink3', 400, o.size + n + 20 * Z)]);
  };
  if (!t.now) say('all', last, false, `${all}, the last at ${when(m, last.at)}`, (n, size) => (top + bottom) / 2 - (n + 20 * Z - size * 0.7) / 2);
  else {
    let [from, to] = [top + 14 * Z, bottom - 14 * Z];
    const [up, dn] = [lastOf(t, upper), lastOf(t, lower)];
    if (up) {
      say('up', up, up === last, cap(since(m, t, up)), (_, size) => top + (20 + size) * Z);
      from = blocks.at(-1)!.box[3] - 4;
    }
    if (dn) {
      say('dn', dn, dn === last, cap(since(m, t, dn)), (n) => bottom - 40 * Z - n);
      to = blocks.at(-1)!.box[1];
    }
    if (up && dn && from + 8 > to) return;
    if (to - from > 40 * Z) put('all', 'open', (from + to) / 2 + 6 * Z - 13, 17, [oneRow(m, all)]);
  }
  // Its room may still open.
  if (blocks.some(({ box }) => box[1] < top + 2 || box[3] > bottom - 2)) return;
  yield { place: { form: 0, side: 'own', u: 0 }, blocks, room: [x - 59, top, x - 59 + 2 * H, bottom] };
}

// With the chat that leads it: along the level line, outside the wing, those of the last talk only. What the lead said stands above
// the line, the answer below it.
function alongLead(m: Model, known: Known, t: Talk, p: Chat, last: Msg, count: string): { x: number; end: number; parts: [id: string, ways: Item['own'], after?: string][] } | null {
  const c = p === t.a ? t.b : t.a;
  for (const q of m.talks.values()) if (q !== t && leadOf(q) === p && !(p === q.a ? q.b : q.a).away && q.list.length && (!!q.owed === !!t.owed ? q.last > t.last || (q.last === t.last && q.key > t.key) : !!q.owed)) return null;
  const [H, Z] = [half(m), m.Z];
  const words = one(m, 'type-words');
  const x = Math.max(p.x + H + 26, p.x + p.bow.R + (p.open < 0.98 ? TEAM + 5 : 14)); // folded its agents are dots without names: TEAM from the last one
  const py = lineY(p);
  const end = Math.min(...p.led.map((q) => q.x - H - (p.led.length === 1 && Math.abs(lineY(q) - py) < 1 ? 0 : wide(m, 'fork')))) - 14; // before the first line bends off
  const w = Math.min(330, end - x);
  const large = isLarge(m, t, last);
  // Folded, how many work for it stands there first.
  const folded = p.open < 0.98 ? foldedWords(m, p).length : 0;
  const low = Math.max(py + 22 * Z, folded ? p.y + p.foldH + 24 + folded * 18 * Z : -Infinity);
  function* ways(id: string, msg: Msg, above: boolean, after?: string): Iterable<Way> {
    const steps = function* (key: string, form: number, long: number, y0: number, y1: number, rows: Row[]): Iterable<Way> {
      for (let u = 0; x + u + long <= end; u += 24) {
        const box: Box = [x + u, y0, x + u + long, y1];
        const room: Box = [p.x + H, Math.min(y0, py - 36 * Z), end + 14, Math.max(y1, py + 36 * Z)];
        yield { place: { form, side: 'own', u }, room, blocks: [{ id, key: `${key}|${form}|${u}`, of: t.key, who: [t.a, t.b], box, right: false, rows, whole: form < COUNT, newest: msg === last, after }] };
      }
    };
    const newer = t.now && msg === last;
    const its = msg.from === p ? `to ${short(msg.to, p)}` : `from ${short(msg.from, p)}`;
    const who = known.outs.has(p.id) ? (lies(known, msg) ?? its) : its;
    // Whom and when, both whole: in two rows where one has no room, and never broken inside the time. Without its time an old answer
    // below a new order reads as the answer to that one.
    const title = titleOf(m, who, since(m, t, msg), w);
    const long = Math.max(...title.map((s) => small(m, s, 500)));
    const fits = isAll(title, who, since(m, t, msg)) && long <= w;
    const more = (title.length - 1) * 17 * Z;
    const head = (colour: Colour, weight: number) => title.map((s, i) => oneRow(m, s, colour, weight, 13 + i * 17 * Z));
    for (const [form, room] of [w, 140].entries()) {
      if (room > w || (!form && w < 130) || !msg.text || !fits) continue;
      let o = saying(m, msg, room, large && msg === last && !form, newer);
      if (form) {
        const lines = wrap(m, msg.text, words, o.weight, room, 4);
        if (cut(lines) || w <= room) continue;
        o = { ...o, lines };
      }
      const n = (o.lines.length - 1) * o.lh;
      const y = above ? py - 16 * Z - n : low + more + 22 * Z + o.size * 0.2;
      const yt = above ? y - o.lh - more - (o.size > words ? 1 : 0) : low;
      const colour: Colour = o.large || newer ? 'ink' : 'ink2';
      const rows = [...head(newer ? ((msg.from.vendor ?? 'ink2') as Colour) : 'ink3', newer ? 500 : 400), ...o.lines.map((s, i): Row => ({ s, y: y - yt + 13 + i * o.lh, size: o.size, weight: o.weight, colour }))];
      yield* steps(`${o.key}|${who}`, form, Math.max(long, ...o.lines.map((l) => width(m, l, o.size, o.weight))), yt - 13, y + n + 6, rows);
    }
    if (msg !== last) return;
    if (fits) yield* steps(`${last.at}|${who}`, COUNT, long, py - 28 * Z - more, py - 11 * Z, head('ink3', 400));
    // A number names nobody: only on the line to one chat.
    if (ahead(p) === 1) yield* steps(String(last.at), NUMBER, small(m, count), py - 28 * Z, py - 11 * Z, [oneRow(m, count, 'ink3', 400, 13 * Z)]);
  }
  const [up, dn] = winged(m, p, 'R') ? [last, null] : [lastOf(t, p), lastOf(t, c)];
  // The newest chooses first. Alone the older one would read as the last word.
  const both = [[`${p.id}:up`, up, true], [`${p.id}:dn`, dn, false]] as const;
  const first = both.find(([, msg]) => msg === last)![0];
  return {
    x,
    end,
    parts: both.flatMap(([id, msg, above]) => (msg ? [[id, () => ways(id, msg, above, id === first ? undefined : first), id === first ? undefined : first] as [string, Item['own'], string?]] : [])).sort((a, b) => Number(!!a[2]) - Number(!!b[2])),
  };
}

/* ---------- where they stand ---------- */

// Where all stands. The wings come last: when one looks nearer more names stand there, and they have other heights.
// lines: where a line comes in, and he is drawn, on a map that ends at rest: by hand nobody looks for a place because of that.
function numbers(m: Model): { cards: number[]; wings: number[]; lines: number[] } {
  const [cards, wings, lines] = [[m.him.x, m.him.y, m.Z * 100, m.level * 100, m.head], [] as number[], [hisX(m), hisY(m)]];
  for (const c of m.chats) {
    cards.push(c.x, c.y, c.h!, c.card.up, c.card.dn, c.foldH, c.open * 100, c.vis > 0.3 ? 100 : 0, elsewhere(c) ? 100 : 0);
    lines.push(lineY(c) - c.y);
    wings.push(c.ext.L, c.ext.R, c.bow.L, c.bow.R, c.wing.up, c.wing.dn);
  }
  for (const t of m.jobs) cards.push(t.x, t.y, t.vis > 0.3 ? 100 : 0);
  for (const t of m.isles?.all ?? []) cards.push(t.him.x, t.him.y);
  for (const { frame } of m.bunches) cards.push(frame.x, frame.y);
  return { cards, wings, lines };
}
function newsOf(m: Model, lines: readonly TalkLine[]): number[] {
  const out: number[] = [];
  for (const { t, from, passing } of lines) if (!passing) out.push(latest(t)?.at ?? 0, t.last, t.count, t.now ? 1 : 0, t.owed ? 1 : 0, from === t.a ? 1 : 0);
  for (const c of m.roots) out.push(c.order?.at ?? 0);
  return out;
}
const farthest = (a: readonly number[], b: readonly number[]): number => {
  if (a.length !== b.length) return Infinity;
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i]! - b[i]!));
  return most;
};
const begin = (): Known => ({ now: null, is: [], at: { cards: [], wings: [], lines: [] }, looked: null, places: new Map(), outs: new Set(), titles: new Map(), gone: new Set(), tried: '', lines: new Map(), forms: new Map(), reads: false, came: false, heard: null });

// Called once in each frame, before anything is drawn. By hand he slides along the left edge while the map moves: the words stand beside
// his lines as those were at rest, and paint.ts leaves out the words that a line of his meets then.
export function lettering(m: Model): Lettering {
  const slid = m.hisX;
  if (rests(m)) m.restX = slid;
  else m.hisX = m.restX;
  const out = letters(m);
  m.hisX = slid;
  return out;
}
function letters(m: Model): Lettering {
  const known = (viewOf(m).lettering ??= begin());
  if (known.heard !== m.heard) [known.heard, known.now, known.looked] = [m.heard, null, null];
  const at = numbers(m);
  const by = Math.max(farthest(at.cards, known.at.cards), farthest(at.wings, known.at.wings), farthest(at.lines, known.at.lines));
  known.at = at;
  const still = !m.held && !m.dropped && (!m.moving || !m.alive || by <= STILL * m.dt);
  const talks = talkLines(m);
  const news = newsOf(m, talks);
  // Pressed Fit, or in a window of another size, or the side opened or shut: what stood outside may stand inside now.
  const window = `${m.VW} ${m.VH} ${m.side} ${m.foot}`;
  const { looked } = known;
  // One came near enough to read: the lines go around fewer words from the next frame on (paths.ts).
  const [reads, came] = [m.near >= 0.5, known.came];
  known.came = reads !== known.reads;
  known.reads = reads;
  // By hand they are named as before: no words change because he moves the map.
  const outs = !rests(m) ? known.outs : new Set(closes(m) ? m.chats.filter((c) => c.inside < 0.5).map((c) => c.id) : []);
  const lie = [...outs].join();
  const look = still && reads && (!looked || known.gone.size > 0 || (rests(m) && (!looked.fits || looked.window !== window || looked.outs !== lie || farthest(at.lines, looked.at.lines) > CHANGED)) || farthest(news, looked.news) > 0 || farthest(at.cards, looked.at.cards) > CHANGED || (m.k === looked.k && farthest(at.wings, looked.at.wings) > CHANGED));
  const passing = talks.filter((l) => l.passing).map((l) => l.t.key).join();
  const tries = !look && still && reads && known.tried !== passing;
  const is = [m.now, rests(m) ? 1 : 0, reads ? 1 : 0, came ? 1 : 0, ...news];
  if (known.now && !look && !tries && by === 0 && farthest(is, known.is) === 0 && known.tried === passing && known.now.lines.every((l, i) => l.t === talks[i]!.t && l.hot === talks[i]!.hot)) return known.now;
  known.is = is;
  if (known.came) m.moving = true;
  const moved = !looked || farthest(at.cards, looked.at.cards) > CHANGED;
  if (look) [known.looked, known.outs] = [{ at, k: m.k, news, fits: rests(m), window, outs: lie }, outs];
  if (still) known.tried = passing;
  known.now = placed(m, known, talks, look, look || tries, moved);
  if (known.gone.size && !m.held) m.moving = true; // they come back in the next frame that stands still
  return known.now;
}

function placed(m: Model, known: Known, talks: TalkLine[], look: boolean, tries: boolean, moved: boolean): Lettering {
  const { places, gone } = known;
  const wires = wiresOf(m, known, talks);
  const tips: Lettering['tips'] = new Map();
  const items = itemsOf(m, known, talks, wires, tips);
  const things = thingsOf(m);
  // Places that he sees come first. By hand what has its place out of sight keeps it, unless a card stands elsewhere now.
  const goal: Look = m.auto && look ? wanted(m) : (m.aim ?? [m.k, m.tx, m.ty]);
  const seen = (b: Box) => inSight(m, b, goal);
  const leaves = look && (rests(m) || moved);
  if (look) {
    gone.clear();
    // Of who is gone nothing is kept.
    for (const all of [places, known.forms]) for (const id of all.keys()) if (!m.talks.has(id) && !m.byId.has(id.replace(/^you\||:(up|dn)$/g, ''))) all.delete(id);
  }
  const passing = new Set(talks.filter((l) => l.passing).map((l) => l.t.key));
  const lasting = [...wires.values()].filter((l) => !passing.has(l.id));
  const passes = [...wires.values()].filter((l) => passing.has(l.id));
  const blocks: Block[] = [];
  const [hits, rooms, levels]: [Hit[], Hit[], Hit[]] = [[], [], []];
  const show = (o: Item, some: readonly Block[], nameless = false) => {
    const others = passes.filter((l) => l.id !== o.line?.id);
    if (o.passing || !some.some((b) => others.some((l) => meets(l, b.box, KEPT, o.line)) || (nameless && !isAlone(b.box, others)))) blocks.push(...some);
  };

  // First those in a room of their own. What takes that room sends them to look for a place like all others.
  const own: Thing[] = [];
  const rest: Item[] = [];
  const stood = new Set<string>(); // with all their words
  for (const o of items) {
    if (gone.has(o.id)) continue;
    if (o.after && !stood.has(o.after)) {
      if (look) places.delete(o.id);
      else if (places.has(o.id)) gone.add(o.id);
      continue;
    }
    const had = places.get(o.id);
    const whose = new Set<string>([o.of, ...o.beside.map((c) => c.id)]);
    const owner = o.of === 'you' ? o.id : o.of;
    const others = [...things.filter((b) => (b.lane ? o.beside.length === 1 && whose.has(b.id) : !whose.has(b.id))), ...own.filter((b) => b.id !== owner)];
    const lines = lasting.filter((l) => l.id !== o.line?.id);
    const team = look && o.beside.length === 1 && o.of !== 'you' ? agentsOf(m, o.beside[0]!) : [];
    const free = (some: readonly Block[], card: number) => some.every((b) => !team.some((t) => over(b.box, t, TEAM)) && !others.some((t) => over(b.box, t.box, card)) && !(o.line && meets(o.line, b.box, WIRE - 1)) && !lines.some((l) => meets(l, b.box, WIRE - 1, o.line)));
    let got: Way | undefined;
    if (had?.side === 'own') for (const way of o.own()) if (way.place.form === had.form && way.place.u === had.u && free(way.blocks, KEPT)) got = way;
    // What it has is kept, unless there is room for more of its words.
    if (look && got?.place.form !== 0)
      for (const way of o.own()) {
        if (got && way.place.form >= got.place.form) break;
        if (!free(way.blocks, ROOM)) continue;
        got = way;
        break;
      }
    if (got) {
      if (look) places.set(o.id, got.place);
      const { room } = got;
      own.push({ id: owner, box: room });
      show(o, got.blocks);
      if (got.place.form < COUNT) stood.add(o.id);
      if (o.id === o.of) rooms.push([o.of, room[0] + 20, room[1] + 4, room[2] - room[0] - 20, room[3] - room[1] - 8]);
    } else if (o.forms.length) rest.push(o);
    else if (look) places.delete(o.id);
    else if (had) gone.add(o.id);
  }

  // Then all others, beside their line.
  const boxOf = (o: Item, p: Place | undefined): Box | null => (p && p.side !== 'own' && o.line && o.forms[p.form] ? boxAt(o.line, p as { u: number; side: Side }, o.forms[p.form]!.size) : null);
  const taken: Box[] = [...things.filter((t) => !t.lane), ...own].map((t) => t.box);
  for (const [i, o] of rest.entries()) {
    if (!o.line) continue;
    const had = places.get(o.id);
    const there = { boxes: taken, lines: lasting.filter((l) => l.id !== o.line!.id) };
    const kept = boxOf(o, had);
    let place = kept && stands(kept, there, o.line) && (had!.form !== COUNT || isAlone(kept, there.lines)) ? had! : null;
    const point = had && along(o.line, had.u);
    const hidden = leaves && !!kept && !(seen(kept) && seen([...point!, ...point!]));
    if ((o.passing ? tries && !place : look) && (!place || place.form > 0 || hidden)) {
      const later = rest.slice(i + 1).map((q) => boxOf(q, places.get(q.id))).filter((b) => b !== null);
      const next = placeOf(o.line, o.forms.map((f, n) => (f && (!place || n < place.form || hidden) ? f.size : null)), there, later, seen, COUNT);
      const better = !next || !place || (seen(boxOf(o, next)!) ? next.form < place.form || hidden : next.form < place.form && !seen(kept!));
      if (next && better) place = next;
      if (place) places.set(o.id, place);
      else places.delete(o.id);
    } else if (!place && had && !o.passing) gone.add(o.id);
    const box = place && boxOf(o, place);
    if (!box) continue;
    taken.push(box);
    const { rows, key } = o.forms[place!.form]!;
    show(o, [{ id: `${o.id}:by`, key: `${key}|${place!.form}|${place!.u}|${place!.side}`, of: o.of, who: o.who, box, right: place!.side === 'left', rows, whole: place!.form < COUNT, newest: true }], place!.form === COUNT);
  }

  // An arrow from nobody: one of the two is outside, and nothing of what they said has its place in sight.
  if (!rests(m)) known.titles.clear();
  else for (const { t, from, lead, hot } of talks) {
    const line = wires.get(t.key);
    const last = latest(t);
    const who = last && lies(known, last);
    const had = known.titles.get(t.key);
    known.titles.delete(t.key);
    if (!line || !who || (m.heard && !isOnWay(m, t.key)) || (lead && !t.now && !hot) || blocks.some((b) => b.of === t.key && inSight(m, b.box, goal))) continue;
    const at = since(m, t, last);
    const forms = [Infinity, 150].map((room) => titleOf(m, who, at, room)).filter((s) => isAll(s, who, at)).map((s) => ({ s, size: [Math.max(...s.map((l) => small(m, l, 500))), s.length * 17 * m.Z] as const }));
    const there = { boxes: taken, lines: lasting.filter((l) => l.id !== t.key) };
    const holds = had && forms[had.form] && stands(boxAt(line, had, forms[had.form]!.size), there, line) && inSight(m, boxAt(line, had, forms[had.form]!.size), goal);
    const spot = holds ? had : look ? fromEdge(line, !known.outs.has((from ?? t.a).id), forms.map((f) => f.size), there, seen) : null;
    if (!spot) continue;
    known.titles.set(t.key, spot);
    const { s, size } = forms[spot.form]!;
    const box = boxAt(line, spot, size);
    taken.push(box);
    blocks.push({ id: `${t.key}:edge`, key: `${last.at}|${who}|${spot.u}|${spot.side}|${spot.form}`, of: t.key, who: [t.a, t.b], box, right: spot.side === 'left', rows: s.map((l, i) => oneRow(m, l, 'ink3', 400, (13 + i * 17) * m.Z)), whole: false, newest: true });
  }

  // He points at the line itself as well, from 12 behind one card to 12 before the other. First its middle: there the keyboard finds it.
  const r = 12;
  const touch = (id: string, line: Line, [ex, ey]: readonly [number, number]) => {
    const long = longOf(line);
    const put = (u: number, high: number) => {
      const [x, y] = along(line, u);
      hits.push([id, x - r, y - high, 2 * r, 2 * high]);
    };
    put(0.5, 2 * r);
    // The line ends where its head begins.
    const [x, y] = along(line, 1);
    const end = Math.min(long, long + Math.hypot(ex - x, ey - y) - r);
    const n = Math.ceil((end - r) / (1.4 * r));
    for (let i = 0; i <= n && end > r; i++) put((r + ((end - r) * i) / n) / long, r);
  };
  // An order whose words have no place: beside all that its chat has alone of the line.
  const orders: Lettering['orders'] = new Map();
  for (const { id, of, who: [c], line } of items) {
    if (of !== 'you' || places.has(id) || !line) continue;
    orders.set(id, { c, own: line });
    touch(id, line, along(line, 1));
  }
  for (const { t, lead, way } of talks) {
    const line = wires.get(t.key);
    if (line && way.length) touch(t.key, line, way.at(-1)!.slice(6) as [number, number]);
    const level = lead && tips.get(t.key)?.level;
    if (level) levels.push([t.key, level[0], lineY(lead) - 12, Math.max(72, level[1] - level[0]), 24]);
  }
  return { lines: talks, blocks, hits, rooms, levels, tips, orders };
}

// What shows now: old words go, then the new ones come.
export function shownNow(m: Model, blocks: readonly Block[]): Shown[] {
  const next = new Map(blocks.map((b) => [b.id, b]));
  const goes: Box[] = [];
  for (const [id, o] of m.sayings) {
    const block = next.get(id);
    const stays = block?.key === o.block.key;
    const a = !m.alive ? Number(stays) : stays ? Math.min(1, o.a + m.dt * IN) : o.a - m.dt * OUT;
    if (a !== o.a) m.moving = true;
    if (stays) m.sayings.set(id, { block, a });
    else if (a > 0) {
      m.sayings.set(id, { ...o, a });
      goes.push(o.block.box);
    } else m.sayings.delete(id);
  }
  for (const b of blocks) {
    if (m.sayings.has(b.id)) continue;
    if (m.alive) m.moving = true;
    if (!goes.some((g) => over(g, b.box, KEPT))) m.sayings.set(b.id, { block: b, a: m.alive ? 0 : 1 });
  }
  return [...m.sayings.values()];
}
