// Where chats stand that he moved, and those he put together under a name. What he put down stays there; when two of them need the
// same room (one unfolds, or the window is another one) the lower one goes down for as long as that is so. All others are the
// app's: they keep their order and go around (column.ts). A chat always brings along whom it leads. In px of the map.
import type { Chat as Protocol, Id } from '../../../../shared/protocol';
import { howBoth, standsOf } from '../../../both/words';
import type { Arrange } from '../../../../shared/arranged';
import { REM, groupUnder, type Spot } from '../../arrange';
import type { Rect } from '../../layout';
import { half, reach, winged } from '../wings/paths';
import { ease, level, one, wide, type Chat, type Model } from '../wings/model';
import { broke, talkRoom, wantHim } from '../wings/world';
import { LANE, PAD, SAID, footOf, framesOf, headOf, regroup, isBetween, isOver, isTwo, toldBy } from '../wings/groups';
import { groundOf as groundOfJob, roomOf } from '../wings/tracks';
import { ROOM, down, lay, layFrames, letGo, type Box, type Laid, type Plan, type Unit } from './column';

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
  rest: boolean; // the app chose the view in which he took it, and he did not move the map since
  own: { id: Id; ground: Rect; x: number } | null; // its group as it was when he took it: so far it stays in it, and x: where the name begins
}
export const BUNCH = 'group:';
// The app made it of two that build two answers to one question (arranged.ts): nothing is put into it, and nobody moves or renames it.
export const PAIR = 'pair:';
export const isPair = (group: Id): boolean => group.startsWith(PAIR);
const LINE = 40; // px beside the others of a column that still count as in it
const EDGE = 24; // px around a group that still count for one that he takes from it
const ORDER = 24; // px above a single chat for his order
export const HEAD = 34; // for the name of a group, seen from near: m.head is what it has now

const boxOf = (c: Chat, x = c.X, y = c.Y): Box => [x - c.ext.L, y - c.U, x + c.ext.R, y + c.D];
const around = (all: readonly Box[]): Box => [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];
const rect = ([x, y, x1, y1]: Box): Rect => ({ x, y, w: x1 - x, h: y1 - y });
export const OLDER = 26; // from him down to the line that says how many older chats there are
const by = (b: Box, x: number, y: number): Box => [b[0] + x, b[1] + y, b[2] + x, b[3] + y];

export const withLed = (c: Chat): Chat[] => [c, ...c.led.flatMap(withLed)];
// Its card with what hangs on it, and each wing, from the middle of the card.
export function ground(m: Model, c: Chat): Box[] {
  const H = half(m);
  const { up, dn } = c.wing;
  return [[-H, -c.card.up, H, c.card.dn], ...(winged(m, c, 'L') ? [[-c.ext.L, -up, -H, dn] as const] : []), ...(winged(m, c, 'R') ? [[H, -up, c.ext.R, dn] as const] : [])];
}
// One that he placed is as high as the room that it keeps, and gets smaller in the middle of that, as the others do: so nobody
// around it moves when its buttons go.
const highOf = (c: Chat): number => Math.max(c.h ?? 0, c.kept);
function planOf(m: Model): Plan {
  // Its jobs stand below whom it leads, each on so much ground that the lines are as far apart as they should be.
  const jobs = (c: Chat): Unit[] => c.jobs.map((t) => ({ id: t.id, kids: [], boxes: [[-half(m), -roomOf(m, t), half(m), roomOf(m, t)]], left: half(m), reach: half(m), h: 2 * roomOf(m, t) }));
  const boxes = (c: Chat): Box[] => {
    const [card, ...more] = ground(m, c) as [Box, ...Box[]];
    const [over, under] = [isOver(m, c) ? ORDER * m.Z : 0, !c.group && toldBy(m, c) ? SAID * m.Z : 0];
    return over || under ? [[card[0], card[1] - over, card[2], card[3] + under], ...more] : [card, ...more];
  };
  const unit = (c: Chat): Unit => ({ id: c.id, ...(c.group === c ? { frame: { pad: PAD, head: headOf(m), foot: footOf(m, c) } } : {}), kids: c.jobs.length ? [...c.kids.map(unit), ...jobs(c)] : c.kids.map(unit), boxes: boxes(c), left: c.ext.L, reach: reach(m, c), h: m.places.has(c.id) ? highOf(c) : (c.h ?? 0) });
  // Beside a wing there is room for what he said; before a bare card it needs some.
  const n = m.roots.length;
  const you = { left: n > 1 ? one(m, 'him-r') + (n > 3 ? 66 : wide(m, 'fork')) + 12 : wide(m, 'him-wing'), card: wide(m, n > 1 ? 'him-many' : 'him-bare'), r: one(m, 'him-r'), foot: m.older.length ? OLDER + 4 : 0 };
  // Beside frames the lines have no words, but in one column a single chat has them.
  if (m.deal?.framed) [you.left, you.card] = [you.left + PAD, isTwo(m) ? 0 : you.card];
  return {
    roots: m.roots.map(unit), mid: m.mid, half: half(m), places: m.places, head: m.head, gap: level(m, 'gap'), you,
    groups: m.bunches.map((g) => ({ id: g.id, chats: g.chats.map((c) => c.id), ...(isPair(g.id) ? { fixed: true as const } : {}) })),
    talks: m.rooms, sides: m.deal?.framed ? { second: m.deal.second, top: m.deal.top ?? 0, x: m.second, lane: LANE } : null,
  };
}
// What he arranged is kept, so a fault in it would come back each time the map opens. Then it stands in the order of the app.
function laidOut(plan: Plan, was: Laid | null): Laid {
  try {
    return plan.sides ? layFrames(plan, was, was?.out ?? new Set()) : lay(plan, was);
  } catch (e) {
    console.error('The map could not be laid out as it is arranged', e);
    return lay({ ...plan, places: new Map(), groups: [], mid: null }, null);
  }
}
// Two that talk get room for their words as others lose theirs, and give it back so. Never changed in place: rows.ts puts it back.
export function talkRooms(m: Model): void {
  const goal = new Map([...m.talks].filter(([, t]) => t.a.parent !== t.b && t.b.parent !== t.a && !isBetween(m, t)).map(([key, t]) => [key, talkRoom(m, t)]));
  const gap = level(m, 'gap');
  const all = [...new Set([...goal.keys(), ...m.rooms.keys()])].map((key) => {
    const o = { room: m.rooms.get(key) ?? gap };
    ease(m, o, 'room', goal.get(key) ?? gap, 5);
    return [key, o.room] as const;
  });
  m.rooms = new Map(all.filter(([key, room]) => goal.has(key) || Math.abs(room - gap) > 0.5));
}
// Called once each frame. It is laid out again only when something is another one. Returns where he stands; null:
// nobody is there.
export function stand(m: Model): Laid['him'] | null {
  if (!m.roots.length) return (m.laid = null);
  let plan = planOf(m);
  // The first frames come while he looks: who stood in the middle stays there.
  if (m.deal?.framed && m.deal.top === null) {
    const [id, at] = [m.mid?.id ?? '', m.laid?.at];
    m.deal = { ...m.deal, top: at?.has(id) ? at.get(id)!.y - laidOut(plan, null).at.get(id)!.y : 0 };
    plan = planOf(m);
  }
  const key = JSON.stringify([plan, [...m.places], [...plan.talks], [...(m.deal?.second ?? [])]]);
  if (!m.laid) m.stood = new Map();
  if (m.laid?.key !== key) {
    // The same places and groups again, as after an Undo: then who stood above whom holds again too, and
    // where he himself stood, when nothing was placed meanwhile.
    const arranged = JSON.stringify([[...m.places].sort(([a], [b]) => (a < b ? -1 : 1)), plan.groups.map((g) => [g.id, [...g.chats].sort()])]);
    const known = m.laid?.arranged === arranged ? m.laid : (m.stood.get(arranged) ?? m.laid);
    m.laid = { key, arranged, ...laidOut(plan, m.laid && { ...m.laid, ...known, him: m.laid.his.length ? m.laid.him : known!.him }) };
    m.second = Math.max(m.second, m.laid.second ?? 0);
    regroup(m);
    m.stood = new Map([...m.stood, [arranged, { his: m.laid.his, sides: m.laid.sides, past: m.laid.past, holds: m.laid.holds, took: m.laid.took, blocks: m.laid.blocks, him: m.laid.him }]]); // not changed in place, as m.rooms
  }
  for (const c of m.chats) ({ x: c.X, y: c.Y } = m.laid.at.get(c.id) ?? { x: c.X, y: c.Y });
  for (const t of m.jobs) ({ x: t.X, y: t.Y } = m.laid.at.get(t.id) ?? { x: t.X, y: t.Y });
  return m.laid.him;
}

// Around the cards of each group, wherever they are now: its name stands there, and what is dropped in it comes into it. The group
// of a chat that he holds stays as it was.
export function frames(m: Model): void {
  m.frames = framesOf(m);
  for (const g of m.bunches) {
    if (m.held?.own?.id === g.id) continue;
    const [x0, y0, x1, y1] = around([...g.chats.map((c) => boxOf(c, c.x, c.y)), ...m.frames.filter((f) => g.chats.includes(f.root)).map((f): Box => [f.x0, f.y0, f.x1, f.y1])]);
    g.frame = rect([x0, y0 - m.head, x1, y1]);
  }
}

/* ---------- in his hand ---------- */

export function lift(m: Model, id: string): Held | null {
  const c = m.byId.get(id);
  const g = m.bunches.find((x) => BUNCH + x.id === id && !isPair(x.id));
  if (c?.is === 'chat' && c.asked) return null; // no chat: it goes with the one that asked
  const all = (c?.is === 'chat' ? withLed(c) : (g?.chats.flatMap(withLed) ?? [])).map((q): Held['all'][number] => [q, q.x, q.y]);
  const own = c?.is === 'chat' ? groundOf(m, id) : null;
  return all.length ? { id, all, by: { x: 0, y: 0 }, into: own?.id ?? null, rest: false, own } : null;
}
// All cards of its group, also those beside the chat that leads them, with the name.
function groundOf(m: Model, id: Id): Held['own'] {
  const g = m.bunches.find((b) => !isPair(b.id) && b.all.includes(id));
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
  held.into = !m.joins.has(c.id) ? null : (groupUnder(at, pointer, new Map(m.bunches.filter((g) => g.id !== own?.id && !isPair(g.id)).map((g) => [g.id, g.frame]))) ?? stays);
}
const inside = (r: Rect, p: Spot) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

/* ---------- what the engine has to know ---------- */

// Beside the name of a group: how many he put in it, not whom they lead, and what is the matter with one of them.
export function howMany(m: Model, g: Bunch): string {
  if (isPair(g.id)) return m.offline || g.chats.length < 2 ? '' : howBoth(g.chats.map((c) => standsOf(c.now as Protocol)));
  const its = g.all.flatMap((id) => (m.byId.get(id)?.is === 'chat' ? [m.byId.get(id) as Chat] : []));
  if (its.length < 2) return ''; // the card below says all of it
  const [asks, failed] = [its.filter((c) => c.t.st.k === 'asks'), its.filter((c) => broke(m, c))];
  return `${its.length} chats${asks.length ? `, ${asks.length} ${wantHim(asks.length, asks.some((c) => c.cut))}` : failed.length ? `, ${failed.length} failed` : ''}`;
}
export const groupOf = (m: Model, id: Id): Id | null => m.bunches.find((g) => !isPair(g.id) && g.all.includes(id))?.id ?? null;
// What he holds is what he moves: with a chat those come into a group, or leave it, that go along in his hand and are in the same one.
function allInto(m: Model, id: Id, group: Id | null): Record<Id, Id | null> {
  const [c, own] = [m.byId.get(id), groupOf(m, id)];
  const along = own && c?.is === 'chat' ? c.led.flatMap(withLed).filter((q) => groupOf(m, q.id) === own) : [];
  return Object.fromEntries([id, ...along.map((q) => q.id)].map((k) => [k, group]));
}

// Where the upper left corner of a chat is, as the engine keeps it. One that came in this moment has no height yet: nothing is written
// for it, and in a group it stands below the others.
function cornerOf(m: Model, c: Chat, { x, y }: Spot = { x: c.X, y: c.Y }): Record<Id, Spot> {
  if (c.h === undefined) return {};
  const at = { x: (x - half(m)) / REM, y: (y - highOf(c) / 2) / REM };
  return Number.isFinite(at.x) && Number.isFinite(at.y) ? { [c.id]: at } : {};
}
// What he held, where he let it go. Only that is kept, and the cards of its group; the others give way by themselves.
export function dropped(m: Model, held: Held): Arrange | null {
  const { id, into } = held;
  const c = m.byId.get(id);
  const g = m.bunches.find((b) => BUNCH + b.id === id);
  if (!m.laid || (!g && c?.is !== 'chat')) return null; // it left the map meanwhile
  const dx = held.by.x + beside(m, held);
  const its = held.all.filter(([q]) => (g ? g.chats.includes(q) : q === c)).map(([q, x, y]): [Id, Spot] => [q.id, { x: x + dx, y: y + held.by.y }]);
  const put = letGo(planOf(m), m.laid, { its: new Map(its), by: { x: dx, y: held.by.y }, hand: new Set(held.all.flatMap(([q]) => [q.id, ...q.jobs.map((t) => t.id)])), group: g?.id ?? null, into: g ? null : into });
  const places: Arrange['places'] = Object.assign({}, ...[...put].map(([k, at]) => cornerOf(m, m.byId.get(k) as Chat, at)));
  return { places, tasks: g || groupOf(m, id) === into ? {} : allInto(m, id, into) };
}
// How far it is sideways from the column that it is let go in: that of the group it comes into, the one it stood in, or the one in which
// the app would put it. By hand nobody hits the edge. 0: there is none so near.
function beside(m: Model, held: Held): number {
  const c = m.byId.get(held.id);
  if (c?.is !== 'chat') return 0;
  const [, was] = held.all.find(([q]) => q === c)!;
  const there = m.chats.filter((q) => !held.all.some(([h]) => h === q));
  const group = m.bunches.find((g) => g.id === held.into)?.chats.filter((q) => there.includes(q)).map((q) => q.X) ?? [];
  const app = (c.parent ? c.parent.X + reach(m, c.parent) : m.deal?.second.has(c.id) ? m.second : 0) + c.ext.L;
  const lines = [...(group.length ? [Math.min(...group)] : []), ...there.map((q) => q.X).filter((x) => Math.abs(x - was) < 1).slice(0, 1), app];
  const dx = lines.map((x) => x - was - held.by.x).find((d) => Math.abs(d) <= LINE + 0.01);
  return dx ?? 0;
}
// From a menu: in the group it stands below the others, or in a group that the app placed, in the order of the app.
export function intoGroup(m: Model, id: Id, group: Id): Arrange | null {
  return m.byId.get(id)?.is === 'chat' ? { places: m.places.has(id) ? { [id]: null } : {}, tasks: allInto(m, id, group) } : null;
}
// Out of the frame of its group, to the nearest free place.
export function outOfGroup(m: Model, id: Id): Arrange | null {
  const c = m.byId.get(id);
  if (c?.is !== 'chat') return null;
  const all = withLed(c);
  const at = (q: Chat): Box[] => [boxOf(q), ...q.jobs.map((t) => groundOfJob(m, t, t.X, t.Y))];
  const own = around(all.flatMap(at));
  const there = [...m.chats.filter((q) => !all.includes(q)).flatMap(at), ...m.bunches.map((g): Box => [g.frame.x, g.frame.y, g.frame.x + g.frame.w, g.frame.y + g.frame.h])];
  const spots = [0, ...there.flatMap((t) => [t[2] + ROOM - own[0], t[0] - ROOM - own[2]])].flatMap((x) => [0, ...there.flatMap((t) => [t[3] + ROOM - own[1], t[1] - ROOM - own[3]])].map((y) => ({ x, y })));
  const near = spots.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)).find(({ x, y }) => !down([by(own, x, y)], there))!;
  return { places: cornerOf(m, c, { x: c.X + near.x, y: c.Y + near.y }), tasks: allInto(m, id, null) };
}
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
  const places: Arrange['places'] = {};
  const tasks = Object.assign({}, ...all.map((c) => allInto(m, c.id, group))) as Record<Id, Id>;
  const beside = (c: Chat) => !!c.parent && c.parent.id in tasks;
  for (const c of all) if (beside(c) && m.places.has(c.id)) places[c.id] = null;
  let y = first.Y - first.U;
  for (const c of all.filter((q) => !beside(q))) {
    Object.assign(places, cornerOf(m, c, { x: first.X, y: y + c.U }));
    y += c.U + c.D + ROOM;
  }
  return { names: { [group]: name }, places, tasks };
}
