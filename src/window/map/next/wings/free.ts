// The free map: in a project with groups, which he knows as tasks, each of them is a small map of its own on one open ground. Its name
// stands where he himself stands on the map of a project without one, and the chats in none have one too, the last. Which chats are
// whose, where each name stands, how all are placed the first time, and who makes room for whom. hands/tasks.ts has what he does.
import { OTHER } from '../../../../shared/arranged';
import type { Chat as Protocol, FreeAct, Id } from '../../../../shared/protocol';
import { countsAtWork, isShort } from '../../../counts';
import { REM, type Spot } from '../../arrange';
import type { Box, Laid } from '../hands/column';
import { BUNCH, ground, laidOut, planOf, type Free, type Held } from '../hands/places';
import { ease, level, mix, one, type Chat, type Model } from './model';
import { onIsle } from './focus';
import { half } from './paths';
import { width, wrap } from './text';
import { groundOf } from './tracks';
import { opens, plural, wantHim } from './world';

export interface Isle {
  id: Id; // the group, or OTHER
  name: string;
  other: boolean;
  him: { x: number; y: number; X: number; Y: number }; // where its name stands now, and where it wants to be
  at: Spot | null; // where it was put, by him or by the app; null: nowhere yet
  by: Spot & { air: number }; // so far it makes room for another one now, and how much air that one wanted
  turn: number; // the last one that he put down has the highest; 0: the app did
  mid: { id: Id; y: number } | null; // which of its chats keeps its height, seen from the name
  loose: boolean; // that is the app's, and he has not seen it yet
  order: readonly Id[]; // of its chats, also of those that are older now
  own: readonly Id[]; // those on the map as they came, without what is kept of an order
  kept: { name: boolean; mid: boolean; order: ReadonlySet<Id> }; // what the project has of these
  roots: Chat[];
  older: Id[];
  seen: number; // 0: another task is on (focus.ts), and nothing of this one is drawn
  laid: (Laid & { key: string; arranged: string }) | null; // its chats, seen from its name
}
export interface Isles {
  all: readonly Isle[]; // in the order they were made, OTHER last
  of: ReadonlyMap<Id, Isle>; // by chat
  key: string; // what he arranged, as this map knows it
  fresh: boolean; // nobody has a place that is kept: the app finds one for all of them together
  packed: string | null; // of which sizes that was done
  tidied: Pick<Isles, 'packed' | 'scale' | 'all'> | null; // how the app would place all now (wouldTidy), so that it is found once for the same sizes
  scale: number; // how near the map is with all of it in the window: from afar a name keeps its size, so it takes more of the ground
  drawn: { level: number; KF: number } | null; // the way it is drawn, chosen once: nobody gets another place because the window is another one
  hand: Id | null; // he has just moved something: this one stands, and gets more air. '': nobody in particular
  mended: string | null; // how they stood when two of them met at rest (areApart)
  news: boolean; // somebody may have to make room, or to go back
}
// What this window remembers of it, so that all stand as before when it opens again.
export interface Recalled {
  of?: string; // how all were placed then: who made room for whom counts only for that
  drawn: Isles['drawn'];
  scale: number;
  isles: Record<Id, { by: Isle['by']; mid: Isle['mid'] }>;
}

const STAYS = { x: 0, y: 0, air: 0 };
export const NAME = 18; // px of its letters
const [LONG, LINE] = [230, 22]; // px: how long a line of it is, and how high
const [AIR_X, AIR_Y] = [110, 84]; // px between two as the app places them
const [AIR, GROWN] = [56, 10]; // px: what somebody makes room for after a drop, and when a card grew
const MANY = 12; // with more of them not every way to break the rows is tried

/* ---------- whose is whose ---------- */

export const withKids = (c: Chat): Chat[] => [c, ...c.kids.flatMap(withKids)];
export const rootOf = (c: Chat): Chat => (c.parent ? rootOf(c.parent) : c);
export const isleOf = (m: Model, c: Chat): Isle | undefined => m.isles?.of.get(c.id);
export const isleBy = (m: Model, id: string | null): Isle | undefined => (id?.startsWith(BUNCH) ? m.isles?.all.find((t) => BUNCH + t.id === id) : undefined);
export const isleOfOlder = (m: Model, id: string): Isle | undefined => (id.startsWith(OLDER_OF) ? m.isles?.all.find((t) => OLDER_OF + t.id === id) : undefined);
export const OLDER_OF = 'older|';
export const isShown = (t: Isle): boolean => !t.other || t.roots.length + t.older.length > 0;
const stands = (t: Isle): boolean => isShown(t) && t.at !== null;
// Beside whom it stands: those that the same chat leads, or that hang on the same name.
export const rowOf = (m: Model, c: Chat): readonly Chat[] => (c.parent ? c.parent.kids : (isleOf(m, c)?.roots ?? m.roots));
export const inOneRow = (m: Model, a: Chat, b: Chat): readonly Chat[] => (a.parent === b.parent && (a.parent || isleOf(m, a) === isleOf(m, b)) ? rowOf(m, a) : []);

// Whose a chat is: he put it there, else whom it leads says so. Then all that it leads is there too.
function belongs(free: Free, c: Chat): Id {
  const own = free.of.get(c.id);
  if (own || free.none.has(c.id)) return own ?? OTHER;
  return withKids(c).flatMap((q) => free.of.get(q.id) ?? [])[0] ?? OTHER;
}

// Called when it is known who is on the map. Who comes by himself stands last, so nobody else moves.
// counts: whether that one is a chat, and no short question.
export function adopt(m: Model, free: Free | undefined, counts: (id: Id) => boolean): void {
  const was = m.isles;
  if (!free) {
    if (was) m.recalled = null; // that was of tasks that are gone
    return void (m.isles = null);
  }
  const had = !!was?.all.some((t) => t.kept.name);
  // The chats in none can have a place from tasks that are gone. It counts only when he himself chose it.
  const isPlaced = free.tasks.some((t) => free.names.has(t.id)) || !!free.names.get(OTHER)?.turn;
  const again = had && !isPlaced; // all is to be placed anew
  const fresh = !isPlaced && (again || !was || was.fresh);
  const recalled = was || fresh ? null : m.recalled;
  const roots = new Map<Id, Chat[]>();
  const ids = new Set([...free.tasks.map((t) => t.id), OTHER]);
  for (const c of m.roots) {
    const of = belongs(free, c);
    const id = ids.has(of) ? of : OTHER;
    roots.set(id, [...(roots.get(id) ?? []), c]);
  }
  // The chats of a finished branch leave the map, and not the task: there they are older ones.
  const over = [...free.of].filter(([c]) => !m.byId.has(c) && !m.within.has(c) && !m.older.some((o) => o.id === c));
  const all = [...free.tasks.map((t) => ({ ...t, other: false })), { id: OTHER, name: 'Other chats', other: true }].map(({ id, name, other }): Isle => {
    const old = again ? undefined : was?.all.find((t) => t.id === id);
    const [kept, its] = [isPlaced ? free.names.get(id) : undefined, roots.get(id) ?? []];
    const order = [...new Set([...(free.order.get(id) ?? []), ...(old?.order ?? []), ...its.map((c) => c.id)])];
    const at = kept ? { x: kept.x, y: kept.y } : (old?.at ?? null);
    const here = (mid: Isle['mid'] | undefined) => (mid && its.some((c) => c.id === mid.id) ? mid : null);
    const mid = here(kept?.mid) ?? here(old?.mid) ?? here(recalled?.isles[id]?.mid) ?? nextTo(old, its);
    const moved = !!old?.at && !!at && Math.hypot(at.x - old.at.x, at.y - old.at.y) > 0.01;
    return {
      id, name, other, at, mid, order,
      own: its.map((c) => c.id),
      him: was?.all.find((t) => t.id === id)?.him ?? { x: NaN, y: NaN, X: 0, Y: 0 },
      by: moved ? STAYS : (old?.by ?? STAYS),
      turn: kept?.turn ?? 0,
      loose: !mid || (!!old?.loose && !kept?.mid),
      kept: { name: !!kept, mid: !!kept?.mid, order: new Set(free.order.get(id)) },
      roots: order.flatMap((x) => its.find((c) => c.id === x) ?? []),
      older: [...m.older.filter((o) => (free.of.get(o.of ?? o.id) ?? OTHER) === id).map((o) => o.id), ...over.filter(([, of]) => of === id).map(([c]) => c)].filter(counts),
      seen: old?.seen ?? 1,
      laid: old?.laid ?? null,
    };
  });
  const of = new Map(all.flatMap((t) => t.roots.flatMap(withKids).map((c) => [c.id, t] as const)));
  m.roots = all.flatMap((t) => t.roots);
  m.places = new Map([...free.cards].filter(([id, c]) => of.get(id)?.id === c.of));
  const key = JSON.stringify([all.map((t) => [t.id, t.at, t.turn]), [...m.places], [...free.of], [...free.none]]);
  const seats = key !== was?.key ? m.seats.get(placing(m, all)) : undefined;
  if (seats) for (const t of all) t.by = seats.get(t.id) ?? t.by;
  if (recalled?.of === placing(m, all)) for (const t of all) t.by = recalled.isles[t.id]?.by ?? STAYS;
  const last = all.reduce((a, b) => (b.turn > a.turn ? b : a));
  const hand = !!was && had && key !== was.key ? (last.turn > Math.max(0, ...was.all.map((t) => t.turn)) ? last.id : '') : (was?.hand ?? null);
  const looks = (l: readonly Isle[]) => JSON.stringify(l.map((t) => [t.id, t.name, t.at, t.roots.length, t.older.length > 0]));
  m.isles = {
    all, of, key, fresh, hand,
    packed: again ? null : (was?.packed ?? null),
    tidied: was?.tidied ?? null,
    scale: was?.scale ?? recalled?.scale ?? 1,
    drawn: was?.drawn ?? recalled?.drawn ?? null,
    mended: was?.mended ?? null,
    news: !was || was.news || looks(was.all) !== looks(all),
  };
}
// How all were placed, whoever came or went since.
const placing = (m: Model, all: readonly Isle[]): string => {
  const at = (p: Spot | null) => p && [Math.round(p.x * 100), Math.round(p.y * 100)];
  return JSON.stringify([all.map((t) => [t.id, at(t.at), t.turn]), [...m.places].map(([id, p]) => [id, at(p)])]);
};
// The one that kept its height went: the nearest to it does so now, where it stands.
function nextTo(old: Isle | undefined, its: readonly Chat[]): Isle['mid'] {
  const { mid, laid } = old ?? {};
  if (!old || !mid || !laid) return null;
  const at = old.order.indexOf(mid.id);
  const near = old.order.map((id, i) => ({ id, far: Math.abs(i - at) })).filter(({ id }) => its.some((c) => c.id === id) && laid.at.has(id)).sort((a, b) => a.far - b.far)[0];
  return near ? { id: near.id, y: laid.at.get(near.id)!.y } : null;
}

// The map as that chat sees it: the name of its task stands where he does, and only the chats of that task hang on it.
export function asIsle<T>(m: Model, c: Chat, f: () => T): T {
  const t = isleOf(m, c);
  if (!t || m.him === t.him) return f();
  const { him, roots } = m;
  [m.him, m.roots] = [t.him, t.roots];
  try {
    return f();
  } finally {
    [m.him, m.roots] = [him, roots];
  }
}

/* ---------- the words of a name, and its ground ---------- */

export const sizeOf = (k: number): number => Math.max(14, NAME * k);
export const titleOf = (t: Isle): string => t.name || 'New task';
// At work as every page counts it (counts.ts): one that asks him is counted there.
export const isAtWork = (c: Chat): boolean => countsAtWork(c.now as Protocol, c.asks !== null);
export function countOf(m: Model, t: Isle): { text: string; older: string; asks: string } {
  const all = t.roots.flatMap(withKids);
  const its = all.filter((c) => !isShort(c.now) && !m.uncounted.has(c.id));
  const [work, asks] = [its.filter(isAtWork).length, all.filter((c) => c.asks !== null)];
  const older = t.older.length ? (its.length ? `${t.older.length} older` : plural(t.older.length, 'older chat')) : '';
  const text = its.length ? [plural(its.length, 'chat'), work ? `${work} at work` : '', older].filter(Boolean).join(', ') : older || 'No chats yet';
  return { text, older, asks: asks.length ? `${asks.length} ${wantHim(asks.length, asks.some((c) => c.cut))}` : '' };
}
// scale: how near the map is then.
export function nameBox(m: Model, t: Isle, at: Spot, scale = m.isles!.scale): Box {
  const [x0, y0, x1, y1] = wordsBox(m, t, at, scale);
  if (!t.other || !m.sorts) return [x0, y0, x1, y1];
  return [Math.min(x0, x1 - SORTS / scale), y0, x1, Math.max(y1, at.y + (underName(scale) + 30) / scale)]; // the button under it keeps its size too
}
const SORTS = 136; // px of the screen: how wide it is
export const underName = (k: number): number => Math.max(62 * k, 56); // px of the screen: so far below the name it begins, clear of the words there
function wordsBox(m: Model, t: Isle, { x, y }: Spot, k: number): Box {
  const r = one(m, 'him-r');
  if (m.naming?.id === t.id) return [x + r - 250 / Math.min(1, m.k), y - 30 / m.k, x + r, y + 40 / m.k]; // the field in which he writes it
  const count = width(m, countOf(m, t).text, one(m, 'type-small'));
  if (NAME * k >= 14) {
    const lines = wrap(m, titleOf(t), NAME, 600, LONG, 2);
    return [x + r - 10 - Math.max(count, ...lines.map((s) => width(m, s, NAME, 600))), y - 14 - (lines.length - 1) * LINE, x + r, y + 34];
  }
  const long = Math.max(count, Math.min(240, width(m, titleOf(t), 14, 600)));
  return [x + r - (6 + long) / k, y - 14 / k, x + r, y + 40 / k];
}
export const nameGround = (m: Model, only?: Isle): Box[] => m.isles!.all.filter((t) => stands(t) && (!only || t === only)).map((t) => nameBox(m, t, t.him));

// All ground of a task whose name stands there.
export function groundsOf(m: Model, t: Isle, { x, y }: Spot): Box[] {
  const H = half(m);
  const at = (id: Id): Spot => {
    const p = t.laid?.at.get(id);
    return { x: x + (p?.x ?? 0), y: y + (p?.y ?? 0) };
  };
  const out: Box[] = [nameBox(m, t, { x, y })];
  if (!t.roots.length) return t.other || t.older.length ? out : [...out, [x, y - 44, x + Math.max(330, 100 + 320 / m.isles!.scale), y + 44]]; // the place for the first card, and the buttons before it (index.tsx)
  const r = one(m, 'him-r');
  const its = t.roots.filter((c) => !c.away).map((c) => at(c.id).y);
  if (its.length) out.push([x, Math.min(y, ...its) - 8, x + r + 46, Math.max(y, ...its) + 8]); // its lines
  // From the name to the end of its column nobody stands between its cards.
  const column = t.roots.filter((c) => !m.places.has(c.id) && !c.away).map((c) => ({ ...at(c.id), h: c.h! / 2 }));
  if (column.length > 1) out.push([x, Math.min(...column.map((c) => c.y - c.h)), Math.max(...column.map((c) => c.x)) + H, Math.max(...column.map((c) => c.y + c.h))]);
  for (const c of t.roots.flatMap(withKids)) {
    const p = at(c.id);
    for (const b of ground(m, c)) out.push([p.x + b[0], p.y + b[1], p.x + b[2], p.y + b[3]]);
    for (const j of c.jobs) out.push(groundOf(m, j, at(j.id).x, at(j.id).y));
    if (!c.parent && c.order && !c.away) {
      const n = wrap(m, c.order.text, one(m, 'type-words'), 400, mix(m, 240, 330), level(m, 'order')).length;
      out.push([Math.min(x + r + 40, p.x - H - 60), p.y - 34 - n * 20 * m.Z, p.x - H, p.y + 8]);
    }
    const next = [...c.led, ...c.jobs].map((q) => at(q.id).x - H);
    if (next.length) out.push([p.x + H, p.y - 60, Math.max(p.x + H, Math.min(...next)), p.y + 80]);
  }
  return out;
}
export const around = (all: readonly Box[]): Box => [Math.min(...all.map((q) => q[0])), Math.min(...all.map((q) => q[1])), Math.max(...all.map((q) => q[2])), Math.max(...all.map((q) => q[3]))];
const moved = (all: readonly Box[], { x, y }: Spot): Box[] => all.map((b) => [b[0] + x, b[1] + y, b[2] + x, b[3] + y]);
const near = (a: Box, b: Box, room: number): boolean => a[0] < b[2] + room && b[0] < a[2] + room && a[1] < b[3] + room && b[1] < a[3] + room;
export const meets = (a: readonly Box[], b: readonly Box[], room: number): boolean => near(around(a), around(b), room) && a.some((p) => b.some((s) => near(p, s, room)));
// Whether something stands free of all these once it moved so far. Asked of thousands of ways: the two that met last are looked at first.
interface Block { all: readonly Box[]; air: number }
function freeOf(own: readonly Box[], there: readonly Block[]): (w: Spot, air?: number) => boolean {
  const pairs = there.flatMap((b) => b.all.flatMap((s) => own.map((p) => ({ s, p, air: b.air }))));
  return ({ x, y }, air = 0) => {
    const i = pairs.findIndex(({ s, p, air: its }) => {
      const room = Math.max(its, air) - 1;
      return p[0] + x < s[2] + room && s[0] < p[2] + x + room && p[1] + y < s[3] + room && s[1] < p[3] + y + room;
    });
    if (i > 0) pairs.unshift(...pairs.splice(i, 1));
    return i < 0;
  };
}
export const seatOf = (t: Isle): Spot => ({ x: (t.at?.x ?? 0) + t.by.x, y: (t.at?.y ?? 0) + t.by.y });

/* ---------- where they stand ---------- */

// Its chats, seen from its name. Says true when one of them stands elsewhere than before.
function layIsle(m: Model, t: Isle, talks: ReadonlyMap<string, number>): boolean {
  if (!t.roots.length) {
    const was = !!t.laid;
    t.laid = null;
    return was;
  }
  const its = new Set(t.roots.flatMap(withKids).map((c) => c.id));
  const places = new Map([...m.places].filter(([id]) => its.has(id)));
  const lay = (mid: Isle['mid']) => {
    return { ...planOf(m, { roots: t.roots, mid, places, bunches: m.bunches.filter((b) => its.has(b.chats[0]!.id)) }, LONG), talks };
  };
  const free = !t.mid || (t.loose && opens(m)); // then its name comes before the middle of its column
  let plan = lay(free ? null : t.mid);
  const key = JSON.stringify([plan, [...places], [...plan.talks]]);
  if (t.laid?.key === key) return false;
  if (free) {
    const id = t.roots[(t.roots.length - 1) >> 1]!.id;
    const at = laidOut(lay({ id, y: 0 }), null).at;
    t.mid = { id, y: -centreOf(t.roots, at) };
    plan = lay(t.mid);
  }
  // Who gives way to a card that he placed is found from the places alone, so it is the same when the map opens again. Only when a card
  // grows it goes on from how they stand.
  const arranged = JSON.stringify([[...places], t.roots.map((c) => c.id), t.mid]);
  t.laid = { key, arranged, ...laidOut(plan, t.laid?.arranged === arranged && !opens(m) ? t.laid : null) };
  return true;
}
// The middle of its column, without those that he placed.
export function centreOf(roots: readonly Chat[], at: ReadonlyMap<Id, Spot>): number {
  const ys = roots.filter((c) => !c.away).map((c) => at.get(c.id)!.y);
  return ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
}

// First they stand beside each other, then below, so that all of them together have about the shape of the window. Each has room for its
// name as it stands there, also while he still writes one: the field for it goes, and the places stay.
function pack(m: Model, f: Isles): void {
  const { naming } = m;
  m.naming = null;
  packAll(m, f);
  m.naming = naming;
}
function packAll(m: Model, f: Isles): void {
  const its = f.all.filter(isShown);
  if (!its.length) return;
  const sizes = JSON.stringify([m.VW, m.VH, m.top.bottom, its.map((t) => [t.id, around(groundsOf(m, t, { x: 0, y: 0 })).map(Math.round)])]);
  if (f.packed === sizes) return;
  f.scale = 1;
  let best = packed(m, its);
  if (NAME * best.k >= 14) f.scale = best.k;
  for (let i = 0; i < 2 && NAME * best.k < 14; i++) {
    f.scale = best.k;
    best = packed(m, its);
  }
  for (const [t, at] of best.at) [t.at, t.by] = [at, STAYS];
  f.packed = JSON.stringify([m.VW, m.VH, m.top.bottom, its.map((t) => [t.id, around(groundsOf(m, t, { x: 0, y: 0 })).map(Math.round)])]);
}
const NEARER = 1.05; // by less nobody sees that the map is nearer
// How near a map of that size is, all of it in the window.
const nearAs = (m: Model, w: number, h: number): number => Math.min((m.VW - 88) / w, Math.max(300, m.VH - m.top.bottom - 156) / h, 1);
interface Packed {
  k: number;
  at: Map<Isle, Spot>;
}
function packed(m: Model, its: readonly Isle[]): Packed {
  const raw = new Map(its.map((t) => [t, around(groundsOf(m, t, { x: 0, y: 0 }))]));
  const left = Math.min(...[...raw.values()].map((b) => b[0])); // the names end below each other, so the cards do too
  const size = new Map([...raw].map(([t, b]) => [t, { w: b[2] - left, h: b[3] - b[1], y: b[1] }]));
  const by = (f: (s: { w: number; h: number }) => number) => (a: Isle, b: Isle) => f(size.get(b)!) - f(size.get(a)!);
  const [free, rest] = [its.filter((t) => !t.other), its.filter((t) => t.other)];
  const orders = [free, [...free].sort(by((s) => s.h)), [...free].sort(by((s) => s.w)), [...free].sort(by((s) => s.h * s.w))].map((o) => [...o, ...rest]);
  let best: Packed | null = null;
  orders.forEach((order, nr) => {
    const all = order.map((t) => size.get(t)!);
    for (const ends of breaks(all.map((s) => s.w))) {
      const at: Spot[] = [];
      const done: Box[] = [];
      let [x, row, X, Y]: [number, Box[], number, number] = [0, [], 0, 0];
      all.forEach(({ w, h }, i) => {
        if (ends(i)) {
          done.push(...row);
          [x, row] = [0, []];
        }
        let y = 0;
        for (const d of done) if (d[0] < x + w + AIR_X && x < d[2] + AIR_X) y = Math.max(y, d[3] + AIR_Y);
        at.push({ x, y });
        row.push([x, y, x + w, y + h]);
        [X, Y] = [Math.max(X, x + w), Math.max(Y, y + h)];
        x += w + AIR_X;
      });
      const k = nearAs(m, X, Y);
      if (!best || k > best.k * (nr ? NEARER : 1.004)) best = { k, at: new Map(order.map((t, i) => [t, { x: at[i]!.x - left, y: at[i]!.y - all[i]!.y }])) };
    }
  });
  return best!;
}
// The ways to break them into rows: says whether a new one begins with that one. Of many only those whose rows are about as wide.
function breaks(wide: readonly number[]): ((i: number) => boolean)[] {
  const n = wide.length;
  if (n <= MANY) return Array.from({ length: 2 ** (n - 1) }, (_, cut) => (i: number) => i > 0 && !!(cut & (2 ** (i - 1))));
  const sum = wide.reduce((a, w) => a + w + AIR_X, 0);
  return wide.map((_, rows) => {
    const most = Math.max(sum / (rows + 1), ...wide);
    const begins = new Set<number>();
    let x = 0;
    wide.forEach((w, i) => {
      if (x && x + w > most) [x] = [0, begins.add(i)];
      x += w + AIR_X;
    });
    return (i: number) => begins.has(i);
  });
}

// What one without a chat takes at that size: the field for its name, and beside the dashed line its buttons and words (index.tsx).
const [FIELD, WORDS] = [250, 300]; // px of the screen
export function emptyBox(m: Model, { x, y }: Spot, k: number): Box {
  const r = one(m, 'him-r');
  return [x + r - FIELD / k, y - 24 / k, x + r + 80 + WORDS / k, y + 44 / k];
}
// Nobody chose a place for it: the nearest free one to the middle of what he sees, or to where he pointed. best: one of these comes first.
export function spotFor(m: Model, t: Isle, near?: Spot, best?: (at: Spot) => boolean): Spot {
  const own = groundsOf(m, t, { x: 0, y: 0 });
  const there = m.isles!.all.filter((o) => o.id !== t.id && stands(o)).map((o) => groundsOf(m, o, seatOf(o)));
  const all = around([...there.flat(), [0, 0, 1, 1]]);
  const sees = m.alive || !opens(m) ? [(m.VW - m.side) / 2, m.VH / 2].map((v, i) => (v - [m.tx, m.ty][i]!) / m.k) : [(all[0] + all[2]) / 2, (all[1] + all[3]) / 2];
  const [x0, y0, x1, y1] = around(own);
  const at = near ?? { x: sees[0]! - (x0 + x1) / 2, y: sees[1]! - (y0 + y1) / 2 };
  const isFree = (w: Spot) => !there.some((b) => meets(moved(own, w), b, AIR));
  const nearest = (far: number, is: (w: Spot) => boolean): Spot | null => {
    for (let r = 0; r < far; r += 40 + r / 20) for (let a = 0; a < (r ? 16 : 1); a++) {
      const w = { x: at.x + r * Math.cos((a * Math.PI) / 8) * 1.6, y: at.y + r * Math.sin((a * Math.PI) / 8) };
      if (is(w)) return w;
    }
    return null;
  };
  return (best && nearest((m.VW + m.VH) / m.k, (w) => best(w) && isFree(w))) ?? nearest(1e6, isFree) ?? at;
}

// Who is touched by another one makes room, as far as it has to, and for as long as that is so. What he put down last stands, and so does
// the task whose card he pressed.
function makeRoom(m: Model, f: Isles): void {
  const there: Block[] = [];
  const open = m.sel ? m.byId.get(m.sel) : undefined;
  const his = open?.is === 'chat' ? isleOf(m, open) : open?.is === 'agent' ? isleOf(m, open.chat) : undefined;
  const first = (t: Isle) => (f.hand === null ? Number(t === his) : Number(t.id === f.hand));
  const order = f.all.filter(stands).sort((a, b) => first(b) - first(a) || b.turn - a.turn || f.all.indexOf(a) - f.all.indexOf(b));
  for (const t of order) {
    const own = groundsOf(m, t, t.at!);
    const isFree = freeOf(own, there);
    const was = t.by;
    if (!was.air || isFree(STAYS, was.air)) t.by = STAYS;
    let pushed = false;
    if (t.by === STAYS ? !isFree(STAYS) : !isFree(t.by)) {
      [t.by, pushed] = [wayOut(m, own, there, isFree), true];
    }
    const air = f.hand !== null && (t.id === f.hand || (pushed && f.hand !== '')) ? AIR : GROWN;
    there.push({ all: moved(own, t.by), air });
  }
}
// At rest: whether no two of them meet. If two do, who made room for whom is forgotten and found anew, once for each such state.
export function areApart(m: Model): boolean {
  const f = m.isles!;
  if (f.news || m.held || m.naming) return true;
  const its = f.all.filter(stands).map((t) => groundsOf(m, t, seatOf(t)));
  if (!its.some((a, i) => its.slice(i + 1).some((b) => meets(a, b, -1)))) return true;
  const state = JSON.stringify([f.key, its.map((b) => around(b).map(Math.round))]);
  if (f.mended === state) return true;
  f.mended = state;
  for (const t of f.all) t.by = STAYS;
  m.seats.delete(placing(m, f.all));
  return !(f.news = true);
}
// The shortest way out of all that stands there. Out of his sight is as far as three times the way.
function wayOut(m: Model, own: readonly Box[], there: readonly Block[], isFree: (w: Spot) => boolean): Isle['by'] {
  const all = around(own);
  const [x0, y0, x1, y1] = [(20 - m.tx) / m.k, (m.top.bottom - m.ty) / m.k, (m.VW - m.side - 20 - m.tx) / m.k, (m.VH - 90 - m.ty) / m.k];
  const out = (w: Spot) => Math.max(0, x0 - all[0] - w.x) + Math.max(0, all[2] + w.x - x1) + Math.max(0, y0 - all[1] - w.y) + Math.max(0, all[3] + w.y - y1);
  const cost = (w: Spot) => Math.abs(w.x) + Math.abs(w.y) + 3 * (opens(m) ? 0 : out(w));
  const [xs, ys] = [new Set([0]), new Set([0])];
  for (const { all: boxes, air } of there)
    for (const s of boxes)
      for (const b of own) {
        for (const x of [s[2] + air - b[0], s[0] - air - b[2]]) xs.add(Math.round(x));
        for (const y of [s[3] + air - b[1], s[1] - air - b[3]]) ys.add(Math.round(y));
      }
  const nearest = (l: ReadonlySet<number>) => [...l].sort((a, b) => Math.abs(a) - Math.abs(b));
  const ways: Spot[] = [...nearest(xs).map((x) => ({ x, y: 0 })), ...nearest(ys).map((y) => ({ x: 0, y })), ...nearest(xs).slice(0, 60).flatMap((x) => nearest(ys).slice(0, 60).map((y) => ({ x, y })))];
  const way = ways.map((w) => ({ w, c: cost(w) })).sort((a, b) => a.c - b.c).find(({ w }) => isFree(w))?.w;
  return way ? { ...way, air: Math.max(...there.map((b) => b.air)) } : STAYS;
}

// The room of the talks within each task.
function talksIn(m: Model, f: Isles): ReadonlyMap<Id, ReadonlyMap<string, number>> {
  const talks = new Map(f.all.map((t) => [t.id, new Map<string, number>()]));
  for (const [key, room] of m.rooms) {
    const [a, b] = key.split('|').map((id) => f.of.get(id));
    if (a && a === b) talks.get(a.id)!.set(key, room);
  }
  return talks;
}
// Whether "Tidy up" would change something: he put a card somewhere, or somebody stood elsewhere if the app placed all of them now, for
// this window and for the cards as large as they are. Asked at rest. Null: not all of them stand yet, or he holds something.
// Where he moved nothing it has to close a hole: all of them come nearer in the window (NEARER), or take less of the ground in one direction
// by more than AIR, and not more in the other. Else a card that grew by a line would have them change places, and nobody saw what for. Nor
// does the order of the chats count then, which is another one after each start.
export function wouldTidy(m: Model): boolean | null {
  const f = m.isles!;
  if (m.held || m.naming || f.news || f.all.some((t) => isShown(t) && !t.at)) return null;
  if (m.places.size) return true;
  const his = f.all.some((t) => t.turn > 0);
  const last = f.tidied;
  const all = f.all.map((t): Isle => ({ ...t, at: last?.all.find((o) => o.id === t.id)?.at ?? null, by: STAYS, turn: 0, mid: null, loose: true, ...(his ? { order: t.own, roots: t.own.flatMap((id) => t.roots.find((c) => c.id === id) ?? []) } : {}), laid: null }));
  const talks = talksIn(m, f);
  const sizeOfAll = (its: readonly Isle[]) => {
    const b = around(its.filter(stands).flatMap((t) => groundsOf(m, t, seatOf(t))));
    return { w: b[2] - b[0], h: b[3] - b[1] };
  };
  try {
    m.isles = { ...f, all, packed: last?.packed ?? null, scale: last?.scale ?? 1 };
    for (const t of all) layIsle(m, t, talks.get(t.id)!);
    pack(m, m.isles);
    f.tidied = { packed: m.isles.packed, scale: m.isles.scale, all };
    if (!his) {
      const [now, then] = [sizeOfAll(f.all), sizeOfAll(all)]; // names as large as they are then
      const less = (a: 'w' | 'h', b: 'w' | 'h') => then[a] < now[a] - AIR && then[b] < now[b] + AIR;
      return nearAs(m, then.w, then.h) > nearAs(m, now.w, now.h) * NEARER || less('w', 'h') || less('h', 'w');
    }
  } finally {
    m.isles = f;
  }
  const far = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y) > 1;
  const pairs = all.flatMap((t, i) => (isShown(t) ? [{ now: f.all[i]!, then: t }] : []));
  const by = ({ now, then }: (typeof pairs)[number]): Spot => ({ x: now.at!.x - then.at!.x, y: now.at!.y - then.at!.y });
  // All of them together can stand anywhere: only how they stand to each other counts.
  return pairs.some((p) => far(by(p), by(pairs[0]!)) || [...(p.then.laid?.at ?? [])].some(([id, at]) => far(at, p.now.laid?.at.get(id) ?? { x: Infinity, y: 0 })));
}

// Called in each frame in which he holds nothing. During the first moments all are placed again as they get their size.
export function standFree(m: Model): void {
  const f = m.isles!;
  const talks = talksIn(m, f);
  for (const t of f.all) if (layIsle(m, t, talks.get(t.id)!)) f.news = true;
  if (f.fresh && (opens(m) || f.packed === null)) {
    pack(m, f);
    f.news = true;
  }
  for (const t of f.all) if (!t.at && isShown(t)) [t.at, f.news] = [spotFor(m, t), true];
  if (f.news) makeRoom(m, f);
  if (f.news) m.seats.set(placing(m, f.all), new Map(f.all.map((t) => [t.id, t.by])));
  [f.news, f.hand] = [false, null];
  for (const t of f.all) {
    if (t.at) ({ x: t.him.X, y: t.him.Y } = seatOf(t));
    for (const c of t.roots.flatMap(withKids))
      for (const o of [c, ...c.jobs]) {
        const p = t.laid?.at.get(o.id);
        if (p) [o.X, o.Y] = [t.him.X + p.x, t.him.Y + p.y];
      }
  }
  const first = f.all.find(stands);
  if (first) [m.him.X, m.him.Y] = [first.him.X, first.him.Y];
}
export function glideFree(m: Model): void {
  for (const t of m.isles!.all) {
    if (Number.isNaN(t.him.x)) [t.him.x, t.him.y] = [t.him.X, t.him.Y];
    ease(m, t.him, 'x', t.him.X, 7);
    ease(m, t.him, 'y', t.him.Y, 7);
  }
}

/* ---------- what is kept ---------- */

const rem = ({ x, y }: Spot): Spot => ({ x: x / REM, y: y / REM });
export const nameNow = (t: Isle, at = seatOf(t), turn = t.turn, mid = t.mid) => ({ ...rem(at), ...(turn ? { turn } : {}), ...(mid ? { mid: { chat: mid.id, y: mid.y / REM } } : {}) });
// Where the app itself has put something that the project does not know yet; null: it knows all.
export function toTell(m: Model): FreeAct | null {
  const f = m.isles;
  if (!f || opens(m) || m.held || f.news || (f.fresh && f.packed === null)) return null;
  const its = f.all.filter(stands);
  const names = its.filter((t) => !t.kept.name || (!t.kept.mid && t.mid)).map((t) => [t.id, nameNow(t, t.at!)] as const);
  const order = its.filter((t) => t.roots.some((c) => !t.kept.order.has(c.id))).map((t) => [t.id, t.order] as const);
  if (!names.length && !order.length) return null;
  return { ...(names.length ? { names: Object.fromEntries(names) } : {}), ...(order.length ? { order: Object.fromEntries(order.map(([id, all]) => [id, [...all]])) } : {}) };
}
export function remembered(m: Model): Recalled | null {
  const f = m.isles;
  return f && { of: placing(m, f.all), drawn: f.drawn, scale: f.scale, isles: Object.fromEntries(f.all.filter((t) => t.by.air || t.mid).map((t) => [t.id, { by: t.by, mid: t.mid }])) };
}

/* ---------- in his hand ---------- */

export function liftIsle(t: Isle): Held {
  return { id: BUNCH + t.id, all: t.roots.flatMap(withKids).map((c) => [c, c.x, c.y]), by: { x: 0, y: 0 }, into: null, rest: false, own: null, name: { x: t.him.x, y: t.him.y } };
}
export function holdFree(m: Model): void {
  const { id, name, by } = m.held!;
  const t = name && isleBy(m, id);
  if (t) [t.him.x, t.him.y, t.him.X, t.him.Y] = [name.x + by.x, name.y + by.y, name.x + by.x, name.y + by.y];
}
const REACH = 70; // px: so near to a task its ground goes for what he holds
// At which task he would let it go: the nearest that it touches, else its own. One that another chat leads changes its place, never its task.
export function isleUnder(m: Model, held: Held, at: Spot): Id | null {
  const c = m.byId.get(held.id);
  const own = c?.is === 'chat' ? isleOf(m, c) : undefined;
  if (c?.is !== 'chat' || !own) return null;
  if (c.parent || !m.joins.has(c.id)) return own.id;
  const H = half(m);
  const far = (t: Isle): number => {
    const { x, y } = t.him;
    const cards = t.roots.flatMap(withKids).filter((o) => !held.all.some(([q]) => q === o)).map((o): Box => [o.x - H, o.y - o.h! / 2, o.x + H, o.y + o.h! / 2]);
    const lines: Box = cards.length ? [x, Math.min(y, ...cards.map((b) => b[1])), Math.max(x + 60, ...cards.map((b) => b[0])), Math.max(y, ...cards.map((b) => b[3]))] : [x, y - REACH, x + 420, y + REACH];
    return Math.min(...[...cards, lines, nameBox(m, t, t.him)].map((b) => Math.hypot(Math.max(b[0] - at.x, 0, at.x - b[2]), Math.max(b[1] - at.y, 0, at.y - b[3]))));
  };
  const on = onIsle(m);
  const [it] = m.isles!.all.filter((t) => (stands(t) && (!on || t === on)) || t === own).map((t) => ({ t, d: far(t) })).sort((a, b) => a.d - b.d);
  return it && it.d < REACH ? it.t.id : own.id;
}
