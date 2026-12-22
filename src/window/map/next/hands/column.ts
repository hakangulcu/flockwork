// Where the cards stand, as arithmetic only: how high each is in each column, what he placed, his groups and who stood above whom
// go in; places come out. Three rules: what he put down stands still. All others keep the order that he sees, and go only as far
// as they are touched. In a group nobody above moves. In px of the map; the middle one of his column stands at height 0.
import type { Id } from '../../../../shared/protocol';
import type { Spot } from '../../arrange';

export type Box = readonly [x0: number, y0: number, x1: number, y1: number];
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
  words: readonly Box[]; // on the lines beside it: nothing that he placed lies on them
  left: number; // how far its ground goes to the left
  reach: number; // how far behind its middle the column of those it leads begins
  h: number; // of the card alone
}
export interface Bunched {
  id: Id;
  chats: readonly Id[];
}
export interface Plan {
  roots: readonly Unit[];
  mid: { id: Id; y: number } | null; // who stands in the middle of his column, and how high
  half: number; // of the width of a card
  places: ReadonlyMap<Id, Spot>; // the upper left corner of a card that he put down
  groups: readonly Bunched[];
  head: number; // for the name of a group
  gap: number; // px between two
  talks: ReadonlyMap<string, number>; // px that two need below each other for what they say, by a|b
}

/* ---------- who stands in which column ---------- */

export interface Entry {
  id: Id;
  group: Id | null; // a group in which he placed nothing: it stands in the column
  first: boolean; // the name of the group stands above it
}
// By the chat that leads the column; '': his own. Who has a place, or is in a group with one, stands in none.
export type Rows = ReadonlyMap<Id | '', readonly Entry[]>;

// A group in which he placed nothing stands at the place of that one of its chats that is nearest to the middle, his own first.
export function rowsOf(roots: readonly Kin[], mid: Id | null, places: { has(id: Id): boolean }, groups: readonly Bunched[]): Rows {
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
  const his = new Set(groups.filter((g) => g.chats.some((id) => places.has(id))).flatMap((g) => g.chats));
  const loose = groups.filter((g) => g.chats.length && !his.has(g.chats[0]!)).map((g) => ({ id: g.id, at: [...g.chats].sort(nearer)[0]!, chats: [...g.chats].sort((a, b) => rank.get(a)![3]! - rank.get(b)![3]!) }));
  const there = new Set<Id>(); // groups that stand somewhere: none stands twice
  const block = (g: (typeof loose)[number]): Entry[] => {
    if (there.has(g.id)) return [];
    there.add(g.id);
    return g.chats.map((id, i) => ({ id, group: g.id, first: !i }));
  };
  const rows = new Map<Id | '', Entry[]>();
  const visit = (lead: Id | ''): void => {
    if (rows.has(lead)) return;
    const row = by.get(lead)!.flatMap((c): Entry[] => {
      if (places.has(c.id) || his.has(c.id)) return [];
      const g = loose.find((x) => x.chats.includes(c.id));
      return !g ? [{ id: c.id, group: null, first: false }] : g.at === c.id ? block(g) : [];
    });
    rows.set(lead, row);
    for (const e of row) visit(e.id);
  };
  visit('');
  for (const id of rank.keys()) if (places.has(id) || his.has(id)) visit(id);
  // Two groups can each wait for a chat in the other one: then one stands below his own.
  for (const g of loose) {
    if (there.has(g.id)) continue;
    rows.get('')!.push(...block(g));
    for (const id of g.chats) visit(id);
  }
  return rows;
}

/* ---------- as close as they can ---------- */

const over = (a: Box, ax: number, b: Box, bx: number, room = ROOM): boolean => a[0] + ax < b[2] + bx + room && b[0] + bx < a[2] + ax + room;
interface Node {
  id: Id;
  u: Unit;
  x: number;
  y: number;
  boxes: readonly Box[]; // also the name of its group
  lead: Node | null;
  group: Id | null;
}
interface Frame {
  p: Plan;
  rows: Rows;
  units: ReadonlyMap<Id, Unit>;
  packed: Set<Id>; // who has a place already: whatever the rows say, this comes to an end
}
// Two that talk have the room of their talk between them, when nobody stands there and they stand exactly below each other.
const talk = (p: Plan, a: Id, b: Id): number => p.talks.get(a < b ? `${a}|${b}` : `${b}|${a}`) ?? 0;
const between = (p: Plan, a: Node | Thing, b: Node | Thing): number => (Math.abs(a.x - b.x) < 1 && talk(p, a.id, b.id)) || p.gap;

// All of one column, from above, each with whom it leads. at: who holds his place, and where; none: they stand around 0.
function pack(f: Frame, lead: Id | '', x: number, at?: { id: Id; y: number }): Node[] {
  const { p } = f;
  const entries = (f.rows.get(lead) ?? []).filter((e) => !f.packed.has(e.id));
  for (const e of entries) f.packed.add(e.id);
  const row = entries.map((e) => {
    const u = f.units.get(e.id)!;
    const name = (): Box => {
      const top = Math.min(...u.boxes.map((b) => b[1]));
      const edge = Math.min(...entries.filter((o) => o.group === e.group).map((o) => f.units.get(o.id)!.left)) - u.left; // of the card farthest to the left
      return [edge - p.half, top - p.head, edge + p.half, top];
    };
    const me: Node = { id: e.id, u, x: x + u.left, y: 0, boxes: e.first ? [...u.boxes, name()] : u.boxes, lead: null, group: e.group };
    const all = [me, ...pack(f, e.id, me.x + u.reach)];
    for (const n of all.slice(1)) n.lead ??= me;
    return { me, all };
  });
  if (!row.length) return [];
  const there: Node[] = [];
  const put = ({ all }: (typeof row)[number], y: number) => {
    for (const n of all) n.y += y;
    there.push(...all);
  };
  // As near to those that stand already as the room lets it, on that side of all of them.
  const near = (one: (typeof row)[number], way: 1 | -1): number => {
    let y = -Infinity;
    for (const n of one.all) {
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
  };
  const i0 = at ? row.findIndex((r) => r.me.id === at.id) : 0;
  put(row[i0]!, at?.y ?? 0);
  for (let i = i0 + 1; i < row.length; i++) put(row[i]!, near(row[i]!, 1));
  for (let i = i0 - 1; i >= 0; i--) put(row[i]!, near(row[i]!, -1));
  const all = row.flatMap((r) => r.all);
  if (!at) {
    const [top, end] = [Math.min(...row.flatMap(({ me }) => me.u.boxes.map((b) => me.y + b[1]))), Math.max(...row.flatMap(({ me }) => me.u.boxes.map((b) => me.y + b[3])))];
    for (const n of all) n.y -= (top + end) / 2;
  }
  return all;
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
  words: readonly Box[];
}
// Who stood above what he placed. It is settled when he lets go, by what he sees then, and kept while the map is open.
export type Sides = Map<string, Map<Id, boolean>>;
export interface Laid {
  at: ReadonlyMap<Id, Spot>; // the middle of each card
  free: ReadonlySet<Id>; // whom the app placed
  from: Plan['mid']; // who holds his place in the column
  own: ReadonlyMap<Id, number>; // how high each of his column stands before it gives way to what he placed
  him: { y: number; left: number; card: number }; // how high he stands, and where what is nearest to him begins: all of it, and the cards
  sides: Sides;
  his: readonly { key: string; group: Id | null; spots: readonly string[]; y: number; by: number }[]; // what he placed, from above; by: how much lower than there it stands
}

const move = (b: Box, x: number, y: number): Box => [b[0] + x, b[1] + y, b[2] + x, b[3] + y];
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

// Moves the free ones out of the way of what stands. They keep their order, and go only as far as they are touched.
// of: the place of the one that leads them, if he put it down: from there they begin anew.
function yieldTo(p: Plan, nodes: Node[], things: readonly Thing[], mid: number, sides: Sides, was: Laid | null, of = ''): void {
  const n = nodes.length;
  if (!n || !things.length) return;
  const card = nodes.map(({ x, u }): Box => [x - p.half, -u.h / 2, x + p.half, u.h / 2]);
  const base = nodes.map((q) => q.y);
  const linked = (i: number, k: number) => nodes[i]!.boxes.some((a) => nodes[k]!.boxes.some((b) => over(a, nodes[i]!.x, b, nodes[k]!.x)));
  const link = nodes.map((_, i) => nodes.map((_, k) => i < k && linked(i, k)));
  const mates = nodes.map((q, i) => (q.group ? nodes.flatMap((o, k) => (o.group === q.group ? [k] : [])) : [i]));
  const meets = things.map((t) => nodes.map((q) => t.boxes.some((b) => [...q.boxes, ...q.u.words].some((a) => over(a, q.x, b, 0))) || t.words.some((b) => q.boxes.some((a) => over(a, q.x, b, 0)))));

  // above[j][i]: the free one i stands above the thing j. Nobody passes another one.
  const spread = (a: boolean[]) => {
    for (let i = n - 1; i > 0; i--) if (a[i]) for (let k = 0; k < i; k++) if (link[k]![i]) for (const q of mates[k]!) a[q] = true;
  };
  const above = things.map((t) => {
    const kept = was?.sides.get(t.key);
    const a = nodes.map((q, i) => {
      const known = kept?.get(q.id + of);
      if (known !== undefined) return known;
      // He sees where it stood until now. Who only came back into the column goes by its own place there; who is new, outward.
      if (kept && !was!.at.has(q.id)) return i < mid;
      const seen = (k: number) => (!kept && !of && was?.free.has(nodes[k]!.id) ? was.at.get(nodes[k]!.id)!.y : base[k]!);
      const mine = middle(mates[i]!.map((k) => move(card[k]!, 0, seen(k))));
      const its = t.cards.filter((b) => over(b, 0, card[i]!, 0, 0));
      const d = mine - middle(its.length ? its : t.cards);
      return Math.abs(d) < LEVEL ? i < mid : d < 0;
    });
    spread(a);
    sides.set(t.key, new Map([...(sides.get(t.key) ?? []), ...nodes.map((q, i) => [q.id + of, a[i]!] as const)]));
    return a;
  });

  // How far below a the middle of b has to stand at least; first: between their cards, where two that talk need more.
  const need = (a: readonly Box[], ax: number, b: readonly Box[], bx: number, first = p.gap, gap = p.gap): number => {
    let d = -Infinity;
    for (const o of a) for (const q of b) if (over(q, bx, o, ax)) d = Math.max(d, o[3] - q[1] + (o === a[0] && q === b[0] ? first : gap));
    return d;
  };
  const D = nodes.map((a, i) => nodes.map((b, k) => (link[i]![k] ? need(a.boxes, a.x, b.boxes, b.x) : -Infinity)));
  const pairs = nodes.flatMap((a, i) => nodes.flatMap((b, k) => (link[i]![k] && talk(p, a.id, b.id) ? [[i, k] as const] : [])));
  const before = nodes.map((_, k) => nodes.flatMap((_, i) => (link[i]![k] ? [i] : [])));
  const behind = nodes.map((_, i) => nodes.flatMap((_, k) => (link[i]![k] ? [k] : [])));
  // The same between what stands and each that meets it: highest is how low this one may be above it, lowest how high below it.
  const limit = (t: Thing, q: Node, up: boolean, first = p.gap) =>
    up
      ? -Math.max(need(q.boxes, q.x, t.boxes, 0, first), need(q.u.words, q.x, t.boxes, 0, ROOM, ROOM), need(q.boxes, q.x, t.words, 0, ROOM, ROOM))
      : Math.max(need(t.boxes, 0, q.boxes, q.x, first), need(t.boxes, 0, q.u.words, q.x, ROOM, ROOM), need(t.words, 0, q.boxes, q.x, ROOM, ROOM));
  const limits = things.map((t, j) => nodes.map((q, i) => (meets[j]![i] ? { up: limit(t, q, true), dn: limit(t, q, false) } : null)));
  const inWay = (b: Box, i: number) => over(b, 0, card[i]!, 0, 0);

  const way = nodes.map(() => 0); // on which side each looks for room, once it had to go past something: he does not turn back
  for (let turn = 0; turn <= 3 * n * things.length; turn++) {
    // Two that talk are next to each other only while nobody stands between them.
    for (const [i, k] of pairs) {
      const apart = nodes.some((_, q) => q > i && q < k && inWay(card[q]!, i)) || things.some((t, j) => above[j]![i] && !above[j]![k] && t.cards.some((b) => inWay(b, i)));
      D[i]![k] = need(nodes[i]!.boxes, nodes[i]!.x, nodes[k]!.boxes, nodes[k]!.x, apart ? p.gap : between(p, nodes[i]!, nodes[k]!));
    }
    // From what stands: how high and how low each may be, and because of what.
    const low = nodes.map((_, i) => ({ y: -Infinity, by: i, t: -1 }));
    const high = nodes.map((_, i) => ({ y: Infinity, by: i, t: -1 }));
    things.forEach((t, j) =>
      limits[j]!.forEach((l, i) => {
        if (!l) return;
        const up = above[j]![i]!;
        const next = talk(p, t.id, nodes[i]!.id) && !nodes.some((_, k) => (up ? k > i : k < i) && above[j]![k] === up && inWay(card[k]!, i)) && !things.some((o, m) => m !== j && above[m]![i] === up && (up ? o.y < t.y : o.y > t.y) && o.cards.some((b) => inWay(b, i)));
        const y = next ? limit(t, nodes[i]!, up, between(p, t, nodes[i]!)) : up ? l.up : l.dn;
        if (up ? y < high[i]!.y : y > low[i]!.y) (up ? high : low)[i] = { y, by: i, t: j };
      }),
    );
    for (let k = 0; k < n; k++) for (const i of before[k]!) if (low[i]!.y + D[i]![k]! > low[k]!.y) low[k] = { ...low[i]!, y: low[i]!.y + D[i]![k]! };
    for (let i = n - 1; i >= 0; i--) for (const k of behind[i]!) if (high[k]!.y - D[i]![k]! < high[i]!.y) high[i] = { ...high[k]!, y: high[k]!.y - D[i]![k]! };
    const tight = nodes.findIndex((_, i) => low[i]!.y > high[i]!.y + 0.01);
    if (tight >= 0) {
      // No room between two that he placed: the outermost goes past the outer one.
      const [a, z] = [low[tight]!.by, high[tight]!.by];
      const [may, up] = [way[z]! >= 0, way[a]! <= 0];
      const out = z > mid && may ? 1 : a < mid && up ? -1 : may && (!up || low[tight]!.y - base[tight]! < base[tight]! - high[tight]!.y) ? 1 : up ? -1 : 1;
      if (!may && !up) way.fill(1);
      const [who, j] = out > 0 ? [z, high[tight]!.t] : [a, low[tight]!.t];
      for (const q of mates[who]!) [above[j]![q], way[q]] = [out < 0, out];
      if (out < 0) spread(above[j]!);
      else for (let i = 0; i < n; i++) if (!above[j]![i]) for (let k = i + 1; k < n; k++) if (link[i]![k]) for (const q of mates[k]!) above[j]![q] = false;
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
      outward(nodes.flatMap((o, k) => (o.lead === q ? [k] : [])), way);
    };
    const outward = (row: readonly number[], way: number, first = row[(row.length - 1) >> 1]!): void => {
      if (!row.length) return;
      if (!way) set(first, 0);
      for (const i of row) if (way > 0 || (!way && i > first)) set(i, 1);
      for (const i of row.toReversed()) if (way < 0 || (!way && i < first)) set(i, -1);
    };
    return outward(nodes.flatMap((q, i) => (q.lead ? [] : [i])), 0, mid);
  }
}

/* ---------- all of it ---------- */

const unitsOf = (p: Plan): ReadonlyMap<Id, Unit> => {
  const all = (u: Unit): [Id, Unit][] => [[u.id, u], ...u.kids.flatMap(all)];
  return new Map(p.roots.flatMap(all));
};

// was: how it stood until now, as he sees it. None: the map opens, and the places that the app gives say who stands above whom.
export function lay(p: Plan, was: Laid | null): Laid {
  const units = unitsOf(p);
  const frame = (places: Plan['places'], groups: Plan['groups']): Frame => ({ p, units, rows: rowsOf(p.roots, p.mid?.id ?? null, places, groups), packed: new Set() });
  const f = frame(p.places, p.groups);
  const own = pack(frame(new Map(), []), '', 0, p.mid ?? undefined); // as if he had moved nothing: so nothing that he does moves him
  const tops = own.filter((q) => !q.lead);
  const him = { y: tops.length ? (tops[0]!.y + tops.at(-1)!.y) / 2 : 0, left: Math.min(...tops.map((q) => q.x - q.u.left)), card: Math.min(...tops.map((q) => q.x - p.half)) };
  const mine = new Map(tops.map((q) => [q.id, q.y]));
  const at = new Map<Id, Spot>();
  const sides: Sides = new Map();

  // What he put down, each group as one.
  const inOne = new Set(p.groups.flatMap((g) => g.chats));
  const placed = [
    ...[...p.places.keys()].filter((id) => units.has(id) && !inOne.has(id)).map((id) => ({ ids: [id], group: null })),
    ...p.groups.filter((g) => g.chats.some((id) => p.places.has(id))).map((g) => ({ ids: [...g.chats], group: g.id })),
  ].map((h) => stackOf(p, units, h.group, h.ids));
  const his = inOrder(placed, was);
  const things: Thing[] = [];
  const there: Box[] = [];
  const lower = new Map<string, number>();
  for (const h of his) {
    const y = down(h.boxes, there);
    lower.set(h.key, y);
    for (const c of h.cards) at.set(c.id, { x: c.x, y: c.y + y });
    there.push(...h.boxes.map((b) => move(b, 0, y)));
    const cards = h.cards.map((c) => move([-p.half, -c.u.h / 2, p.half, c.u.h / 2], c.x, c.y + y));
    things.push({ key: h.key, id: h.cards.length > 1 ? '' : h.ids[0]!, x: h.cards[0]!.x, y: middle(cards), cards, boxes: [...h.boxes, ...h.inside].map((b) => move(b, 0, y)), words: [] });
  }
  const spine = (id: Id, { x, y }: Spot): Box[] => (f.rows.get(id)?.length ? units.get(id)!.words.slice(-1).map((b) => move(b, x, y)) : []);
  his.forEach((h, i) => (things[i]!.words = h.ids.flatMap((id) => spine(id, at.get(id)!))));
  // Whom they lead goes along with them.
  for (const h of his)
    for (const { id, u } of h.cards) {
      const { x, y } = at.get(id)!;
      const nodes = pack(f, id, x + u.reach);
      for (const q of nodes) q.y += y;
      const own = nodes.filter((q) => !q.lead);
      const others = things.map((t) => (t.key === h.key ? { ...t, words: [] } : t)); // the words on the line to them make them no trouble
      yieldTo(p, nodes, others, nodes.indexOf(own[(own.length - 1) >> 1]!), sides, was, ` of ${h.key}`);
      for (const q of nodes) {
        const c = move([-p.half, -q.u.h / 2, p.half, q.u.h / 2], q.x, q.y);
        at.set(q.id, { x: q.x, y: q.y });
        things.push({ key: `${q.id} of ${h.key}`, id: q.id, x: q.x, y: q.y, cards: [c], boxes: q.boxes.map((b) => move(b, q.x, q.y)), words: spine(q.id, q) });
      }
    }

  // The app's own. Did he take the one in the middle, then the one above it holds its place, and those below close the gap.
  const row = f.rows.get('')!;
  const free = new Set<Id>();
  const inRow = (id: Id) => row.some((e) => e.id === id);
  let first = p.mid ?? undefined;
  if (row.length) {
    if (first && !inRow(first.id) && was?.from && inRow(was.from.id)) first = was.from;
    else if (first && !inRow(first.id)) {
      const all = pack(frame(new Map(), p.groups), '', 0, p.mid!);
      const i = all.findIndex((q) => q.id === p.mid!.id);
      const stays = (q: Node) => inRow(q.id);
      const next = all.slice(0, i).findLast(stays) ?? all.slice(i).find(stays) ?? all.find(stays);
      first = next ? { id: next.id, y: next.y } : { id: row[0]!.id, y: 0 };
    }
    const nodes = things.length || p.groups.length ? pack(f, '', 0, first) : own;
    for (const q of nodes) if (!q.lead) mine.set(q.id, q.y);
    yieldTo(p, nodes, things, Math.max(0, nodes.findIndex((q) => q.id === first?.id)), sides, was);
    for (const q of nodes) at.set(q.id, { x: q.x, y: q.y }), free.add(q.id);
  }
  for (const t of things) if (!sides.has(t.key)) sides.set(t.key, was?.sides.get(t.key) ?? new Map());
  return { at, free, from: first ?? null, own: mine, him, sides, his: his.map((h) => ({ key: h.key, group: h.group, spots: h.spots, y: middle(things.find((t) => t.key === h.key)!.cards), by: lower.get(h.key)! })) };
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
function stackOf(p: Plan, units: ReadonlyMap<Id, Unit>, group: Id | null, all: Id[]): Stack {
  const [put, more] = [all.filter((id) => p.places.has(id)).sort((a, b) => p.places.get(a)!.y - p.places.get(b)!.y), all.filter((id) => !p.places.has(id))];
  const ids = [...put, ...more];
  const cards: Stack['cards'] = [];
  const boxes: Box[] = [];
  for (const id of ids) {
    const u = units.get(id)!;
    const corner = p.places.get(id);
    const x = corner ? corner.x + p.half : cards[0]!.x;
    const y = corner ? corner.y + u.h / 2 : ends(boxes)[1] + ROOM - Math.min(...u.boxes.map((b) => b[1]));
    const own = u.boxes.map((b) => move(b, x, y));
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
// From above, as he saw them until now. What he put elsewhere, or a group that got another card, comes above those whose middle is
// lower than that of its first card, as he saw it: a group can stand lower for now than he put it.
function inOrder(all: readonly Stack[], was: Laid | null): Stack[] {
  const mid = (cards: Stack['cards']) => middle(cards.map((c): Box => [0, c.y - c.u.h / 2, 0, c.y + c.u.h / 2]));
  const by = (h: Stack) => was?.his.find((o) => h.group && o.group === h.group && o.spots[0] === h.spots[0])?.by ?? 0;
  const first = (h: Stack) => mid([h.cards.reduce((a, b) => (b.y < a.y ? b : a))]) + by(h);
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

/* ---------- he lets go ---------- */

// Where what he let go stands, and those of its group for which that is another place than before. The middles that he sees say who
// stands above whom: who is above stays, it stands where he let it go or directly behind that one, and those of its group below
// it step down. Who stands lower only because another one is large for now keeps his place. its: the middle of each card, and by:
// how far he moved them; hand: also whom they lead; group: if he took all of one; into: the group that one card comes into, or stays in.
export function letGo(p: Plan, was: Laid, held: { its: ReadonlyMap<Id, Spot>; by: Spot; hand: ReadonlySet<Id>; group: Id | null; into: Id | null }): Map<Id, Spot> {
  const units = unitsOf(p);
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
  if (!held.into) {
    const y = down([...ground(its), ...(own ? [named(its)] : [])], there);
    return new Map(its.map(([id, q]) => [id, { x: q.x, y: q.y + y }]));
  }
  const rest = seen(others(own?.chats ?? [])).sort((a, b) => a[1].y - b[1].y);
  const above = rest.filter(([, q]) => q.y <= high).map(([id]) => id);
  const below = rest.map(([id]) => id).filter((id) => !above.includes(id));
  const [me, spot] = its[0]!;
  const y = spot.y + down([...ground(its), ...(above.length ? [] : [named(its)])], [...there, ...ground(at(above))]);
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
      steps.push([id, { x: from.x, y: to }, start]);
      if (another(id, { x: from.x, y: to })) out.set(id, { x: from.x, y: to });
    }
    return out;
  };
  // What pushed them down can be the card that he held, or one that steps down now: then they stay where he sees them.
  const out = put(false);
  const then = lay({ ...p, places: new Map([...p.places, ...[...out].map(([id, q]) => [id, { x: q.x - p.half, y: q.y - units.get(id)!.h / 2 }] as const)]), groups: p.groups.map((g) => ({ ...g, chats: [...g.chats.filter((id) => id !== me), ...(g === own ? [me] : [])] })).filter((g) => g.chats.length) }, was);
  return above.every((id) => Math.abs(then.at.get(id)!.y - now.at.get(id)!.y) < 0.01) ? out : put(true);
}
