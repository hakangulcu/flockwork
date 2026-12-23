// The app's brakes: what makes it ask the user before one order goes on. Two chats that write to each other, a ring of three or
// more, and the agents of one turn. Only the counts and the words; engine.ts asks, and holds what waits for the answer.
import { AGENTS_ASK, LOOP_MESSAGES, RING_MESSAGES, type Id, type IsoTime } from '../shared/protocol.js';
import { cutTo } from '../shared/text.js';

export const pairKey = (a: Id, b: Id): string => [a, b].sort().join('|');

interface Pair {
  ids: readonly [Id, Id];
  sent: number; // by the two, since the user's last word to either, or their last "go on"
  ring: number; // the same, but since their last word to anyone in the ring that these two are in
  last: { no: number; at: IsoTime; from: Id; to: Id; messageId: Id } | null;
  no: ReadonlySet<Id> | null; // the user said no to all of these
}

// What the chats sent each other without a word from the user. Answers are not in it. Only in memory: a quit stops every
// chat, and after it none goes on before the user writes.
export class Loops {
  private readonly pairs = new Map<string, Pair>();
  private counted = 0;

  constructor(readonly most = LOOP_MESSAGES) {}

  // Whom the user has to be asked about before the next message of these two: the two, or all of the ring that they are in, who
  // writes first. Null: nobody.
  over(from: Id, to: Id): Set<Id> | null {
    const ring = this.ringOf(from);
    if (ring.size > 2 && ring.has(to) && this.inRing(ring).reduce((n, p) => n + p.ring, 0) >= RING_MESSAGES) return new Set([from, to, ...ring]);
    return (this.pairs.get(pairKey(from, to))?.sent ?? 0) >= this.most ? new Set([from, to]) : null;
  }

  refused(a: Id, b: Id): ReadonlySet<Id> | null {
    return this.pairs.get(pairKey(a, b))?.no ?? null;
  }

  count(from: Id, to: Id, messageId: Id, at: IsoTime): void {
    const { ids, sent, ring } = this.pairs.get(pairKey(from, to)) ?? { ids: [from, to] as const, sent: 0, ring: 0 };
    this.pairs.set(pairKey(from, to), { ids, sent: sent + 1, ring: ring + 1, last: { no: ++this.counted, at, from, to, messageId }, no: null });
  }

  last(who: ReadonlySet<Id>): Pair['last'] {
    return this.inRing(who).reduce<Pair['last']>((last, p) => (p.last && p.last.no > (last?.no ?? 0) ? p.last : last), null);
  }

  // The user wrote to this chat: its pairs count from zero, also after a no, and so does the ring that it is in.
  word(id: Id): void {
    const ring = this.ringOf(id);
    for (const [key, p] of this.pairs) {
      if (p.ids.includes(id) || p.no?.has(id)) this.pairs.delete(key);
      else if (ring.has(p.ids[0])) p.ring = 0;
    }
  }

  // byUser: they pressed it. Only that takes back a no that they gave before: when these go on for another reason, it stays. A no to
  // some of those that an earlier one named leaves that as it is.
  answered(who: ReadonlySet<Id>, yes: boolean, byUser: boolean): void {
    const all = [...who];
    for (const p of this.inRing(who)) if (!p.no || (yes ? byUser : !all.every((id) => p.no!.has(id)))) this.pairs.delete(pairKey(...p.ids));
    if (yes) return;
    for (const [i, a] of all.entries()) {
      for (const b of all.slice(i + 1)) if (!this.pairs.has(pairKey(a, b))) this.pairs.set(pairKey(a, b), { ids: [a, b], sent: 0, ring: 0, last: null, no: who });
    }
  }

  clear(): void {
    this.pairs.clear();
  }

  // All counts begin at zero; what the user said no to stays.
  zero(): void {
    for (const [key, p] of this.pairs) if (!p.no) this.pairs.delete(key);
  }

  sent(): { ids: readonly Id[]; n: number }[] {
    return [...this.pairs.values()].flatMap((p) => (p.sent ? [{ ids: p.ids, n: p.sent }] : []));
  }

  // All that wrote to each other, over whomever.
  private ringOf(id: Id): Set<Id> {
    const wrote = [...this.pairs.values()].filter((p) => p.ring);
    const ring = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const { ids: [a, b] } of wrote) {
        if (ring.has(a) === ring.has(b)) continue;
        ring.add(a).add(b);
        grew = true;
      }
    }
    return ring;
  }

  private inRing(who: ReadonlySet<Id>): Pair[] {
    return [...this.pairs.values()].filter(({ ids: [a, b] }) => who.has(a) && who.has(b));
  }
}

// The agents that one turn of a chat started, also those that its agents did. The turns that its CLI begins by itself, with
// what an agent brought back, go on with the same work.
export class Swarm {
  started = 0;
  since = 0; // when the first of them did
  no = false; // the user said no: none starts any more
  told = ''; // the user's answer, when the chat gets it as a message: the turn that this begins is no new order
  row = ''; // of what Night mode let go on (night.ts)
  private left = AGENTS_ASK - 1; // so many may start before the user is asked

  // One more starts, if it may.
  takes(now: number): boolean {
    if (this.no || this.left <= 0) return false;
    this.left--;
    if (!this.started++) this.since = now;
    return true;
  }

  answered(yes: boolean): void {
    this.no = !yes;
    this.left = yes ? AGENTS_ASK : 0;
  }

  // The user is asked again after as many as at the start.
  zero(): void {
    this.row = '';
    if (!this.no) this.left = AGENTS_ASK - 1;
  }
}

// "100th", "331st"
export const nth = (n: number): string => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

const NAME = 40;
export const shortName = (name: string): string => (name.length > NAME ? `${cutTo(name, NAME - 1).trimEnd()}…` : name);

export const NO_MORE_AGENTS = 'Refused: the user said no, you may start no more agents in this turn. Those at work go on. Do not try again: finish with what you have and say where things stand.';
export const AGENTS_LATER = 'The user has not said yet whether you may start more agents. This one was not started. Their answer comes to you as a new message: go on with other work, or end your turn and say what you wait for.';
export const AGENTS_CLOSED = 'This agent was not started: the user has not answered whether you may start more, and the request is closed.';
