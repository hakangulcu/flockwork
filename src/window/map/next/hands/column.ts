// Where the cards stand, as arithmetic only: how high each is in each column, what he placed, his groups and who stood above whom
// go in; places come out. Three rules: what he put down stands still. All others keep the order that he sees, and go only as far
// as they are touched. In a group nobody above moves. In px of the map; the middle one of his column stands at height 0.
import type { Id } from '../../../../shared/protocol';
import type { Spot } from '../../arrange';

// of: the group with a frame that it belongs to; frame: it is that frame. A frame lies on nothing but what stands in it.
export type Box = readonly [x0: number, y0: number, x1: number, y1: number, of?: Id, frame?: true];
export const ROOM = 34; // px between two that he put somewhere
const NEAR = 0.6; // px: so much nearer is no fault
const LEVEL = 12; // px: middles so near to each other say nothing about who stands above

export interface Kin {
  id: Id;
  kids: readonly Kin[];
}
// A chat as it is laid out. Its boxes are seen from the middle of its card: the card with what hangs on it comes first, then its wings.
export interface Unit extends Kin {
  kids: readonly Unit[];
  boxes: readonly Box[];
  left: number; // how far its ground goes to the left
  reach: number; // how far behind its middle the column of those it leads begins
  h: number; // of the card alone
  frame?: { pad: number; head: number; foot: number }; // it stands with all whom it leads in a frame: px around them, and more above and below
}
export interface Bunched {
  id: Id;
  chats: readonly Id[];
  fixed?: true; // they stand in this order, at the place of the first
}
export type Wider = readonly [left: number, right: number, below: number];
export interface Plan {
  roots: readonly Unit[];
  out?: ReadonlySet<Id>; // whom he put out of the frame of their group: they stand here among the roots, and keep no room
  wide?: ReadonlyMap<Id, Wider>; // how much larger a frame is, by the one that leads it: one of it stands beside its place
  mid: { id: Id; y: number } | null; // who stands in the middle of his column, and how high
  half: number; // of the width of a card
  places: ReadonlyMap<Id, Spot>; // the upper left corner of a card that he put down
  groups: readonly Bunched[];
  head: number; // for the name of a group
  gap: number; // px between two
  you: { left: number; card: number; r: number; foot?: number }; // he himself: how far before the ground and before the cards of his column, how large, and what the words below him take
  talks: ReadonlyMap<string, number>; // px that two need below each other for what they say, by a|b
  sides?: Columns | null; // his own column stands in one or two, each from above; none: around the one in the middle
}
// Who stands in the second one. top: where both begin. x: the middle of the second one stands at least so far to the right. lane: between them.
export interface Columns {
  second: { has(id: Id): boolean };
  top: number;
  x: number;
  lane: number;
}

/* ---------- who stands in which column ---------- */

export interface Entry {
  id: Id;
  group: Id | null; // a group in which he placed nothing: it stands in the column
  first: boolean; // the name of the group stands above it
}
// By the chat that leads the column; '': his own. Also those that he placed: each of them has a room in its column.
export type Rows = ReadonlyMap<Id | '', readonly Entry[]>;

// Whom he placed: also who is in a group with one of them.
export const hisOf = (places: Pick<Plan['places'], 'has' | 'keys'>, groups: readonly Bunched[]): ReadonlySet<Id> => new Set([...places.keys(), ...groups.filter((g) => g.chats.some((id) => places.has(id))).flatMap((g) => g.chats)]);

// A group stands at the place of that one of its chats that is nearest to the middle, his own first.
export function rowsOf(roots: readonly Kin[], mid: Id | null, his: { has(id: Id): boolean }, groups: readonly Bunched[]): Rows {
  const rank = new Map<Id, readonly number[]>(); // in the order of the app
  const by = new Map<Id | '', readonly Kin[]>([['', roots]]);
  const walk = (row: readonly Kin[], far?: number): void =>
    row.forEach((c, i) => {
      const off = far === undefined ? Math.abs(i - Math.max(0, roots.findIndex((r) => r.id === mid))) : Math.abs(i - (row.length - 1) / 2);
      rank.set(c.id, [far === undefined ? 0 : 1, far ?? off, off, rank.size]);
      by.set(c.id, c.kids);
      walk(c.kids, far ?? off);
    });
  walk(roots);
  const nearer = (a: Id, b: Id): number => rank.get(a)!.map((v, i) => v - rank.get(b)![i]!).find((d) => d) ?? 0;
  const all = groups.filter((g) => g.chats.length).map((g) => (g.fixed ? { id: g.id, at: g.chats[0]!, chats: [...g.chats] } : { id: g.id, at: [...g.chats].sort(nearer)[0]!, chats: [...g.chats].sort((a, b) => rank.get(a)![3]! - rank.get(b)![3]!) }));
  const there = new Set<Id>(); // groups that stand somewhere: none stands twice
  const block = (g: (typeof all)[number]): Entry[] => {
    if (there.has(g.id)) return [];
    there.add(g.id);
    const first = g.chats.find((id) => !his.has(id)) ?? g.chats[0];
    return g.chats.map((id) => ({ id, group: g.id, first: id === first }));
  };
  const rows = new Map<Id | '', Entry[]>();
  const visit = (lead: Id | ''): void => {
    if (rows.has(lead)) return;
    const row = by.get(lead)!.flatMap((c): Entry[] => {
      const g = all.find((x) => x.chats.includes(c.id));
      return !g ? [{ id: c.id, group: null, first: false }] : g.at === c.id ? block(g) : [];
    });
    rows.set(lead, row);
    for (const e of row) visit(e.id);
  };
  visit('');
  // Two groups can each wait for a chat in the other one: then one stands below his own.
  for (const g of all) {
    if (there.has(g.id)) continue;
    rows.get('')!.push(...block(g));
    for (const id of g.chats) visit(id);
  }
  return rows;
}

/* ---------- as close as they can ---------- */

const over = (a: Box, ax: number, b: Box, bx: number, room = ROOM): boolean => a[0] + ax < b[2] + bx + room && b[0] + bx < a[2] + ax + room && !((a[5] || b[5]) && a[4] === b[4]);
interface Node {
  id: Id;
  u: Unit;
  x: number;
  y: number;
  boxes: readonly Box[]; // also the name of its group
  lead: Node | null;
  group: Id | null;
  all: Node[]; // it, and whom it leads
}
interface Frame {
  p: Plan;
  rows: Rows;
  units: ReadonlyMap<Id, Unit>;
  packed: Set<Id>; // who has a place already: whatever the rows say, this comes to an end
}
const framed = (p: Plan, all: readonly Node[], { x, y, id, u }: Node): Box => {
  const { pad, head, foot } = u.frame!;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const n of all) if (n.u.boxes[0]![4] === id) for (const b of n.boxes) [x0, y0, x1, y1] = [Math.min(x0, n.x + b[0]), Math.min(y0, n.y + b[1]), Math.max(x1, n.x + b[2]), Math.max(y1, n.y + b[3])];
  const [left, right, below] = p.wide?.get(id) ?? [0, 0, 0];
  return [x0 - x - pad - left, y0 - y - head, x1 - x + pad + right, y1 - y + pad + foot + below, id, true];
};
const wider = (all: readonly Box[], x0: number, x1: number): Box[] => all.map((b) => (b[5] ? [Math.min(b[0], x0), b[1], Math.max(b[2], x1), b[3], b[4], true] : b));
// Two that talk have the room of their talk between them, when nobody stands there and they stand exactly below each other.
const talk = (p: Plan, a: Id, b: Id): number => p.talks.get(a < b ? `${a}|${b}` : `${b}|${a}`) ?? 0;
const between = (p: Plan, a: Node | Thing, b: Node | Thing): number => (Math.abs(a.x - b.x) < 1 && talk(p, a.id, b.id)) || p.gap;

// How far one has to go to stand as near to those that stand already as the room lets it, on that side of all of them.
function near(p: Plan, one: readonly Node[], there: readonly Node[], way: 1 | -1): number {
  let y = -Infinity;
  for (const n of one) {
    let last: Node | null = null;
    for (const t of there) if (over(n.boxes[0]!, n.x, t.boxes[0]!, t.x) && (!last || way * (t.y - last.y) > 0)) last = t;
    for (const t of there)
      for (const a of n.boxes)
        for (const b of t.boxes) {
          if (!over(a, n.x, b, t.x)) continue;
          const gap = t === last && a === n.boxes[0] && b === t.boxes[0] ? between(p, t, n) : p.gap;
          y = Math.max(y, way > 0 ? t.y + b[3] + gap - a[1] - n.y : a[3] + n.y + gap - t.y - b[1]);
        }
  }
  return y === -Infinity ? 0 : way * y;
}
// All of one column, from above, each with whom it leads. at: who holds his place, and where; none: they stand around 0.
function pack(f: Frame, lead: Id | '', x: number, at?: { id: Id; y: number }): Node[] {
  const { p } = f;
  const entries = (f.rows.get(lead) ?? []).filter((e) => !f.packed.has(e.id));
  for (const e of entries) f.packed.add(e.id);
  const sides = (!lead && p.sides) || null;
  const isSecond = (id: Id) => !!sides?.second.has(id);
  const row = entries.map((e) => {
    const u = f.units.get(e.id)!;
    const me: Node = { id: e.id, u, x: x + u.left, y: 0, boxes: u.boxes, lead: null, group: e.group, all: [] };
    const all = (me.all = [me, ...pack(f, e.id, me.x + u.reach)]);
    for (const n of all.slice(1)) n.lead ??= me;
    if (u.frame) me.boxes = [...me.boxes, framed(p, all, me)];
    return { me, all, e };
  });
  if (!row.length) return [];
  const edges = (all: readonly Node[]): [number, number] => [Math.min(...all.flatMap((n) => n.boxes.map((b) => n.x + b[0]))), Math.max(...all.flatMap((n) => n.boxes.map((b) => n.x + b[2])))];
  const columns = [false, true].map((second) => row.filter(({ me }) => isSecond(me.id) === second));
  // The frames of a column are all as wide as the widest of them.
  for (const col of columns) {
    if (!col.some(({ me }) => me.boxes.some((b) => b[5]))) continue;
    const [x0, x1] = edges(col.filter(({ me }) => me.boxes.some((b) => b[5])).flatMap(({ all }) => all));
    for (const { me } of col) me.boxes = wider(me.boxes, x0 - me.x, x1 - me.x);
  }
  for (const { me, e } of row) {
    if (!e.first) continue;
    const top = Math.min(...me.boxes.map((b) => b[1]));
    const edge = Math.min(...entries.filter((o) => o.group === e.group).map((o) => f.units.get(o.id)!.left)) - me.u.left; // of the card farthest to the left
    me.boxes = [...me.boxes, [edge - p.half, top - p.head, edge + p.half, top]];
  }
  if (sides) {
    if (columns[0]!.length && columns[1]!.length) {
      const by = Math.max(edges(columns[0]!.flatMap(({ all }) => all))[1] + sides.lane - edges(columns[1]!.flatMap(({ all }) => all))[0], sides.x);
      for (const { all } of columns[1]!) for (const n of all) n.x += by;
    }
    for (const col of columns) stack(p, col, sides.top);
    return row.flatMap((r) => r.all);
  }
  const there: Node[] = [];
  const put = ({ all }: (typeof row)[number], y: number) => {
    for (const n of all) n.y += y;
    there.push(...all);
  };
  const i0 = at ? row.findIndex((r) => r.me.id === at.id) : 0;
  put(row[i0]!, at?.y ?? 0);
  for (let i = i0 + 1; i < row.length; i++) put(row[i]!, near(p, row[i]!.all, there, 1));
  for (let i = i0 - 1; i >= 0; i--) put(row[i]!, near(p, row[i]!.all, there, -1));
  const all = row.flatMap((r) => r.all);
  if (!at) {
    const own = (me: Node) => (me.u.frame ? me.boxes : me.u.boxes); // without the name of a group
    const [top, end] = [Math.min(...row.flatMap(({ me }) => own(me).map((b) => me.y + b[1]))), Math.max(...row.flatMap(({ me }) => own(me).map((b) => me.y + b[3])))];
    for (const n of all) n.y -= (top + end) / 2;
  }
  return all;
}

// From above, each as near to the one before as the room lets it.
function stack(p: Plan, row: readonly { me: Node; all: readonly Node[] }[], top: number): void {
  const there: Node[] = [];
  for (const { me, all } of row) {
    const y = there.length ? near(p, all, there, 1) : top - me.y - ends(me.boxes)[0];
    for (const n of all) n.y += y;
    there.push(...all);
  }
}

/* ---------- rooms ---------- */

// A card that he placed keeps its room in its column while it covers a part of the place where it stood. That is settled when he
// lets go. spot: another one when he put it elsewhere; from: where it stood when he took it.
export interface Took {
  spot: string;
  from: Spot;
  gone: boolean;
}
// Who holds the middle of a column, and how high it stands as seen from the one that leads it.
interface Holder {
  id: Id;
  y: number;
}
// Rooms that he gave up: only the cards of that column come nearer to the one in the middle, which stands still. The next one takes
// the place of the one that went, at most, and those behind it go no farther. Returns who holds the middle of each column.
function close(p: Plan, nodes: readonly Node[], his: ReadonlySet<Id>, gone: { has(id: Id): boolean }, was: Laid | null, lead: Id | '', y0: number, mid?: Id): Map<Id | '', Holder> {
  const out = new Map<Id | '', Holder>();
  const visit = (row: readonly Node[], lead: Id | '', y0: number, mid?: Id): void => {
    if (!row.length) return;
    const stays = (n: Node | undefined) => !!n && !gone.has(n.id);
    if (!lead && p.sides) {
      // From above: who goes leaves no room.
      for (const second of [false, true]) stack(p, row.filter((n) => p.sides!.second.has(n.id) === second && stays(n)).map((me) => ({ me, all: me.all })), p.sides.top);
      const first = row.find((n) => stays(n) && !p.sides!.second.has(n.id)) ?? row.find(stays);
      if (first) out.set(lead, { id: first.id, y: first.y });
      for (const n of row) if (!his.has(n.id)) visit(n.all.filter((q) => q.lead === n), n.id, n.y);
      return;
    }
    let m = mid === undefined ? -1 : row.findIndex((n) => n.id === mid);
    if (m < 0) m = (row.length - 1) >> 1;
    // Did one of them leave, then who holds the middle stands still from then on. Did that one leave, then the one above it holds it
    // where it stands now: so no gap that closed opens again.
    if (row.some((n) => !stays(n))) {
      const old = was?.holds.get(lead);
      const known = row.findIndex((n) => n.id === old?.id);
      if (known >= 0) m = known;
      if (!stays(row[m])) m = row.slice(0, m).findLastIndex(stays);
      if (m < 0) m = row.findIndex(stays);
      if (m < 0) return;
      const { id, y } = row[m]!;
      const stood = was?.own.get(id);
      const to = id === old?.id ? old.y : stood === undefined ? y - y0 : stood - (lead ? (was!.own.get(lead) ?? was!.at.get(lead)?.y ?? y0) : 0);
      for (const n of row) for (const q of n.all) q.y += y0 + to - y;
    }
    out.set(lead, { id: row[m]!.id, y: row[m]!.y - y0 });
    const seat = row.map((n) => n.y);
    for (const way of [1, -1] as const) {
      const there = [...row[m]!.all];
      const edge = (k: number) => (way > 0 ? seat[k]! + ends(row[k]!.boxes)[0] : -seat[k]! - ends(row[k]!.boxes)[1]);
      let most = 0;
      for (let k = m + way; row[k]; k += way) {
        const n = row[k]!;
        if (stays(n)) {
          const y = most && way * near(p, n.all, there, way);
          if (y < 0) for (const q of n.all) q.y += way * Math.max(-most, y);
          there.push(...n.all);
        } else if (row[k + way]) most += Math.max(0, edge(k + way) - edge(k));
      }
    }
    for (const n of row) if (!his.has(n.id)) visit(n.all.filter((q) => q.lead === n), n.id, n.y);
  };
  visit(nodes.filter((n) => !n.lead), lead, y0, mid);
  return out;
}

/* ---------- around what he placed ---------- */

// What stands: a card that he put down, a group of them, or one that such a card leads.
interface Thing {
  key: string; // another one when he put it elsewhere
  id: Id;
  x: number;
  y: number; // the middle of its cards
  cards: readonly Box[]; // on the map
  boxes: readonly Box[];
  along: readonly string[]; // what it goes along with: who leads it, up to what he placed
  low: number; // how much lower it stands than he saw it when he let go
}
// What goes down because there is too little room between two that stand: the lower one of the two. By its key; for what he placed: by
// how much, with all whom it leads; for one that a placed one leads: how high it stands at least.
type Lowered = ReadonlyMap<string, number>;
// How it is when nothing goes down: who stands above what, and how high each of them stands.
interface First {
  sides: Sides;
  highs: ReadonlyMap<string, number>;
}
type Out = Pick<Laid, 'sides' | 'past'> & { lowered: Lowered | null; more: [key: string, by: number] | null; tight: boolean }; // lowered: null: nobody may go down. more: who has to go down too
// Who stood above what he placed. It is settled when he lets go, by what he sees then, and kept while the map is open.
export type Sides = Map<string, Map<Id, boolean>>;
export interface Laid {
  at: ReadonlyMap<Id, Spot>; // the middle of each card
  free: ReadonlySet<Id>; // whom the app placed
  holds: ReadonlyMap<Id | '', Holder>; // the middle of each column
  took: ReadonlyMap<Id, Took>; // whom he placed
  blocks: readonly Bunched[]; // the groups that stand in a column, or stood there when he took them: there they have their rooms
  own: ReadonlyMap<Id, number>; // how high each stands before it gives way to what he placed
  him: Spot;
  frames?: ReadonlyMap<Id, Box>; // on the map, by who leads each: all around those that stand in it
  out?: ReadonlySet<Id>; // whom he put out of theirs
  rooms: ReadonlyMap<Id, Spot>; // where one whom he placed would stand, seen from who leads it
  second?: number; // where the second column begins, seen from the first
  sides: Sides;
  past: Sides; // the same after some had to go past a card because there was no room between two
  his: readonly { key: string; group: Id | null; spots: readonly string[]; y: number; by: number; above: boolean; turn: number }[]; // what he placed, from above; turn: whom he placed first has the lowest one; by: how much lower than there it stands; above: than he himself
}

const move = (b: Box, x: number, y: number): Box => (b[4] === undefined ? [b[0] + x, b[1] + y, b[2] + x, b[3] + y] : [b[0] + x, b[1] + y, b[2] + x, b[3] + y, b[4], b[5]]);
const ends = (all: readonly Box[]): [number, number] => [Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[3]))];
const middle = (all: readonly Box[]): number => (ends(all)[0] + ends(all)[1]) / 2;
// How far down it has to go until nothing of it lies on what stands there.
export function down(own: readonly Box[], there: readonly Box[]): number {
  let y = 0;
  for (let n = 0; n < 500; n++) {
    let more = 0;
    for (const o of own) for (const t of there) if (over(o, 0, t, 0, ROOM - NEAR) && o[1] + y < t[3] + ROOM - NEAR && t[1] < o[3] + y + ROOM - NEAR) more = Math.max(more, t[3] + ROOM - o[1] - y);
    if (!more) break;
    y += more;
  }
  return y;
}

// What he placed and what comes with it: how far it goes until nothing of it lies on what stands there, nor nearer to him than ROOM.
// He himself never moves: what is let go on him goes directly above or below him, its middle decides. Is that side taken, the other.
// all: also what gives way to it.
function clear(own: readonly Box[], above: boolean, him: Box, there: readonly Box[], all = there): number {
  const beside = own.filter((o) => over(o, 0, him, 0, ROOM - NEAR));
  let by = 0;
  if (beside.some((o) => o[1] < him[3] + ROOM - NEAR && him[1] < o[3] + ROOM - NEAR)) {
    const [up, dn] = [him[1] - ROOM - ends(beside)[1], him[3] + ROOM - ends(beside)[0]];
    const [first, other] = above ? [up, dn] : [dn, up];
    const free = (d: number) => !down(own.map((b) => move(b, 0, d)), all);
    by = free(first) || !free(other) ? first : other;
  }
  return by + down(own.map((b) => move(b, 0, by)), [...there, him]);
}
// Where he himself stands: before his column, in its middle. From the first card that he places he stands still, for whoever comes,
// goes or grows: only a wing that needs the room moves him to the left, and he does not come back. When the map opens nobody has
// seen him yet: then he gives way to what is placed, and takes the free height that is nearest to the middle.
function himIn(p: Plan, own: readonly Node[], stacks: readonly Stack[], was: Laid | null): Spot {
  const x = Math.min(Math.min(...own.map((q) => q.x - q.u.left)) - p.you.left, Math.min(...own.map((q) => q.x - p.half)) - p.you.card);
  const first = own.filter((q) => !p.sides?.second.has(q.id) && !p.out?.has(q.id));
  const y = first.length ? (first[0]!.y + first.at(-1)!.y) / 2 : 0;
  if (!stacks.length) return { x, y };
  if (was) return { x: Math.min(x, was.him.x), y: was.him.y };
  const there: Box[] = [];
  for (const { boxes } of stacks) there.push(...boxes.map((b) => move(b, 0, down(boxes, there))));
  const far = p.you.r + ROOM;
  const taken = there.filter((b) => x + far > b[0] && b[2] > x - far).map((b) => [b[1] - far - (p.you.foot ?? 0), b[3] + far] as const);
  const free = [y, ...taken.flat()].filter((h) => !taken.some(([top, end]) => top < h - 0.01 && h < end - 0.01));
  return { x, y: free.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a)) };
}
const boxOf = (p: Plan, { x, y }: Spot): Box => [x - p.you.r, y - p.you.r, x + p.you.r, y + p.you.r + (p.you.foot ?? 0)];

// Moves the free ones out of the way of what stands. They keep their order, and go only as far as they are touched.
// every: all of the column, also whom he placed; holds: who stands in the middle of each. of: the place of the one that leads them, if
// he put it down. seen: how high each stands as he sees it; who is not in it begins anew. first: when it is laid again
// because room was missing.
function yieldTo(p: Plan, every: readonly Node[], nodes: readonly Node[], things: readonly Thing[], holds: ReadonlyMap<Id | '', Holder>, lead: Id | '', gone: { has(id: Id): boolean }, out: Out, was: Laid | null, of: string, seen: (id: Id, known: boolean) => number | undefined, first: First | null): void {
  const n = nodes.length;
  if (!n || !things.length) return;
  const seat = new Map(every.map((q, i) => [q.id, i]));
  // Who goes first to its own place, and which stand before the middle of their column.
  const rowOf = (q: Node | null) => nodes.flatMap((o, i) => (o.lead === q ? [i] : []));
  const middleOf = (id: Id | '') => seat.get(holds.get(id)?.id ?? '') ?? 0;
  const firstOf = (row: readonly number[], id: Id | '') => row.findLast((i) => seat.get(nodes[i]!.id)! <= middleOf(id)) ?? row[0]!;
  const top = rowOf(null);
  const mid = firstOf(top, lead);
  const before0 = nodes.map((q) => seat.get(q.id)! < middleOf(q.lead?.id ?? lead));
  const rooms = every.filter((q) => !nodes.includes(q) && !gone.has(q.id) && (!q.lead || nodes.includes(q.lead)));
  const card = nodes.map(({ x, u }): Box => [x - p.half, -u.h / 2, x + p.half, u.h / 2]);
  const base = nodes.map((q) => q.y);
  const linked = (i: number, k: number) => nodes[i]!.boxes.some((a) => nodes[k]!.boxes.some((b) => over(a, nodes[i]!.x, b, nodes[k]!.x)));
  const link = nodes.map((_, i) => nodes.map((_, k) => i < k && linked(i, k)));
  // Who goes to one side of a thing together: those of a group, and all that stand in one frame, unless the thing stands in it too.
  const own = nodes.map((q, i) => (q.group ? nodes.flatMap((o, k) => (o.group === q.group ? [k] : [])) : [i]));
  const frames = new Map(nodes.flatMap((q, i) => (q.boxes.some((b) => b[5]) ? [[q.id, { lead: i, all: nodes.flatMap((o, k) => (o.boxes[0]![4] === q.id ? [k] : [])) }] as const] : [])));
  const frameOf = (i: number, j: number) => (things[j]!.boxes[0]![4] === nodes[i]!.boxes[0]![4] ? undefined : frames.get(nodes[i]!.boxes[0]![4] ?? ''));
  const mates = (i: number, j: number): readonly number[] => {
    const f = frameOf(i, j);
    return f ? own[f.lead]!.flatMap((k) => frameOf(k, j)?.all ?? [k]) : own[i]!;
  };
  const meets = things.map((t) => nodes.map((q) => t.boxes.some((b) => q.boxes.some((a) => over(a, q.x, b, 0)))));

  // How far below a the middle of b has to stand at least; first: between their cards, where two that talk need more.
  const need = (a: readonly Box[], ax: number, b: readonly Box[], bx: number, first = p.gap, gap = p.gap): number => {
    let d = -Infinity;
    for (const o of a) for (const q of b) if (over(q, bx, o, ax)) d = Math.max(d, o[3] - q[1] + (o === a[0] && q === b[0] ? first : gap));
    return d;
  };
  // Who is new takes his own place behind the others, as they stand now, and goes past what he placed only where that leaves no room.
  // From the middle outward: each that he goes past is where he looks next. He never parts the others from what they stand beside.
  const comes = (i: number, above: boolean[][], sides: Sides): void => {
    const [q, up] = [nodes[i]!, before0[i]!];
    let y = base[i]!;
    nodes.forEach((o, k) => {
      if (!was!.at.has(o.id) || !(up ? link[i]![k] : link[k]![i])) return;
      const at = was!.at.get(o.id)!.y;
      y = up ? Math.min(y, at - need(q.boxes, q.x, o.boxes, o.x)) : Math.max(y, at + need(o.boxes, o.x, q.boxes, q.x));
    });
    const order = things.map((_, j) => j).sort((a, b) => (up ? things[b]!.y - things[a]!.y : things[a]!.y - things[b]!.y));
    for (const j of order) {
      const [t, known] = [things[j]!, sides.get(things[j]!.key)];
      if (!known) continue;
      const [over, below] = [-need(q.boxes, q.x, t.boxes, 0), need(t.boxes, 0, q.boxes, q.x)]; // how low it may stand above it, and how high below it
      const beside = nodes.map((o, k) => (i < k ? link[i]![k] : link[k]![i]) && known.get(o.id + of));
      const forced = beside.some((a, k) => a === false && k < i) ? false : beside.some((a, k) => a && k > i) ? true : null;
      const side = forced ?? (meets[j]![i] ? (up ? y < below - 0.01 : y <= over + 0.01) : up);
      above[j]![i] = side;
      if (side === up && meets[j]![i]) y = up ? Math.min(y, over) : Math.max(y, below);
    }
  };
  // Nobody comes between those that he placed in one frame: all of them stand on the side of the one that leads them.
  const leadOf = things.map((t, j) => {
    const at = t.boxes[0]![4];
    const lead = at === undefined ? -1 : things.findIndex((o) => o.boxes.some((b) => b[5] && b[4] === at));
    return lead < 0 ? j : lead;
  });
  const asLead = (above: boolean[][]) => things.forEach((t, j) => leadOf[j] !== j && nodes.forEach((q, i) => q.boxes[0]![4] !== t.boxes[0]![4] && (above[j]![i] = above[leadOf[j]!]![i]!)));
  // above[j][i]: the free one i stands above the thing j. Nobody passes another one.
  const spread = (a: boolean[], j: number) => {
    for (const f of frames.values()) if (frameOf(f.lead, j)) for (const q of f.all) a[q] = a[f.lead]!;
    for (let i = n - 1; i > 0; i--) if (a[i]) for (let k = 0; k < i; k++) if (link[k]![i]) for (const q of mates(k, j)) a[q] = true;
  };
  const settle = (sides: Sides | undefined): boolean[][] => {
    const above = things.map((t, j) => {
      const known = sides?.get(t.key);
      return nodes.map((q, i) => {
        const side = known?.get(q.id + of);
        if (side !== undefined) return side;
        // He sees where it stood until now. Who only came back into the column goes by its own place there.
        const high = (k: number) => seen(nodes[k]!.id, !!known) ?? base[k]!;
        const frame = frameOf(i, j) && q.boxes.find((b) => b[5]);
        const mine = frame ? middle([move(frame, 0, high(i))]) : middle(own[i]!.map((k) => move(card[k]!, 0, high(k))));
        const its = frame ? [] : t.cards.filter((b) => over(b, 0, card[i]!, 0, 0));
        const d = mine - middle(its.length ? its : t.cards) + t.low;
        return Math.abs(d) < LEVEL ? before0[i]! : d < 0;
      });
    });
    nodes.forEach((q, i) => sides && was && !first && !was.at.has(q.id) && comes(i, above, sides));
    above.forEach(spread);
    asLead(above);
    return above;
  };
  const keep = (sides: Sides) => things.forEach((t, j) => sides.set(t.key, new Map([...(sides.get(t.key) ?? []), ...nodes.map((q, i) => [q.id + of, above[j]![i]!] as const)])));
  let above = settle(first?.sides ?? was?.sides);
  keep(out.sides);

  const D = nodes.map((a, i) => nodes.map((b, k) => (link[i]![k] ? need(a.boxes, a.x, b.boxes, b.x) : -Infinity)));
  const pairs = nodes.flatMap((a, i) => nodes.flatMap((b, k) => (link[i]![k] && talk(p, a.id, b.id) ? [[i, k] as const] : [])));
  const before = nodes.map((_, k) => nodes.flatMap((_, i) => (link[i]![k] ? [i] : [])));
  const behind = nodes.map((_, i) => nodes.flatMap((_, k) => (link[i]![k] ? [k] : [])));
  // The same between what stands and each that meets it: highest is how low this one may be above it, lowest how high below it.
  const limit = (t: Thing, q: Node, up: boolean, first = p.gap) => (up ? -need(q.boxes, q.x, t.boxes, 0, first) : need(t.boxes, 0, q.boxes, q.x, first));
  const limits = things.map((t, j) => nodes.map((q, i) => (meets[j]![i] ? { up: limit(t, q, true), dn: limit(t, q, false) } : null)));
  const inWay = (b: Box, i: number) => over(b, 0, card[i]!, 0, 0);

  let more: Out['more'] = null;
  const aside: [thing: number, node: number][] = [];
  const way = nodes.map(() => 0); // on which side each looks for room, once it had to go past something: he does not turn back
  for (let turn = 0; turn <= 3 * n * things.length; turn++) {
    // Two that talk are next to each other only while nobody stands between them, nor has a room there.
    for (const [i, k] of pairs) {
      const apart = nodes.some((_, q) => q > i && q < k && inWay(card[q]!, i)) || rooms.some((q) => seat.get(q.id)! > seat.get(nodes[i]!.id)! && seat.get(q.id)! < seat.get(nodes[k]!.id)! && inWay(move(q.boxes[0]!, q.x, 0), i)) || things.some((t, j) => above[j]![i] && !above[j]![k] && t.cards.some((b) => inWay(b, i)));
      D[i]![k] = need(nodes[i]!.boxes, nodes[i]!.x, nodes[k]!.boxes, nodes[k]!.x, apart ? p.gap : between(p, nodes[i]!, nodes[k]!));
    }
    // From what stands: how high and how low each may be, and because of what.
    const low = nodes.map((q, i) => ({ y: out.lowered?.get(q.id + of) ?? -Infinity, by: i, t: -1 }));
    const high = nodes.map((_, i) => ({ y: Infinity, by: i, t: -1 }));
    things.forEach((t, j) =>
      limits[j]!.forEach((l, i) => {
        if (!l || aside.some(([t, k]) => t === j && k === i)) return;
        const up = above[j]![i]!;
        const next = talk(p, t.id, nodes[i]!.id) && !nodes.some((_, k) => (up ? k > i : k < i) && above[j]![k] === up && inWay(card[k]!, i)) && !things.some((o, m) => m !== j && above[m]![i] === up && (up ? o.y < t.y : o.y > t.y) && o.cards.some((b) => inWay(b, i)));
        const y = next ? limit(t, nodes[i]!, up, between(p, t, nodes[i]!)) : up ? l.up : l.dn;
        if (up ? y < high[i]!.y : y > low[i]!.y) (up ? high : low)[i] = { y, by: i, t: j };
      }),
    );
    for (let k = 0; k < n; k++) for (const i of before[k]!) if (low[i]!.y + D[i]![k]! > low[k]!.y) low[k] = { ...low[i]!, y: low[i]!.y + D[i]![k]! };
    for (let i = n - 1; i >= 0; i--) for (const k of behind[i]!) if (high[k]!.y - D[i]![k]! < high[i]!.y) high[i] = { ...high[k]!, y: high[k]!.y - D[i]![k]! };
    const tight = nodes.findIndex((_, i) => low[i]!.y > high[i]!.y + 0.01);
    if (tight >= 0) out.tight = true;
    if (tight >= 0 && out.lowered) {
      const [upper, lower] = [things[low[tight]!.t], things[high[tight]!.t]!];
      const [highest, stands] = [upper, lower].map((t) => t && (first?.highs.get(t.key) ?? t.y));
      const led = lower.along.length > 0;
      if (lower.key !== HIM && lower !== upper && !upper?.along.includes(lower.key) && !(highest! > stands!)) {
        more ??= [lower.key, low[tight]!.y - high[tight]!.y + 0.01 + (led ? lower.y : (out.lowered.get(lower.key) ?? 0))];
        aside.push([high[tight]!.t, high[tight]!.by]); // it will have gone down when all is laid again
        turn--;
        continue;
      }
    }
    if (tight >= 0 && !turn && was?.past.size) {
      above = settle(was.past); // as it was solved until now
      [more, aside.length] = [null, 0];
      continue;
    }
    if (tight >= 0) {
      // No room within what moves as one: the outermost goes past the outer one.
      const [a, z] = [low[tight]!.by, high[tight]!.by];
      const [may, up] = [way[z]! >= 0, way[a]! <= 0];
      const to = low[tight]!.t < 0 || (z > mid && may) ? 1 : a < mid && up ? -1 : may && (!up || low[tight]!.y - base[tight]! < base[tight]! - high[tight]!.y) ? 1 : up ? -1 : 1;
      if (!may && !up) way.fill(1);
      const [who, met] = to > 0 ? [z, high[tight]!.t] : [a, low[tight]!.t];
      const j = nodes[who]!.boxes[0]![4] !== undefined && nodes[who]!.boxes[0]![4] === things[met]!.boxes[0]![4] ? met : leadOf[met]!;
      for (const q of mates(who, j)) [above[j]![q], way[q]] = [to < 0, to];
      [more, aside.length] = [null, 0]; // perhaps there is room now
      if (to < 0) spread(above[j]!, j);
      else for (let i = 0; i < n; i++) if (!above[j]![i]) for (let k = i + 1; k < n; k++) if (link[i]![k]) for (const q of mates(k, j)) above[j]![q] = false;
      asLead(above);
      continue;
    }

    // The middle one first, then outward. Whom somebody leads goes along with him, and gives way by himself.
    const [from, to] = [low.map((l) => l.y), high.map((h) => h.y)];
    const lower = (i: number): void => behind[i]!.forEach((k) => from[i]! + D[i]![k]! > from[k]! && ((from[k] = from[i]! + D[i]![k]!), lower(k)));
    const raise = (i: number): void => before[i]!.forEach((k) => to[i]! - D[k]![i]! < to[k]! && ((to[k] = to[i]! - D[k]![i]!), raise(k)));
    const set = (i: number, way: number): void => {
      const q = nodes[i]!;
      const y = base[i]! + (q.lead ? q.lead.y - base[nodes.indexOf(q.lead)]! : 0);
      from[i] = to[i] = q.y = Math.max(from[i]!, Math.min(to[i]!, y));
      lower(i); // the others keep clear of it
      raise(i);
      outward(rowOf(q), q.id, way);
    };
    const outward = (row: readonly number[], id: Id | '', way: number): void => {
      if (!row.length) return;
      const first = firstOf(row, id);
      if (!way) set(first, 0);
      for (const i of row) if (way > 0 || (!way && i > first)) set(i, 1);
      for (const i of row.toReversed()) if (way < 0 || (!way && i < first)) set(i, -1);
    };
    keep(out.past);
    out.more ??= more;
    return outward(top, lead, 0);
  }
}

/* ---------- all of it ---------- */

// Each box says to which frame it belongs.
const unitsOf = (p: Plan): ReadonlyMap<Id, Unit> => {
  const all = (u: Unit, of?: Id): [Id, Unit][] => {
    const its = of ?? (u.frame && u.id);
    return [[u.id, its === undefined ? u : { ...u, boxes: u.boxes.map((b): Box => [b[0], b[1], b[2], b[3], its]) }], ...u.kids.flatMap((k) => all(k, its))];
  };
  return new Map(p.roots.flatMap((u) => all(u)));
};

const HIM = 'you';
// was: how it stood until now, as he sees it. None: the map opens, and the places that the app gives say who stands above whom.
// Nobody goes past what he placed. Is there too little room between two that stand, the lower one goes down by what is missing, for
// as long as that is so: this is found anew each time, from where he put it, and kept nowhere. Only when the map opens nobody has
// seen an order yet: then what he placed stands where he put it, and who has no room between two goes past.
export function lay(p: Plan, was: Laid | null): Laid {
  let [now, tight] = solved(p, was);
  // Where room was missing he would else see it settle in two steps: laid once more from how it stands now it can be another one.
  for (let turn = 0; tight && turn < AGAIN; turn++) {
    const [next] = solved(p, now);
    const same = [...next.at].every(([id, q]) => Math.abs(q.y - now.at.get(id)!.y) < 0.01);
    now = next;
    if (same) break;
  }
  return now;
}
const AGAIN = 6;
function solved(p: Plan, was: Laid | null): [Laid, tight: boolean] {
  if (!was) {
    const [open, { tight }] = laidOnce(p, null, null, null);
    return [{ ...open, sides: open.past }, tight];
  }
  const lowered = new Map<string, number>();
  let [now, out, highs] = laidOnce(p, was, lowered, null);
  const first = { sides: out.sides, highs };
  const { tight } = out;
  for (let turn = 0; turn < TURNS; turn++) {
    if (!out.more) return [now, tight];
    lowered.set(...out.more);
    [now, out] = laidOnce(p, was, lowered, first);
  }
  return [laidOnce(p, was, null, null)[0], tight];
}
const TURNS = 30; // in 120,000 layouts of random maps at most 14 were needed. Then: as when the map opens
function laidOnce(p: Plan, before: Laid | null, lowered: Lowered | null, first: First | null): [Laid, Out, First['highs']] {
  const units = unitsOf(p);
  const his = hisOf(p.places, p.groups);
  const column = (groups: readonly Bunched[], lead: Id | '', x: number, at?: { id: Id; y: number }) => pack({ p, units, rows: rowsOf(p.roots, p.mid?.id ?? null, his, groups), packed: new Set() }, lead, x, at);
  const own = column([], '', 0, p.mid ?? undefined).filter((q) => !q.lead); // as if he had moved nothing
  const heights = new Map(own.map((q) => [q.id, q.y]));
  const at = new Map<Id, Spot>();
  const out: Out = { sides: new Map(), past: new Map(), lowered, more: null, tight: false };
  const { sides, past } = out;

  // The groups in which he placed nothing. Those that he took from a column have their rooms there, not each chat in its own.
  const loose = p.groups.filter((g) => g.chats.length && !his.has(g.chats[0]!));
  const old = (before?.blocks ?? []).map((g) => ({ id: g.id, chats: g.chats.filter((id) => his.has(id) && units.has(id)) }));
  const blocks: Bunched[] = [...loose.map((g) => ({ ...g, chats: [...g.chats, ...(old.find((o) => o.id === g.id)?.chats ?? [])] })), ...old.filter((o) => o.chats.length && !loose.some((g) => g.id === o.id))];

  // One that he put down brings its frame along: that lies on nothing of the others.
  const rows = rowsOf(p.roots, p.mid?.id ?? null, his, blocks);
  const frameOf = (u: Unit): Box[] => {
    if (!u.frame) return [];
    const me: Node = { id: u.id, u, x: 0, y: 0, boxes: u.boxes, lead: null, group: null, all: [] };
    return [framed(p, [me, ...pack({ p, units, rows, packed: new Set([u.id]) }, u.id, u.reach).filter((n) => !his.has(n.id))], me)];
  };

  // What he put down, each group as one.
  const inOne = new Set(p.groups.flatMap((g) => g.chats));
  const placed = [
    ...[...p.places.keys()].filter((id) => units.has(id) && !inOne.has(id)).map((id) => ({ ids: [id], group: null })),
    ...p.groups.filter((g) => g.chats.some((id) => p.places.has(id))).map((g) => ({ ids: [...g.chats], group: g.id })),
  ].map((h) => stackOf(p, units, h.group, h.ids, frameOf));
  // He put something elsewhere: from now on that counts which he sees.
  const same = !!before && before.his.length === placed.length && placed.every((h) => before.his.some((o) => o.key === h.key));
  const was = before && !same ? { ...before, sides: before.past } : before;
  const stacks = inOrder(placed, was);
  const him = himIn(p, own, stacks, before);
  const you = boxOf(p, him);
  const things: Thing[] = [];
  const there: Box[] = [];
  const [lower, beside] = [new Map<string, number>(), new Map<string, boolean>()];
  for (const h of stacks) {
    const above = was?.his.find((o) => o.key === h.key)?.above ?? middle(h.cards.map((c) => move([0, -c.u.h / 2, 0, c.u.h / 2], 0, c.y))) < him.y;
    const by = lowered?.get(h.key) ?? 0;
    const y = by + clear(h.boxes.map((b) => move(b, 0, by)), above && !by, you, there);
    beside.set(h.key, above);
    lower.set(h.key, y);
    for (const c of h.cards) at.set(c.id, { x: c.x, y: c.y + y });
    there.push(...h.boxes.map((b) => move(b, 0, y)));
    const cards = h.cards.map((c) => move([-p.half, -c.u.h / 2, p.half, c.u.h / 2], c.x, c.y + y));
    things.push({ key: h.key, id: h.cards.length > 1 ? '' : h.ids[0]!, x: h.cards[0]!.x, y: middle(cards), cards, boxes: [...h.boxes, ...h.inside].map((b) => move(b, 0, y)), along: [], low: y - stoodLower(h, was) });
  }

  const took = new Map<Id, Took>();
  const rooms = new Map<Id, Spot>();
  const holds = new Map<Id | '', Holder>();
  const gone = { has: (id: Id) => !!took.get(id)?.gone };
  // One column with all it holds, each as if he had placed nothing, and those of it that the app places. y: of the one that leads it.
  const ownPlaces = (lead: Id | '', x: number, y: number, mid?: { id: Id; y: number }): [every: Node[], free: Node[]] => {
    const every = column(blocks, lead, x, mid);
    for (const q of every) q.y += y;
    const away = new Set(every.filter((q) => his.has(q.id)).flatMap((q) => q.all.slice(1)));
    for (const q of every) {
      if (!his.has(q.id) || away.has(q)) continue;
      const corner = p.places.get(q.id);
      const spot = corner ? `${Math.round(corner.x)},${Math.round(corner.y)}` : 'below';
      const before = was?.took.get(q.id);
      const from = before?.from ?? was?.at.get(q.id) ?? { x: q.x, y: q.y };
      // It is asked of the place where he put it, not of where it stands for now.
      const now = corner ? { x: corner.x + p.half, y: corner.y + q.u.h / 2 } : { x: at.get(q.id)!.x, y: at.get(q.id)!.y - lower.get(stacks.find((h) => h.ids.includes(q.id))!.key)! };
      took.set(q.id, before?.spot === spot ? before : { spot, from, gone: Math.abs(now.x - from.x) >= 2 * p.half || Math.abs(now.y - from.y) >= q.u.h });
      if (p.out?.has(q.id)) took.set(q.id, { ...took.get(q.id)!, gone: true });
    }
    for (const [k, id] of close(p, every.filter((q) => !away.has(q)), his, gone, was, lead, y, mid?.id)) holds.set(k, id);
    for (const q of every) if (his.has(q.id) && q.lead) rooms.set(q.id, { x: q.x - q.lead.x, y: q.y - q.lead.y });
    const free = every.filter((q) => !his.has(q.id) && !away.has(q));
    for (const q of free) heights.set(q.id, q.y);
    return [every, free];
  };

  // Whom they lead goes along with them, and gives way to the chats of leads that he placed before.
  const known = (h: Stack) => was?.his.find((o) => (h.group ? o.group === h.group : !o.group && o.spots[0]!.startsWith(`${h.ids[0]},`)));
  const turns = new Map(stacks.map((h) => [h.key, known(h)?.turn ?? Infinity]));
  const inTurn = [...stacks].sort((a, b) => turns.get(a.key)! - turns.get(b.key)! || 0);
  for (const h of inTurn)
    for (const { id, u } of h.cards) {
      const { x, y } = at.get(id)!;
      const [every, nodes] = ownPlaces(id, x + u.reach, y);
      // They went along in his hand: he saw them so much lower or higher than they stood.
      const still = !was?.at.has(id) || was.his.some((o) => o.key === h.key);
      const by = still ? 0 : y - was!.at.get(id)!.y;
      const seen = (k: Id, known: boolean) => (was?.at.has(k) && !was.took.has(k) && !(still && known) ? was.at.get(k)!.y + by : undefined);
      yieldTo(p, every, nodes, [...things, { key: HIM, id: '', x: him.x, y: him.y, cards: [you], boxes: [you], along: [], low: 0 }], holds, id, gone, out, was, ` of ${h.key}`, seen, first);
      for (const q of nodes) {
        const c = move([-p.half, -q.u.h / 2, p.half, q.u.h / 2], q.x, q.y);
        at.set(q.id, { x: q.x, y: q.y });
        things.push({ key: `${q.id} of ${h.key}`, id: q.id, x: q.x, y: q.y, cards: [c], boxes: q.boxes.map((b) => move(b, q.x, q.y)), along: [...(q.lead ? things.find((t) => t.key === `${q.lead!.id} of ${h.key}`)!.along : []), ...(q.lead ? [`${q.lead.id} of ${h.key}`] : [h.key])], low: q.y - (seen(q.id, false) ?? q.y - things.find((t) => t.key === h.key)!.low) });
      }
    }

  // The app's own.
  const free = new Set<Id>();
  let second: number | undefined;
  if (p.roots.length) {
    const [every, nodes] = ownPlaces('', 0, 0, p.mid ?? undefined);
    const one = every.find((q) => !q.lead && p.sides?.second.has(q.id));
    if (one) second = one.x - one.u.left;
    yieldTo(p, every, nodes, things, holds, '', gone, out, was, '', (k, known) => (!known && was?.free.has(k) ? was.at.get(k)!.y : undefined), first);
    for (const q of nodes) at.set(q.id, { x: q.x, y: q.y }), free.add(q.id);
  }
  for (const t of things) for (const [now, old] of [[sides, was?.sides], [past, was?.past]] as const) if (!now.has(t.key)) now.set(t.key, old?.get(t.key) ?? new Map());
  const laid: Laid = { ...(second === undefined ? {} : { second }), sides, past, at, free, holds, took, rooms, blocks, own: heights, him, his: stacks.map((h) => ({ key: h.key, group: h.group, spots: h.spots, y: middle(things.find((t) => t.key === h.key)!.cards), by: lower.get(h.key)!, above: beside.get(h.key)!, turn: inTurn.indexOf(h) })) };
  return [laid, out, new Map(things.map((t) => [t.key, t.y]))];
}

interface Stack {
  key: string;
  group: Id | null;
  spots: string[]; // who is in it, and where he put each
  ids: Id[];
  cards: { id: Id; u: Unit; x: number; y: number }[];
  boxes: Box[];
  inside: Box[]; // between its cards, in their column: never a card that is not in the group
}
// One card, or a group: who has a place stands there, the others below; when one grows, those below it go down.
function stackOf(p: Plan, units: ReadonlyMap<Id, Unit>, group: Id | null, all: Id[], frameOf: (u: Unit) => Box[]): Stack {
  const [put, more] = [all.filter((id) => p.places.has(id)).sort((a, b) => p.places.get(a)!.y - p.places.get(b)!.y), all.filter((id) => !p.places.has(id))];
  const ids = [...put, ...more];
  const cards: Stack['cards'] = [];
  const boxes: Box[] = [];
  for (const id of ids) {
    const u = units.get(id)!;
    const corner = p.places.get(id);
    const its = [...u.boxes, ...frameOf(u)];
    const x = corner ? corner.x + p.half : cards[0]!.x;
    const y = corner ? corner.y + u.h / 2 : ends(boxes)[1] + ROOM - Math.min(...its.map((b) => b[1]));
    const own = its.map((b) => move(b, x, y));
    const by = down(own, boxes);
    cards.push({ id, u, x, y: y + by });
    boxes.push(...own.map((b) => move(b, 0, by)));
  }
  const rows = [...cards].sort((a, b) => a.y - b.y);
  const inside = rows.flatMap((a, i): Box[] => {
    const b = rows.slice(i + 1).find((q) => Math.abs(q.x - a.x) < 2 * p.half);
    return b ? [[Math.max(a.x, b.x) - p.half, a.y, Math.min(a.x, b.x) + p.half, b.y]] : [];
  });
  if (group) {
    const [x, top] = [Math.min(...cards.map((c) => c.x)), ends(boxes)[0]];
    boxes.push([x - p.half, top - p.head, x + p.half, top]);
  }
  const spots = ids.map((id) => [id, ...Object.values(p.places.get(id) ?? {}).map(Math.round)].join());
  return { key: `${group ?? ''}:${spots.join(' ')}`, group, spots, ids, cards, boxes, inside };
}
// A group that another card came into: how much lower than he put it he saw it until now.
const stoodLower = (h: Stack, was: Laid | null): number => was?.his.find((o) => h.group && o.group === h.group && o.spots[0] === h.spots[0])?.by ?? 0;
// From above, as he saw them until now. What he put elsewhere, or a group that got another card, comes above those whose middle is
// lower than that of its first card, as he saw it: a group can stand lower for now than he put it.
function inOrder(all: readonly Stack[], was: Laid | null): Stack[] {
  const mid = (cards: Stack['cards']) => middle(cards.map((c): Box => [0, c.y - c.u.h / 2, 0, c.y + c.u.h / 2]));
  const first = (h: Stack) => mid([h.cards.reduce((a, b) => (b.y < a.y ? b : a))]) + stoodLower(h, was);
  const known = new Map((was?.his ?? []).map((h, i) => [h.key, { i, y: h.y }]));
  // A group that only lost a card stands where it stood.
  for (const h of all) {
    const i = known.has(h.key) || !h.group ? -1 : (was?.his ?? []).findIndex((o) => o.group === h.group && h.spots.every((k) => o.spots.includes(k)));
    if (i >= 0) known.set(h.key, { i, y: mid(h.cards) });
  }
  const out = all.filter((h) => known.has(h.key)).sort((a, b) => known.get(a.key)!.i - known.get(b.key)!.i);
  for (const h of all.filter((q) => !known.has(q.key)).sort((a, b) => first(a) - first(b))) {
    const next = out.findIndex((o) => (known.get(o.key)?.y ?? mid(o.cards)) > first(h));
    out.splice(next < 0 ? out.length : next, 0, h);
  }
  return out;
}

/* ---------- the frames, once somebody stands beside his place ---------- */

const touches = (a: Box, b: Box): boolean => a[0] < b[2] - NEAR && b[0] < a[2] - NEAR && a[1] < b[3] - NEAR && b[1] < a[3] - NEAR;
const HEADROOM = 0.35; // so much of the head of a frame one of it can cover: there are no words
// One of a group that he moved a little stays in its frame, and that grows for it: the others go out of its way. Where it can not grow so
// far without lying on somebody else, or he took the card farther, that chat stands outside, and the frame gives way to it as to any other.
// known: who stood outside already, as long as he does not put him elsewhere.
export function layFrames(p: Plan, was: Laid | null, known: ReadonlySet<Id>): Laid {
  const units = new Map<Id, Unit>();
  const heads: Unit[] = [];
  const walk = (u: Unit): void => (units.set(u.id, u), u.frame && heads.push(u), u.kids.forEach(walk));
  p.roots.forEach(walk);
  const below = (u: Unit, out: ReadonlySet<Id>): Unit[] => [u, ...u.kids.filter((k) => !out.has(k.id)).flatMap((k) => below(k, out))];
  const isPut = (u: Unit): boolean => p.places.has(u.id);
  if (!heads.some((h) => below(h, new Set()).some((u) => u !== h && isPut(u)))) known = new Set();
  const isSame = (id: Id, { x, y } = p.places.get(id) ?? { x: NaN, y: NaN }) => was?.took.get(id)?.spot === `${Math.round(x)},${Math.round(y)}`;
  const out = new Set([...known].filter((id) => isSame(id)));
  let wide: ReadonlyMap<Id, Wider> = new Map();
  for (let turn = 0; ; turn++) {
    const inside = (u: Unit): Unit => ({ ...u, kids: u.kids.filter((k) => !out.has(k.id)).map(inside) });
    const laid = lay(out.size || wide.size ? { ...p, out, wide, roots: [...p.roots, ...[...out].map((id) => units.get(id)!)].map(inside) } : p, was);
    const boxesOf = (u: Unit): Box[] => u.boxes.map((b) => move(b, laid.at.get(u.id)!.x, laid.at.get(u.id)!.y));
    const around = (all: readonly Unit[], { pad, head, foot }: NonNullable<Unit['frame']>, by?: ReadonlyMap<Id, Spot>): Box => {
      const all1 = all.flatMap((u) => boxesOf(u).map((b) => move(b, by?.get(u.id)?.x ?? 0, by?.get(u.id)?.y ?? 0)));
      return [Math.min(...all1.map((b) => b[0])) - pad, Math.min(...all1.map((b) => b[1])) - head, Math.max(...all1.map((b) => b[2])) + pad, Math.max(...all1.map((b) => b[3])) + pad + foot];
    };
    const inOf = new Map(heads.map((h) => [h, below(h, out)]));
    const more = new Set<Id>();
    const next = new Map<Id, Wider>();
    const frames = new Map<Id, Box>();
    for (const h of heads) {
      const its = inOf.get(h)!;
      const put = its.filter((u) => u !== h && isPut(u));
      const all = around(its, h.frame!);
      if (!put.length) {
        frames.set(h.id, all);
        continue;
      }
      // Each in its room, with whom it leads.
      const rooms = new Map<Id, Spot>();
      const visit = (u: Unit, by: Spot): void => {
        rooms.set(u.id, by);
        for (const k of u.kids) {
          const [lead, now, room] = [laid.at.get(u.id)!, laid.at.get(k.id), isPut(k) ? laid.rooms.get(k.id) : undefined];
          if (now && !out.has(k.id)) visit(k, room ? { x: lead.x + by.x + room.x - now.x, y: lead.y + by.y + room.y - now.y } : by);
        }
      };
      visit(h, { x: 0, y: 0 });
      const bare = around(its, h.frame!, rooms);
      const up = h.frame!.head * HEADROOM;
      for (const u of put) if (laid.took.get(u.id)?.gone || Math.min(...boxesOf(u).map((b) => b[1])) < bare[1] + h.frame!.head - up) more.add(u.id);
      frames.set(h.id, [all[0], Math.max(all[1], bare[1]), all[2], all[3]]);
      next.set(h.id, [Math.max(0, bare[0] - all[0]), Math.max(0, all[2] - bare[2]), Math.max(0, all[3] - bare[3])]);
    }
    const last = turn > 12;
    const grew = [...next].some(([id, w]) => w.some((v, i) => Math.abs(v - (wide.get(id)?.[i] ?? 0)) > 1)) || wide.size !== next.size;
    // Each time it grows somebody goes out of its way, and it has to grow again: then he goes out.
    if (grew && turn > 6) for (const id of next.keys()) for (const u of inOf.get(units.get(id)!)!) if (u.id !== id && isPut(u)) more.add(u.id);
    if ((!more.size && !grew) || last) {
      // It stands. Does a frame still lie on somebody else, whom he placed in it goes out.
      const strange = (h: Unit, its: readonly Unit[] = inOf.get(h)!, f = frames.get(h.id)!): boolean =>
        [...units.values()].some((u) => !its.includes(u) && laid.at.has(u.id) && boxesOf(u).some((b) => touches(f, b))) || heads.some((o) => o !== h && touches(f, frames.get(o.id)!));
      if (!last) for (const h of heads) if (strange(h)) for (const u of inOf.get(h)!) if (u !== h && isPut(u)) more.add(u.id);
      if (!more.size || last) {
        // With nobody to go, as where he put a lead between others, the frame holds only those that stand together.
        const apart = new Set(out);
        for (const h of heads) {
          if (!strange(h)) continue;
          let its = [h];
          for (const u of inOf.get(h)!.slice(1).sort((a, b) => Math.abs(laid.at.get(a.id)!.y - laid.at.get(h.id)!.y) - Math.abs(laid.at.get(b.id)!.y - laid.at.get(h.id)!.y))) {
            const more = [...its, u];
            if (!strange(h, more, around(more, h.frame!))) its = more;
          }
          const has = (u: Unit): Unit[] => (its.includes(u) ? [u, ...u.kids.flatMap(has)] : []); // nobody without who leads him
          its = has(h);
          for (const u of inOf.get(h)!) if (!its.includes(u)) apart.add(u.id);
          inOf.set(h, its);
          frames.set(h.id, around(its, h.frame!));
        }
        // In a column they are all as wide as the widest, where nobody stands in the way.
        for (const second of [false, true]) {
          const col = heads.filter((h) => laid.free.has(h.id) && p.roots.includes(h) && !!p.sides?.second.has(h.id) === second);
          const [x0, x1] = [Math.min(...col.map((h) => frames.get(h.id)![0])), Math.max(...col.map((h) => frames.get(h.id)![2]))];
          for (const h of col) {
            const f = frames.get(h.id)!;
            frames.set(h.id, [x0, f[1], x1, f[3]]);
            if (strange(h)) frames.set(h.id, f);
          }
        }
        return { ...laid, frames, out: apart };
      }
    }
    for (const id of more) out.add(id);
    wide = next;
  }
}

/* ---------- he lets go ---------- */

// Where what he let go stands, and those of its group for which that is another place than before. The middles that he sees say who
// stands above whom: who is above stays, it stands where he let it go or directly behind that one, and those of its group below
// it step down. Who stands lower only because another one is large for now keeps his place. its: the middle of each card, and by:
// how far he moved them; hand: also whom they lead; group: if he took all of one; into: the group that one card comes into, or stays in.
export function letGo(p: Plan, was: Laid, held: { its: ReadonlyMap<Id, Spot>; by: Spot; hand: ReadonlySet<Id>; group: Id | null; into: Id | null }): Map<Id, Spot> {
  const units = unitsOf(p);
  const you = boxOf(p, was.him);
  const now = lay(p, was); // as large as they are now: while he held it nobody moved
  type Put = readonly [Id, Spot];
  const cards = (all: readonly Put[]) => all.map(([id, { x, y }]): Box => [x - p.half, y - units.get(id)!.h / 2, x + p.half, y + units.get(id)!.h / 2]);
  const ground = (all: readonly Put[]) => all.flatMap(([id, { x, y }]) => units.get(id)!.boxes.map((b) => move(b, x, y)));
  const named = (all: readonly Put[]): Box => {
    const [x, top] = [Math.min(...all.map(([, q]) => q.x)) - p.half, ends(ground(all))[0]];
    return [x, top - p.head, x + 2 * p.half, top];
  };
  const others = (ids: readonly Id[]) => ids.filter((id) => !held.hand.has(id) && now.at.has(id));
  const at = (ids: readonly Id[]) => ids.map((id): Put => [id, now.at.get(id)!]);
  const seen = (ids: readonly Id[]) => ids.map((id): Put => [id, was.at.get(id) ?? now.at.get(id)!]);

  const own = p.groups.find((g) => (held.group ?? held.into) === g.id);
  const saved = (id: Id): number => p.places.get(id)!.y + units.get(id)!.h / 2;
  // all: where he sees them, else where he put them, without what the whole group stands lower for now. The app's own stand where they are.
  const lower = now.his.find((h) => h.group !== null && h.group === own?.id)?.by ?? 0;
  const kept = (id: Id, all = false): Spot => {
    const { x, y } = now.at.get(id)!;
    return { x, y: all ? y : p.places.has(id) ? saved(id) : y - lower };
  };
  const its: Put[] = [...held.its].map(([id, q]) => [id, held.group ? { x: kept(id).x + held.by.x, y: kept(id).y + lower + held.by.y } : q]);
  const high = middle(cards(its));
  // What else he placed, and stands above it.
  const there = [
    ...p.groups.filter((g) => g !== own && g.chats.some((id) => p.places.has(id) && !held.hand.has(id))).map((g) => [others(g.chats), true] as const),
    ...[...p.places.keys()].filter((id) => !p.groups.some((g) => g.chats.includes(id))).map((id) => [others([id]), false] as const),
  ].flatMap(([ids, group]) => (ids.length && middle(cards(seen(ids))) <= high ? [...ground(at(ids)), ...(group ? [named(at(ids))] : [])] : []));
  const rest = seen(others(own?.chats ?? [])).sort((a, b) => a[1].y - b[1].y);
  const all = ground(at(others([...hisOf(p.places, p.groups)]).filter((id) => !held.into || !rest.some(([k]) => k === id))));
  if (!held.into) {
    const y = clear([...ground(its), ...(own ? [named(its)] : [])], high < was.him.y, you, there, all);
    return new Map(its.map(([id, q]) => [id, { x: q.x, y: q.y + y }]));
  }
  const above = rest.filter(([, q]) => q.y <= high).map(([id]) => id);
  const below = rest.map(([id]) => id).filter((id) => !above.includes(id));
  const [me, spot] = its[0]!;
  const y = spot.y + clear([...ground(its), ...(above.length ? [] : [named(its)])], high < was.him.y, you, [...there, ...ground(at(above))], [...all, ...ground(at(above))]);
  const room = (a: Id, ax: number, b: Id, bx: number) => {
    let d = -Infinity;
    for (const o of units.get(a)!.boxes) for (const q of units.get(b)!.boxes) if (over(q, bx, o, ax)) d = Math.max(d, o[3] - q[1] + ROOM);
    return d;
  };
  const put = (all: boolean): Map<Id, Spot> => {
    const another = (id: Id, q: Spot) => !p.places.has(id) || Math.abs(q.y - saved(id)) > 0.01;
    const out = new Map(above.map((id): Put => [id, kept(id, all)]).filter(([id, q]) => another(id, q)));
    // While all of the group stands lower it goes along with them; as the first of them it says where they stand.
    const [mine, more] = all ? [y, 0] : above.length ? [y - lower, 0] : [y, lower];
    out.set(me, { x: spot.x, y: mine });
    const steps: [id: Id, to: Spot, stood: number][] = [];
    for (const id of below) {
      const from = kept(id, all);
      const start = from.y + more;
      let to = Math.max(start, mine + room(me, spot.x, id, from.x));
      for (const [k, q, stood] of steps) to = Math.max(to, q.y + Math.min(room(k, q.x, id, from.x), start - stood));
      to += down(ground([[id, { x: from.x, y: to + y - mine }]]), [you]);
      steps.push([id, { x: from.x, y: to }, start]);
      if (another(id, { x: from.x, y: to })) out.set(id, { x: from.x, y: to });
    }
    return out;
  };
  // What pushed them down can be the card that he held, or one that steps down now: then they stay where he sees them. When also that
  // leaves no room above, all of the group goes down for now, and nothing is written for it.
  const stand = (out: Map<Id, Spot>): boolean => {
    const places = new Map([...p.places, ...[...out].map(([id, q]) => [id, { x: q.x - p.half, y: q.y - units.get(id)!.h / 2 }] as const)]);
    const groups = p.groups.map((g) => ({ ...g, chats: [...g.chats.filter((id) => id !== me), ...(g === own ? [me] : [])] })).filter((g) => g.chats.length);
    const then = lay({ ...p, places, groups }, was);
    return above.every((id) => Math.abs(then.at.get(id)!.y - now.at.get(id)!.y) < 0.02);
  };
  return [put(false), put(true)].find(stand) ?? put(false);
}
