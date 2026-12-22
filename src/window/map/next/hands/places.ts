// Where chats stand that he moved, and those he put together under a name. What he put down stays there; when two of them need the
// same room (one unfolds, or the window is another one) the lower one goes down for as long as that is so. All others are the
// app's: they keep their order and flow around. A chat always brings along whom it leads. In px of the map.
import type { Id } from '../../../../shared/protocol';
import type { Arrange } from '../../../../shared/arranged';
import { REM, groupUnder, putDown, wayInto, wayOut, type Spot } from '../../arrange';
import { CLOSE, frameOf, type Board, type Rect } from '../../layout';
import { half, reach } from '../wings/paths';
import type { Chat, Model } from '../wings/model';

export interface Arranged {
  places: ReadonlyMap<Id, Spot>; // of chats: the upper left corner of the card
  groups: readonly { id: Id; name: string; chats: readonly Id[] }[];
  joins: ReadonlySet<Id>; // chats that can be in a group: a task is in it with the chat that leads it, not with each of its chats
}
export interface Bunch {
  id: Id;
  name: string;
  all: readonly Id[]; // whom he put in it, also who stands beside the one that leads it
  chats: Chat[]; // those that stand in it; whom they lead stands beside them
  frame: Rect;
}
export interface Held {
  id: string; // a chat, or group:<id>
  all: [c: Chat, x: number, y: number][]; // who goes along, and where each stood
  by: Spot;
  into: Id | null; // the group it would come into, or stay in
  own: { id: Id; ground: Rect; x: number } | null; // its group as it was when he took it: so far it stays in it, and x: where the name begins
}
export const BUNCH = 'group:';
const ROOM = 34; // px between two that he put somewhere
const LINE = 40; // px beside the others of a column that still count as in it
const EDGE = 24; // px around a group that still count for one that he takes from it
export const HEAD = 34; // for the name of a group, seen from near: m.head is what it has now

type Box = [x0: number, y0: number, x1: number, y1: number];
const hits = (a: Box, b: Box) => a[0] < b[2] + ROOM && b[0] < a[2] + ROOM && a[1] < b[3] + ROOM && b[1] < a[3] + ROOM;
const by = (b: Box, x: number, y: number): Box => [b[0] + x, b[1] + y, b[2] + x, b[3] + y];
const boxOf = (c: Chat, x = c.X, y = c.Y): Box => [x - c.ext.L, y - c.U, x + c.ext.R, y + c.D];
const around = (all: readonly Box[]): Box => [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];
const rect = ([x, y, x1, y1]: Box): Rect => ({ x, y, w: x1 - x, h: y1 - y });

export const led = (c: Chat): Chat[] => c.kids.filter((k) => !k.away);
export const withLed = (c: Chat): Chat[] => [c, ...led(c).flatMap(withLed)];
// All the ground it needs, also between it and those it leads: words stand there.
function ground(c: Chat, without?: Chat): Box[] {
  const kids = led(c).filter((k) => k !== without);
  const spine: Box[] = kids.length ? [[c.X + c.ext.R, c.Y - 90, Math.min(...kids.map((k) => k.X - k.ext.L)), c.Y + 80]] : [];
  return [boxOf(c), ...spine, ...kids.flatMap((k) => ground(k, without))];
}
const shift = (c: Chat, x: number, y: number) => {
  for (const q of withLed(c)) {
    q.X += x;
    q.Y += y;
  }
};
// How far down it has to go until nothing of it lies on what stands there.
function down(own: readonly Box[], there: readonly Box[]): { y: number; first: Box | null } {
  let y = 0;
  let first: Box | null = null;
  for (let n = 0; n < 500; n++) {
    const hit = there.find((t) => own.some((o) => hits(by(o, 0, y), t)));
    if (!hit) break;
    first ??= hit;
    y = Math.max(y + 1, ...own.filter((o) => hits(by(o, 0, y), hit)).map((o) => hit[3] + ROOM - o[1]));
  }
  return { y, first };
}

// His chats in the app's own column flow around what stands there. Those above something that he put into the column go up for
// it, if that is the shorter way.
function flow(line: readonly Chat[], there: readonly Box[]): void {
  const said = (c: Chat): Box => [c.X - c.ext.L - 240, c.Y - 90, c.X - c.ext.L, c.Y + 4]; // what he said to it stands there
  const at = line.map((c) => ({ c, y: c.Y, own: [...ground(c), said(c)].map((b) => by(b, 0, -c.Y)) }));
  const run = (start: number) => {
    let [low, up] = [0, 0]; // how much lower than the app wants it the last one stands
    let far = Math.abs(start) * 0.001;
    const ys = at.map(({ y, own }) => {
      const want = y + start + low;
      const { y: more, first } = down(own.map((b) => by(b, 0, want)), there);
      if (first && !up && want < (first[1] + first[3]) / 2) up = Math.max(...own.filter((o) => o[2] > first[0] && o[0] < first[2]).map((o) => o[3] + want + ROOM - first[1]), 0);
      low += more;
      far += Math.abs(start + low);
      return want + more;
    });
    return { ys, far, up };
  };
  let best = run(0);
  for (let n = 0, last = best, start = 0; n < 4 && last.up > 0; n++) {
    start -= last.up;
    last = run(start);
    if (last.far < best.far) best = last;
  }
  let low = best.ys[0]! - at[0]!.y;
  at.forEach(({ c, y }, i) => {
    const by = best.ys[i]! - y;
    c.broken = Math.abs(by - low) > 0.5;
    low = by;
    shift(c, 0, by);
  });
}

// Called once each frame, when the app has put its own column (line) in order. lay: puts a chat at 0, 0 with those it leads.
export function stand(m: Model, line: readonly Chat[], lay: (c: Chat) => void): void {
  const away = m.chats.filter((c) => c.away);
  if (!away.length) return;
  const H = half(m);
  for (const c of away) {
    c.broken = false;
    lay(c);
    const p = m.places.get(c.id);
    if (p) shift(c, p.x + H, p.y + c.h! / 2);
  }
  // Within a group: who has a place stands there, the others below.
  const units: { top: number; box: Box[]; chats: Chat[]; loose: boolean }[] = []; // top: seen from near, so that their order is the same from far
  for (const g of m.bunches) {
    const at = [...g.chats].sort((a, b) => Number(m.places.has(b.id)) - Number(m.places.has(a.id)) || a.Y - b.Y);
    const box: Box[] = [];
    const left = m.places.get(at[0]!.id)?.x ?? 0;
    for (const c of at) {
      if (!m.places.has(c.id)) shift(c, left + H - c.X, (box.length ? around(box)[3] + ROOM : 0) + c.U - c.Y);
      shift(c, 0, down(ground(c), box).y);
      box.push(...ground(c));
    }
    const [x0, y0, x1, y1] = around(box);
    units.push({ top: y0 - HEAD, box: [[x0, y0 - m.head, x1, y1]], chats: at, loose: !m.places.has(at[0]!.id) });
  }
  for (const c of away) if (c.bunch === null) units.push({ top: boxOf(c)[1], box: ground(c), chats: [c], loose: false });
  const there: Box[] = [];
  const put = ({ box, chats }: (typeof units)[number], y: number) => {
    y += down(box.map((b) => by(b, 0, y)), there).y;
    for (const c of chats) shift(c, 0, y);
    there.push(...box.map((b) => by(b, 0, y)));
  };
  for (const u of units.filter((u) => !u.loose).sort((a, b) => a.top - b.top)) put(u, 0);
  if (line.length) flow(line, there);
  // Groups that he never moved, or tidied up, follow below the column.
  let low = line.length ? around(line.flatMap((c) => ground(c)))[3] + ROOM : 0;
  const x = line.length ? Math.min(...line.map((c) => c.X)) : H;
  for (const c of line) there.push(...ground(c));
  for (const u of units.filter((q) => q.loose)) {
    const over = x - u.chats[0]!.X;
    for (const c of u.chats) shift(c, over, 0);
    u.box = u.box.map((b) => by(b, over, 0));
    put(u, low - u.box[0]![1]);
    low = there.at(-1)![3] + ROOM;
  }
}

// Around the cards of each group, wherever they are now: its name stands there, and what is dropped in it comes into it. The group
// of a chat that he holds stays as it was.
export function frames(m: Model): void {
  for (const g of m.bunches) {
    if (m.held?.own?.id === g.id) continue;
    const [x0, y0, x1, y1] = around(g.chats.map((c) => boxOf(c, c.x, c.y)));
    g.frame = rect([x0, y0 - m.head, x1, y1]);
  }
}

/* ---------- in his hand ---------- */

export function lift(m: Model, id: string): Held | null {
  const c = m.byId.get(id);
  const g = m.bunches.find((x) => BUNCH + x.id === id);
  const all = (c?.is === 'chat' ? withLed(c) : (g?.chats.flatMap(withLed) ?? [])).map((q): Held['all'][number] => [q, q.x, q.y]);
  const own = c?.is === 'chat' ? groundOf(m, id) : null;
  return all.length ? { id, all, by: { x: 0, y: 0 }, into: own?.id ?? null, own } : null;
}
// All cards of its group, also those beside the chat that leads them, with the name.
function groundOf(m: Model, id: Id): Held['own'] {
  const g = m.bunches.find((b) => b.all.includes(id));
  if (!g) return null;
  const H = half(m);
  const [x0, y0, x1, y1] = around(m.chats.filter((c) => g.all.includes(c.id)).map((c) => [c.x - H, c.y - c.h! / 2, c.x + H, c.y + c.h! / 2]));
  return { id: g.id, ground: rect([x0 - EDGE, y0 - m.head - EDGE, x1 + EDGE, y1 + EDGE]), x: Math.min(...g.chats.map((c) => c.x - H)) };
}
export function carry(m: Model, held: Held, move: Spot, pointer: Spot): void {
  held.by = move;
  const c = m.byId.get(held.id);
  if (c?.is !== 'chat') return;
  const [, x, y] = held.all.find(([q]) => q === c)!; // not where it is drawn: that comes with the next frame
  const at = { x: x + move.x - half(m), y: y + move.y - c.h! / 2, w: 2 * half(m), h: c.h! };
  const { own } = held;
  const stays = own && m.bunches.some((g) => g.id === own.id) && inside(own.ground, { x: at.x + at.w / 2, y: at.y + at.h / 2 }) ? own.id : null;
  held.into = !m.joins.has(c.id) ? null : (groupUnder(at, pointer, new Map(m.bunches.filter((g) => g.id !== own?.id).map((g) => [g.id, g.frame]))) ?? stays);
}
const inside = (r: Rect, p: Spot) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

/* ---------- what the engine has to know ---------- */

// The map as the arithmetic of the earlier one takes it (arrange.ts): a chat with all it brings is an area. Those that the app
// placed are `slim`: it finds them another place. So are the groups of which he moved nothing, unless this act is about one (its).
function boardOf(m: Model, from: ReadonlyMap<Id, Spot>, its: Id | null) {
  const bunches = m.bunches.filter((g) => g.id === its || g.chats.some((c) => m.places.has(c.id)));
  const at = (c: Chat) => from.get(c.id) ?? { x: 0, y: 0 };
  const heads = [...m.roots.filter((c) => !c.away), ...m.chats.filter((c) => c.away)];
  const held = m.held && m.byId.get(m.held.id);
  if (held?.is === 'chat' && !heads.includes(held)) heads.push(held);
  const corner = new Map<Id, Spot>(); // of its card, from the corner of all it brings
  const areas = heads.map((c) => {
    const { x, y } = at(c);
    const [x0, y0, x1, y1] = around(ground(c, held?.is === 'chat' ? held : undefined).map((b) => by(b, x, y)));
    const more = (ROOM - CLOSE) / 2; // so that it leaves as much room between two as the map does
    const r = rect([x0 - more, y0 - more, x1 + more, y1 + more]);
    corner.set(c.id, { x: c.X - half(m) + x - r.x, y: c.Y - c.h! / 2 + y - r.y });
    return { ...r, key: c.id, kind: 'task', slim: !m.places.has(c.id) };
  });
  const groups = bunches.map((g) => ({ id: g.id, name: g.name, tasks: g.chats.map((c) => c.id), ...frameOf(areas.filter((a) => g.chats.some((c) => c.id === a.key))) }));
  return { board: { areas, groups } as unknown as Board, corner };
}

// Beside the name of a group: how many he put in it, not whom they lead, and what is the matter with one of them.
export function howMany(m: Model, g: Bunch): string {
  const its = g.all.flatMap((id) => (m.byId.get(id)?.is === 'chat' ? [m.byId.get(id) as Chat] : []));
  if (its.length < 2) return ''; // the card below says all of it
  const [asks, failed] = (['asks', 'failed'] as const).map((k) => its.filter((c) => c.t.st.k === k).length);
  return `${its.length} chats${asks ? `, ${asks} ${asks === 1 ? 'asks' : 'ask'} you` : failed ? `, ${failed} failed` : ''}`;
}
export const groupOf = (m: Model, id: Id): Id | null => m.bunches.find((g) => g.all.includes(id))?.id ?? null;
// What he holds is what he moves: with a chat those come into a group, or leave it, that go along in his hand and are in the same one.
function allInto(m: Model, id: Id, group: Id | null): Record<Id, Id | null> {
  const [c, own] = [m.byId.get(id), groupOf(m, id)];
  const along = own && c?.is === 'chat' ? led(c).flatMap(withLed).filter((q) => groupOf(m, q.id) === own) : [];
  return Object.fromEntries([id, ...along.map((q) => q.id)].map((k) => [k, group]));
}

// Puts something down, in a group or in none. The keys are ids of chats.
// Null: it left the map meanwhile.
function drop(m: Model, id: string, to: (b: Board) => Spot, into: Id | null, from: ReadonlyMap<Id, Spot> = new Map()): Arrange | null {
  const { board, corner } = boardOf(m, from, into ?? id.replace(BUNCH, ''));
  if (![...board.areas.map((a) => a.key), ...board.groups.map((g) => g.id)].includes(id.replace(BUNCH, ''))) return null;
  const placed = Object.fromEntries([...m.places].flatMap(([k, p]) => (corner.has(k) ? [[k, { x: p.x - corner.get(k)!.x, y: p.y - corner.get(k)!.y }]] : [])));
  const act = putDown(board, placed, id.replace(BUNCH, ''), to(board), into);
  if (!act) return null;
  // The app's own stay the app's: only what he moved and what he had placed before is kept, and the group that it came into,
  // because he put it beside those. The earlier map would show the others somewhere else, too.
  const his = new Set([id, ...m.places.keys(), ...(m.bunches.find((g) => g.id === into || BUNCH + g.id === id)?.chats.map((c) => c.id) ?? [])]);
  const places = Object.fromEntries(Object.entries(act.places ?? {}).filter(([k]) => his.has(k)).map(([k, p]) => [k, p && { x: p.x + corner.get(k)!.x / REM, y: p.y + corner.get(k)!.y / REM }]));
  // The arithmetic does not know every group that a chat leaves: not one that the app placed, nor one where it stands beside its lead.
  const tasks = id.startsWith(BUNCH) || groupOf(m, id) === into ? {} : allInto(m, id, into);
  return { ...act, places, tasks };
}
// What he held, where he let it go. The map around it is the one he saw while he held it.
export function dropped(m: Model, held: Held): Arrange | null {
  const back = new Map(held.all.map(([c]): [Id, Spot] => [c.id, { x: -held.by.x, y: -held.by.y }]));
  const name = held.id.replace(BUNCH, '');
  const at = (dx: number) =>
    drop(m, held.id, (b) => {
      const start = [...b.areas.map((a) => ({ ...a, id: a.key })), ...b.groups].find((x) => x.id === name)!;
      return { x: start.x + held.by.x + dx, y: start.y + held.by.y };
    }, held.into, back);
  const act = at(0);
  const dx = beside(m, held);
  if (!act || !dx) return act;
  // Into line it goes sideways only: where that would put it, or another one, lower or higher, it stays where he let it go.
  const line = at(dx);
  const others = (a: Arrange | null) => JSON.stringify(Object.entries(a?.places ?? {}).map(([k, p]) => [k, p && Math.round(p.y * REM), k === held.id || Math.round((p?.x ?? 0) * REM)]).sort());
  return others(line) === others(act) ? line : act;
}
// How far it is sideways from the column that it is let go in: that of the group it comes into, the one it stood in, or the one in which
// the app would put it. By hand nobody hits the edge. 0: there is none so near.
function beside(m: Model, held: Held): number {
  const c = m.byId.get(held.id);
  if (c?.is !== 'chat') return 0;
  const [, was] = held.all.find(([q]) => q === c)!;
  const there = m.chats.filter((q) => !held.all.some(([h]) => h === q));
  const group = m.bunches.find((g) => g.id === held.into)?.chats.filter((q) => there.includes(q)).map((q) => q.X) ?? [];
  const root = m.roots.find((q) => !q.away && there.includes(q));
  const app = c.parent ? c.parent.X + reach(m, c.parent) + c.ext.L : (root?.X ?? c.ext.L);
  const lines = [...(group.length ? [Math.min(...group)] : []), ...there.map((q) => q.X).filter((x) => Math.abs(x - was) < 1).slice(0, 1), app];
  const dx = lines.map((x) => x - was - held.by.x).find((d) => Math.abs(d) <= LINE + 0.01);
  return dx ?? 0;
}
// From a menu: beside those in the group, and out of it to the next free place.
export function intoGroup(m: Model, id: Id, group: Id): Arrange | null {
  const c = m.byId.get(id);
  if (c?.is !== 'chat') return null;
  if (!m.bunches.some((g) => g.id === group)) return { places: { [id]: cornerOf(m, c) }, tasks: allInto(m, id, group) }; // nothing of it is here: it begins where the chat is
  return hold(m, id, () => drop(m, id, (b) => wayInto(b, group, id), group));
}
// Out of the frame of its group. One that the app placed only counts for that: it pushes nothing.
export const outOfGroup = (m: Model, id: Id): Arrange | null => hold(m, id, () => drop(m, id, () => wayOut(boardOf(m, new Map(), groupOf(m, id)).board, id), null));
// A chat that stands beside the one that leads it is an area of its own for this.
function hold<T>(m: Model, id: Id, f: () => T): T {
  const was = m.held;
  m.held = { id, all: [], by: { x: 0, y: 0 }, into: null, own: null };
  try {
    return f();
  } finally {
    m.held = was;
  }
}
const cornerOf = (m: Model, c: Chat) => ({ x: (c.X - half(m)) / REM, y: (c.Y - c.h! / 2) / REM });
// What such an act did, in words that name the chat as its card does. Null: it is in the group where it was.
export function wordsFor(m: Model, id: string, act: Arrange, nameOf: (group: Id) => string | undefined): string | null {
  const [c, to, from] = [m.byId.get(id), act.tasks?.[id], groupOf(m, id)];
  if (c?.is !== 'chat' || to === undefined) return null;
  const more = Object.keys(act.tasks!).length - 1;
  const who = more ? `${c.name} and ${more} ${more === 1 ? 'chat' : 'chats'} it leads` : c.name;
  return to ? `${who} ${more ? 'are' : 'is'} now in ${nameOf(to)}` : `${who} left ${nameOf(from!)}`;
}
// A new group: the first stays where it is, the others come below it. Who is led by one of them stands beside that one, also if it had
// a place of its own. As with a drop those come along who go along in his hand.
export function newGroup(m: Model, ids: readonly Id[], group: Id, name: string): Arrange | null {
  const all = ids.filter((id) => m.joins.has(id)).flatMap((id) => (m.byId.get(id)?.is === 'chat' ? [m.byId.get(id) as Chat] : [])).sort((a, b) => a.Y - b.Y || a.X - b.X);
  const [first] = all;
  if (!first) return null;
  let { y } = cornerOf(m, first);
  const places: Arrange['places'] = {};
  const tasks = Object.assign({}, ...all.map((c) => allInto(m, c.id, group))) as Record<Id, Id>;
  for (const c of all) {
    if (c.parent && c.parent.id in tasks) {
      if (m.places.has(c.id)) places[c.id] = null;
      continue;
    }
    places[c.id] = { x: cornerOf(m, first).x, y };
    y += (c.h! + ROOM) / REM;
  }
  return { names: { [group]: name }, places, tasks };
}
