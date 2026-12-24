// Who heard a sentence, on the map: they are lit and everybody else steps back, and the ways that it went are drawn over the lines
// that are there (camera.ts shows all of them, names.ts and paint.ts have the words). A way is kept until something stands elsewhere.
import type { Id } from '../../../../shared/protocol';
import type { OnMap } from '../../../heard';
import { farKey } from './beyond';
import { NAMES, type Chat, type Far, type Model, type Say } from './model';
import { direct, kept, leadCurves, talkCurves, type Curve } from './paths';

const pairOf = (a: Id, b: Id): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function litBy(m: Model, heard: OnMap): Set<string> {
  const on = new Set<string>();
  for (const [id, h] of heard.chats) {
    on.add(id).add(`done:${id}`);
    if (h.way?.from === 'user') on.add('you').add(`you|${id}`);
    else if (h.way) on.add(pairOf(h.way.from, id));
  }
  for (const a of m.agents) if (heard.chats.has(a.chat.id)) on.add(a.id);
  for (const f of m.far) if (heard.chats.has(f.id)) on.add(farKey(f)).add(`beyond:${farKey(f)}`);
  return on;
}

// The line of who leads whom lies under a way: it is not drawn a second time.
export function isWay(m: Model, c: Chat): boolean {
  const own = m.heard?.chats.get(c.id)?.way?.from;
  return (!!own && (own === 'user' ? c.his : own === c.parent?.id)) || (!!c.parent && m.heard?.chats.get(c.parent.id)?.way?.from === c.id);
}
// The same for the line of two that talk, and for the words on it: only those on a way are there.
export const isOnWay = (m: Model, key: string): boolean => {
  const [a, b] = key.split('|') as [Id, Id];
  if (a === 'you') return m.heard?.chats.get(b)?.way?.from === 'user';
  return m.heard?.chats.get(a)?.way?.from === b || m.heard?.chats.get(b)?.way?.from === a;
};

// His words on the line to a chat: on a way those that went there with the sentence, and not what he told it since.
export const orderOf = (m: Model, c: Chat): Say | null => {
  const way = m.heard?.chats.get(c.id)?.way;
  return way?.from === 'user' ? { at: Date.parse(way.at), text: way.text } : c.order;
};

export interface Way {
  id: Id; // to whom it goes
  from: Chat | null; // null: him
  to: Chat;
  way: readonly Curve[];
  holds: boolean;
  on: boolean; // it leads to the one that he points at
}
export function waysOf(m: Model): Way[] {
  const { heard } = m;
  if (!heard) return [];
  // Back from the one that he points at, on the map or at the side.
  const back = new Set<Id>();
  const at = m.points ?? (m.hov && heard.chats.has(m.hov) ? m.hov : null);
  for (let id: string | undefined = at ?? undefined; id && !back.has(id); id = heard.chats.get(id)?.way?.from) back.add(id);
  const out: Way[] = [];
  for (const [id, h] of heard.chats) {
    const to = m.byId.get(id);
    if (to?.is !== 'chat' || !h.way) continue;
    const x = { id, to, holds: h.way.holds, on: back.has(id) };
    if (h.way.from === 'user') {
      if (to.his) out.push({ ...x, from: null, way: leadCurves(m, to) });
      continue;
    }
    const from = m.byId.get(h.way.from);
    if (from?.is === 'chat') out.push({ ...x, from, way: wayOf(m, from, to) });
  }
  // Those that may have it below the others, and what he points at on top.
  return out.sort((a, b) => Number(a.on) - Number(b.on) || Number(a.holds) - Number(b.holds));
}
// By names a little beside the middle of the first card, so that two ways that leave there do not lie on each other.
const wayOf = (m: Model, a: Chat, b: Chat): Curve[] => kept(m, `heard ${a.id}|${b.id}`, () => (m.byName && a.parent !== b && b.parent !== a ? direct(m, a, b, [9 / NAMES, 0]) : talkCurves(m, a, b)));

// A chat of another project, on its small card: whether the line to it is a way.
export const farWay = (m: Model, f: Far) => {
  const h = m.heard?.chats.get(f.id);
  return h?.way?.from === f.here.id ? { holds: h.way.holds, out: true } : m.heard?.chats.get(f.here.id)?.way?.from === f.id ? { holds: m.heard.chats.get(f.here.id)!.way!.holds, out: false } : null;
};
