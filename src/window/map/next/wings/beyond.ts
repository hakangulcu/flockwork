// Talks with chats of other projects. Such a chat stands as a small quiet card right below or above the one it talks with, on a
// line of its own, so that no line goes across the map. At most three; the others are counted at the top.
import { pairKey, type MapState, type Talk as Spoken } from '../../../../shared/map-data';
import { nameIn } from '../../../../shared/says';
import type { Id } from '../../../../shared/protocol';
import { rowOf } from './free';
import { MIN, one, talkOf, type Chat, type Far, type Model } from './model';
import { half } from './paths';
import { wrap } from './text';

const MOST = 3;
const LONG_AGO = 24 * 60 * MIN; // a talk that ended before is only in Messages

export const farKey = (f: Far): string => pairKey(f.here.id, f.id);

// The middle of its card.
export const farY = ({ here, below, long, h }: Far): number => here.y + (below ? 1 : -1) * (here.h! / 2 + long + h / 2);

export function beyondOf(m: Model, app: MapState, all: readonly Spoken[]): void {
  const known = new Map(app.chats.map((c) => [c.id, c]));
  m.beyond = all.flatMap((t): Far[] => {
    const [a, b] = [known.get(t.a), known.get(t.b)];
    if (!a || !b || a.projectId === b.projectId) return [];
    const [here, other] = m.byId.has(a.id) ? [m.byId.get(a.id), b] : [m.byId.get(b.id), a];
    if (here?.is !== 'chat') return [];
    return [{
      here, id: other.id, name: nameIn(other, app.tasks.find((x) => x.id === other.taskId)), project: app.projects?.find((p) => p.id === other.projectId)?.name ?? 'another project',
      vendor: app.accounts?.find((x) => x.id === other.accountId)?.provider ?? null, mine: t.last ? t.last.from === here.id : null, text: t.last?.text ?? '', count: t.sent + t.got, last: Date.parse(t.lastAt), now: false, below: true, lines: [], long: 0, h: 0,
    }];
  });
  pick(m);
}

// Which of them stand, and on which side: where no talk with a neighbour and no list is. The one he opened comes first.
export function pick(m: Model): void {
  const sides = new Map<Id, boolean[]>();
  const free = (c: Chat): boolean[] => {
    let s = sides.get(c.id);
    if (!s) {
      const row = rowOf(m, c);
      const [up, down] = [row[row.indexOf(c) - 1], row[row.indexOf(c) + 1]];
      const under = m.chats.length === 1 || c.listOn || (down && talkOf(m, c, down));
      sides.set(c.id, (s = [...(under ? [] : [true]), ...(up && talkOf(m, up, c) ? [] : [false])]));
    }
    return s;
  };
  const lately = m.beyond.filter((f) => m.now - f.last < LONG_AGO || farKey(f) === m.sel);
  const some = [...lately].sort((a, b) => Number(farKey(b) === m.sel) - Number(farKey(a) === m.sel) || b.last - a.last);
  m.far = [];
  for (const f of some) if (m.far.length < MOST && m.far.filter((x) => x.here === f.here).length < free(f.here).length) m.far.push(f);
  m.far.sort((a, b) => (farKey(a) < farKey(b) ? -1 : 1)); // two of one chat do not change places when one speaks
  for (const f of m.far) f.below = free(f.here).shift()!;
  m.farMore = lately.length - m.far.length;
}

// The room that they take beside the card of their chat.
export function farRoom(m: Model, c: Chat): void {
  for (const f of m.far) {
    if (f.here !== c) continue;
    f.now = m.now - f.last < one(m, 'fresh') * MIN;
    f.lines = f.text ? wrap(m, f.text, one(m, 'type-words'), f.now ? 500 : 400, 2 * half(m) - 81, 3) : [];
    f.long = (62 + f.lines.length * 20) * m.Z;
    f.h = 62 * m.Z;
    const all = c.h! / 2 + f.long + f.h;
    const at = f.below ? 'dn' : 'up';
    c.card[at] = Math.max(c.card[at], all);
    if (f.below) c.D = Math.max(c.D, all);
    else c.U = Math.max(c.U, all);
  }
}
