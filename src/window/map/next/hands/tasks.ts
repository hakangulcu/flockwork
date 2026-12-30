// What he does on the free map (wings/free.ts), as the engine has to know it: a name or a card that he lets go, a chat that goes to
// another task, a new task. Each act says where all that it touches stands from now on, so nothing else moves. Of chats, and in rem.
import { OTHER, type Arrange } from '../../../../shared/arranged';
import type { FreeAct, Id } from '../../../../shared/protocol';
import { REM, type Spot } from '../../arrange';
import { centreOf, emptyBox, isleBy, isleOf, nameNow, rootOf, seatOf, spotFor, titleOf, withKids, type Isle } from '../wings/free';
import { lookNow, sees } from '../wings/camera';
import { half } from '../wings/paths';
import type { Chat, Model } from '../wings/model';
import { laidOut, planOf, highOf, type Held } from './places';

const LINE = 90; // px beside a column that still count as in it: nobody hits its edge by hand
const NAME = 230; // px of a name (wings/free.ts)

type Cards = Map<Id, Spot>; // seen from the name

const cardsOf = (m: Model, t: Isle): Cards => new Map(t.roots.flatMap(withKids).flatMap((c) => (m.places.has(c.id) ? [[c.id, m.places.get(c.id)!] as const] : [])));
// Its name after such a change: before the middle of its column again when he placed nothing in it, and else where it stands. Its chats
// stay where he sees them.
function named(m: Model, t: Isle, seat: Spot, roots: readonly Chat[], cards: Cards, turn: number): NonNullable<FreeAct['names']>[string] {
  const here = t.mid && roots.some((c) => c.id === t.mid!.id) ? t.mid : null;
  const next = roots.filter((c) => t.laid?.at.has(c.id)).sort((a, b) => Math.abs(t.laid!.at.get(a.id)!.y) - Math.abs(t.laid!.at.get(b.id)!.y))[0];
  const mid = here ?? (next ? { id: next.id, y: t.laid!.at.get(next.id)!.y } : roots[0] ? { id: roots[0].id, y: 0 } : null);
  if (!mid || roots.some((c) => withKids(c).some((q) => cards.has(q.id)))) return nameNow(t, seat, turn, mid);
  const at = laidOut(planOf(m, { roots: [...roots], mid, places: new Map(), bunches: m.bunches.filter((b) => b.chats.every((c) => roots.includes(rootOf(c)))) }, NAME), null).at;
  const y = centreOf(roots.map((c) => ({ ...c, away: false })), at);
  return nameNow(t, { x: seat.x, y: seat.y + y }, turn, { id: mid.id, y: mid.y - y });
}
// Those of it that can be in a group go there with it.
const into = (m: Model, c: Chat, to: Isle): Arrange['tasks'] => Object.fromEntries(withKids(c).filter((q) => m.joins.has(q.id)).map((q) => [q.id, to.other ? null : to.id]));
const rem = ({ x, y }: Spot) => ({ x: x / REM, y: y / REM });
const inOrder = (all: readonly Id[], id: Id, before: Id | undefined): Id[] => {
  const rest = all.filter((x) => x !== id);
  rest.splice(before === undefined ? rest.length : rest.indexOf(before), 0, id);
  return rest;
};

// turn: of what he puts down now (nextTurn). null: nothing is another one now.
export function droppedFree(m: Model, held: Held, turn: number): Arrange | null {
  if (Math.hypot(held.by.x, held.by.y) < 1) return null;
  const t = isleBy(m, held.id);
  if (t) return { free: { names: { [t.id]: nameNow(t, { x: held.name!.x + held.by.x, y: held.name!.y + held.by.y }, turn) } } };
  const c = m.byId.get(held.id);
  const was = c?.is === 'chat' ? isleOf(m, c) : undefined;
  if (c?.is !== 'chat' || !was) return null;
  const to = m.isles!.all.find((o) => o.id === held.into) ?? was;
  const [, x, y] = held.all.find(([q]) => q === c)!;
  const spot = { x: x + held.by.x, y: y + held.by.y };
  const column = to.roots.filter((o) => o !== c && !o.away);
  const line = c.parent ? undefined : column.map((o) => o.X).find((v) => Math.abs(v - spot.x) < LINE);
  if (line !== undefined) spot.x = line;
  if (to !== was) {
    // Beside the column of a task it comes into it, between the two cards where he let it go; farther out it stays there.
    const H = half(m);
    const { X, Y } = to.him;
    const [y0, y1] = [Math.min(Y, ...column.map((o) => o.Y - o.h! / 2)) - c.h!, Math.max(Y, ...column.map((o) => o.Y + o.h! / 2)) + c.h!];
    const end = Math.max(X + 330, ...column.map((o) => o.X + H));
    if (spot.x + H > X && spot.x - H < end && spot.y > y0 && spot.y < y1) return moveTo(m, c, to, turn, column.find((o) => o.Y > spot.y));
  }
  const seat = seatOf(to);
  const at = { x: spot.x - half(m) - seat.x, y: spot.y - highOf(c) / 2 - seat.y };
  if (to === was) return { free: { names: { [to.id]: nameNow(to, seat, turn) }, cards: { [c.id]: { ...rem(at), of: to.id } } } };
  const act = moveTo(m, c, to, turn, undefined);
  return { ...act, free: { ...act.free, names: { ...act.free!.names, [to.id]: nameNow(to, seat, turn) }, cards: { ...act.free!.cards, [c.id]: { ...rem(at), of: to.id } } } };
}

// Into the column of a task: before that chat, else as the last one. Whom it leads goes along and stands beside it again.
function moveTo(m: Model, c: Chat, to: Isle, turn: number, before?: Chat): Arrange {
  const was = isleOf(m, c)!;
  const roots = to.roots.filter((o) => o !== c);
  roots.splice(before ? roots.indexOf(before) : roots.length, 0, c);
  const gone = new Set(withKids(c).map((q) => q.id));
  const without = (cards: Cards): Cards => new Map([...cards].filter(([id]) => !gone.has(id)));
  return {
    tasks: into(m, c, to),
    free: {
      names: { ...(was === to ? {} : { [was.id]: named(m, was, was.at!, was.roots.filter((o) => o !== c), without(cardsOf(m, was)), was.turn) }), [to.id]: named(m, to, seatOf(to), roots, without(cardsOf(m, to)), turn) },
      cards: Object.fromEntries([...gone].filter((id) => m.places.has(id)).map((id) => [id, null])),
      order: { [to.id]: inOrder(to.order, c.id, before?.id) },
    },
  };
}
// From a menu, or let go on a tab.
export function intoTask(m: Model, id: Id, to: Id, turn: number): Arrange | null {
  const [c, t] = [m.byId.get(id), m.isles?.all.find((o) => o.id === to)];
  return c?.is === 'chat' && t && isleOf(m, c) !== t ? moveTo(m, c, t, turn) : null;
}
// Of these chats, from above as they stand, or of none yet; at the nearest free place to the middle of what he sees, or to `near`.
export function newTask(m: Model, ids: readonly Id[], id: Id, name: string, turn: number, near?: Spot): Arrange {
  const roots = ids.flatMap((x) => {
    const c = m.byId.get(x);
    return c?.is === 'chat' && !c.parent ? [c] : [];
  }).sort((a, b) => a.Y - b.Y || a.X - b.X);
  const lead = roots[0];
  const at = lead && laidOut(planOf(m, { roots, mid: { id: lead.id, y: 0 }, places: new Map(), bunches: [] }, NAME), null);
  const y = at ? centreOf(roots.map((c) => ({ ...c, away: false })), at.at) : 0;
  const mid = lead ? { id: lead.id, y: -y } : null;
  const isle: Isle = {
    id, name, other: false, him: { x: 0, y: 0, X: 0, Y: 0 }, at: null, by: { x: 0, y: 0, air: 0 }, turn, mid, loose: false, order: roots.map((c) => c.id), own: [],
    kept: { name: false, mid: false, order: new Set() }, roots, older: [], seen: 1, laid: at ? { ...at, at: new Map([...at.at].map(([k, p]) => [k, { x: p.x, y: p.y - y }])), key: '', arranged: '' } : null,
  };
  // Without a chat it is named first: there is room for that field too, or it would push others away while he writes.
  const { naming } = m;
  if (!roots.length) m.naming = { id, el: naming?.el as HTMLElement };
  const seat = spotFor(m, isle, near, roots.length ? undefined : (at) => sees(m, emptyBox(m, at, lookNow(m)[0])));
  m.naming = naming;
  const left = new Map<Isle, Chat[]>();
  for (const c of roots) left.set(isleOf(m, c)!, [...(left.get(isleOf(m, c)!) ?? []), c]);
  const gone = new Set(roots.flatMap(withKids).map((c) => c.id));
  return {
    names: { [id]: name },
    tasks: Object.assign({}, ...roots.map((c) => into(m, c, isle))),
    free: {
      names: {
        ...Object.fromEntries([...left].map(([t, its]) => [t.id, named(m, t, t.at!, t.roots.filter((c) => !its.includes(c)), new Map([...cardsOf(m, t)].filter(([k]) => !gone.has(k))), t.turn)])),
        [id]: nameNow(isle, seat, turn),
      },
      cards: Object.fromEntries([...gone].filter((k) => m.places.has(k)).map((k) => [k, null])),
      ...(roots.length ? { order: { [id]: roots.map((c) => c.id) } } : {}),
    },
  };
}

// What such an act did, in words that name the chat as its card does. Null: it is in the task where it was.
export function wordsForTask(m: Model, id: string, act: Arrange): string | null {
  const [c, to] = [m.byId.get(id), act.tasks?.[id]];
  if (c?.is !== 'chat' || to === undefined) return null;
  const more = withKids(c).length - 1;
  const name = titleOf(m.isles!.all.find((t) => t.id === (to ?? OTHER))!);
  return `${c.name}${more ? ` and ${more} ${more === 1 ? 'chat' : 'chats'} it leads are` : ' is'} now in ${name}`;
}
