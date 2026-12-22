// Maps that nobody has, made from a seed: the same seed gives the same map.
import type { Body, Lead, Line, Talk } from '../types';

export interface Invented {
  name: string;
  bodies: Body[];
  leads: Lead[];
  talks: Talk[];
}
const WORDS = { w: 150, h: 18 };
const ROOM = WORDS.w + 40;
export const KINDS = ['alone', 'star', 'chain', 'tree', 'crowd', 'swarm'] as const;

export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function invent(seed: number, kind: (typeof KINDS)[number] = KINDS[seed % KINDS.length]!): Invented {
  const roll = dice(seed * 7919 + 13);
  const upTo = (from: number, to: number) => from + Math.floor(roll() * (to - from + 1));
  const bodies: Body[] = [];
  const add = () => {
    const id = `b${bodies.length}`;
    bodies.push({ id, w: upTo(140, 280), h: upTo(56, 170) });
    return id;
  };
  const leads: Lead[] = [];
  const talks: Talk[] = [];
  const under = (from: string) => {
    const to = add();
    leads.push({ from, to });
    return to;
  };
  const talk = (n: number) => {
    const has = new Set(talks.map((t) => [t.from, t.to].sort().join()));
    for (let k = 0; k < n * 4 && n > 0; k++) {
      const [a, b] = [bodies[upTo(0, bodies.length - 1)]!.id, bodies[upTo(0, bodies.length - 1)]!.id];
      const key = [a, b].sort().join();
      if (a === b || has.has(key)) continue;
      has.add(key);
      talks.push({ from: a, to: b, much: upTo(1, 40), room: ROOM });
      n--;
    }
  };
  const first = add();
  if (kind === 'star') {
    for (let i = 0; i < 12; i++) under(first);
    talk(upTo(0, 6));
  } else if (kind === 'chain') {
    let at = first;
    for (let i = upTo(2, 11); i > 0; i--) at = under(at);
    talk(upTo(0, 4));
  } else if (kind === 'tree') {
    while (bodies.length < 40) under(bodies[Math.floor(roll() * roll() * bodies.length)]!.id);
    talk(upTo(10, 21));
  } else if (kind === 'crowd') {
    for (let i = upTo(3, 8); i > 0; i--) add();
    for (const [i, a] of bodies.entries()) for (const b of bodies.slice(i + 1)) talks.push({ from: a.id, to: b.id, much: upTo(1, 40), room: ROOM });
  } else if (kind === 'swarm') {
    // A few chats, each with its own agents, who talk among themselves and with each other.
    const chats = [first, ...Array.from({ length: upTo(1, 4) }, add)];
    if (roll() < 0.5) for (const c of chats.slice(1)) leads.push({ from: first, to: c });
    for (const c of chats) for (let i = upTo(0, 6); i > 0; i--) under(c);
    for (const [i, a] of chats.entries()) if (chats[i + 1]) talks.push({ from: a, to: chats[i + 1]!, much: upTo(5, 60), room: ROOM });
    talk(upTo(2, 8));
  }
  return { name: `${kind} ${seed}`, bodies, leads, talks };
}

export function linesOf({ leads, talks }: Invented, words = WORDS): Line[] {
  return [
    ...leads.map((l): Line => ({ id: `${l.from}>${l.to}`, kind: 'leads', from: l.from, to: l.to })),
    ...talks.map((t): Line => ({ id: `${t.from}~${t.to}`, kind: 'talks', from: t.from, to: t.to, words })),
  ];
}
