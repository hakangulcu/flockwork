// The wings of a chat with many agents: every agent is a dot of its team and stays where it is, and only who has news has words
// beside it, as near to its own dot as the others allow.
import { HALVES, MIN, WINGS, clamp, ease, isLive, isSilent, lerp, level, one, wide, type Agent, type Chat, type Half, type Model, type Note, type Wing } from './model';
import { half } from './paths';
import { grown, wrapAt } from './text';
import { when, doing, lasted, why } from './world';

// Words keep the size of reading when one comes nearer.
export const reading = (m: Model): number => Math.min(1, 1.12 / m.k);
// How far a dot stands inside the bow, at its height.
export function bend(m: Model, y: number): number {
  const p = Math.min(1.04, Math.abs(y) / Math.max(480, m.VH * 0.54)); // the bow is as high as the window
  return (wide(m, 'bend') * (1 - Math.sqrt(1 - 0.9 * p * p))) / 0.684;
}
// A sentence that does not fit ends after its first part, if it has one.
export function brief(m: Model, s: string, size: number, room: number, most: number): string[] {
  const at = (x: string) => wrapAt(m, x, grown(m, size), 400, room, most, m.KF);
  const all = at(s);
  if (!all.at(-1)?.endsWith('…')) return all;
  const end = s.search(/[.!?;]\s/);
  const first = end > 0 ? at(s.slice(0, end + (s[end] === ';' ? 0 : 1))) : all;
  return first.at(-1)?.endsWith('…') ? all : first;
}

// What is new about somebody: that is when his name stands there. near: the dots are far enough apart for all names.
function newsOf(m: Model, a: Agent, near: boolean): Omit<Note, 'lines' | 'h'> | null {
  const at = a.end ?? m.now;
  const fresh = m.now - at < one(m, 'stay') * MIN;
  const time = a.end === null ? '' : when(m, a.end);
  const open = a.id === m.sel;
  const name = a.now.run ? a.name : a.full;
  const say = (rank: number, when: number, text: string, weight: number, colour: Note['colour'], under: string, underColour: Note['colour'] = 'ink3') => ({ rank: open ? 0 : rank, at: when, text, weight, colour, under, underColour, still: false });
  if (a.st === 'failed') return say(1, at, name, 600, 'ink', `Failed${time && `, ${time}`}`, 'failed');
  if (a.st === 'done' && fresh) return a.now.result ? say(3, at, a.now.result, 500, 'ink', `${name}, ${time}`) : say(3, at, name, 400, 'ink1', `Finished ${time}`);
  if (a.st === 'stopped' && fresh) return say(4, at, name, 400, 'ink2', `Stopped ${time}`);
  if (isSilent(m, a)) return say(5, -a.last!, name, 600, 'ink', `Silent for ${lasted(m.now - a.last!)}${why(a) ? `. ${why(a)}` : ''}`, 'ink2');
  if (a.st === 'work' && m.now - a.born < one(m, 'new') * MIN && a.born > a.chat.born + 3 * MIN) return say(6, a.born, name, 500, 'ink', `Started ${when(m, a.born)}`);
  if (!open && !(near && isLive(a))) return null;
  const under = !open && m.k <= 1.7 ? '' : isLive(a) ? doing(a) : `${a.st === 'done' ? 'Finished' : 'Stopped'} ${time}`;
  return { ...say(9, a.born, name, 400, 'ink1', under), still: !open };
}

export interface Placed {
  y: number; // where it belongs
  h: number;
  p: number; // where it stands
}
// Each as near as possible to where it belongs, and none on another. Who has no room is left out: the first ones come first.
export function spread<T extends Placed>(all: readonly T[], lo: number, hi: number, gap: number): T[] {
  let sum = -gap;
  const on = all.filter((o) => {
    if (sum + gap + o.h > hi - lo) return false;
    sum += gap + o.h;
    return true;
  });
  on.sort((a, b) => a.y - b.y);
  const n = on.length;
  if (!n) return on;
  const apart = (i: number) => on[i - 1]!.h / 2 + gap + on[i]!.h / 2;
  const p = on.map((o) => clamp(o.y, lo + o.h / 2, hi - o.h / 2));
  const [first, last] = [lo + on[0]!.h / 2, hi - on[n - 1]!.h / 2];
  for (let t = 0, moved = true; t < 50 && moved; t++) {
    moved = false;
    for (let i = 1; i < n; i++) {
      const over = p[i - 1]! + apart(i) - p[i]!;
      if (over <= 0.2) continue;
      p[i - 1]! -= over / 2;
      p[i]! += over / 2;
      moved = true;
    }
    p[0] = Math.max(p[0]!, first);
    p[n - 1] = Math.min(p[n - 1]!, last);
  }
  for (let i = 1; i < n; i++) p[i] = Math.max(p[i]!, p[i - 1]! + apart(i));
  p[n - 1] = Math.min(p[n - 1]!, last);
  for (let i = n - 2; i >= 0; i--) p[i] = Math.min(p[i]!, p[i + 1]! - apart(i + 1));
  on.forEach((o, i) => (o.p = p[i]!));
  return on;
}

export function calmWings(m: Model, c: Chat): void {
  const Z = m.Z;
  const HEAD = one(m, 'head') * Z;
  const steps = m.v.dots;
  const room: Record<Half, number> = { up: (m.VH - 76) * 0.56, dn: (m.VH - 76) * 0.45 };
  const lane = level(m, 'lane') * Z;
  const from = (h: Half, sd: Wing) => (h === 'up' ? (sd === 'L' ? lane : lerp(20, lane, c.lane!)) : sd === 'L' || c.lane! > 0.5 ? 26 : 10);
  const of = (h: Half, sd: Wing) => c.parts.filter((p) => p.half === h && p.side === sd);
  for (const p of c.parts) p.n = p.list.reduce((n, a) => Math.max(n, a.slot + 1), 0);
  const tight = (P: number) => HALVES.some((h) => WINGS.some((sd) => of(h, sd).reduce((f, p) => f + (p.goesOn ? 0 : HEAD) + p.n * P, from(h, sd)) > room[h]));
  if (!m.alive) c.dotStep = 0;
  while (c.dotStep < steps.length - 1 && tight(steps[c.dotStep]!)) c.dotStep++;
  ease(m, c, 'dots', steps[c.dotStep]!, 5);
  const P = c.dots!;
  const bow = half(m) + wide(m, 'wing-many');
  c.bow = { L: bow, R: bow };
  const q = reading(m);
  const near = P * m.k >= 17;
  const NW = wide(m, 'note-w');
  const width = Math.round((NW * Z) / q / 10) * 10;
  for (const h of HALVES)
    for (const sd of WINGS) {
      const up = h === 'up';
      const parts = of(h, sd);
      let y = from(h, sd);
      parts.forEach((p, i) => {
        ease(m, p, 'len', p.n * P, 5);
        if (!up) {
          p.head = y;
          if (!p.goesOn) y += HEAD;
        }
        for (const a of p.list) {
          a.hp = P;
          a.ry = (up ? -1 : 1) * (y + (a.slot + 0.5) * P);
          a.rx = bow - bend(m, a.ry);
        }
        const y0 = y;
        y += p.len!;
        if (up) {
          p.head = y;
          if (!p.goesOn) y += HEAD;
        }
        const all: (Placed & { a: Agent; note: Note })[] = [];
        for (const a of p.list) {
          const news = a.app > 0.5 ? newsOf(m, a, near) : null;
          if (!news) continue;
          const lines = wrapAt(m, news.text, grown(m, 14), news.weight, width, 2, m.KF);
          const under = news.under ? (brief(m, news.under, 13, width, 1)[0] ?? '').replace(/^(Silent for [^.]*)\.$/, '$1') : '';
          const high = (lines.length * (news.still ? 15 : 19) + (under ? 17 : 0)) * Z * q;
          all.push({ a, note: { ...news, lines, under, h: high }, h: high, y: a.ry - 9 * Z * q + high / 2, p: 0 });
        }
        all.sort((a, b) => a.note.rank - b.note.rank || b.note.at - a.note.at);
        const last = i === parts.length - 1;
        const lo = up ? -(y0 + p.len! + (p.goesOn ? 40 : -4)) : y0 - 4;
        const hi = up ? -(y0 + 7) : last ? Math.max(y0 + p.len! + 8, room.dn + 6) : y0 + p.len! + 4;
        const shown = spread(all.filter((o) => !o.note.still).slice(0, near ? 9 : level(m, 'notes')), lo, hi, 13 * Z * q);
        // Who has no news shows his name only where it fits beside his own dot.
        for (const o of all) if (o.note.still && shown.every((b) => Math.abs(b.p - o.y) >= (b.h + o.h) / 2 + q)) shown.push(Object.assign(o, { p: o.y }));
        const at = new Map(shown.map((o) => [o.a, o]));
        for (const a of p.list) {
          const o = at.get(a);
          if (o) {
            a.note = o.note;
            if ((a.na ?? 0) < 0.04) a.ny = o.p;
            ease(m, a, 'ny', o.p, 5);
          }
          ease(m, a, 'na', o ? 1 : 0, 5);
          ease(m, a, 'w', o && !isLive(a) ? 1 : 0, 5);
        }
      });
      if (!parts.length) continue;
      if (up) c.U = Math.max(c.U, y);
      else c.D = Math.max(c.D, y + 30);
    }
  for (const sd of WINGS) if (c.parts.some((p) => p.side === sd)) c.ext[sd] = bow + 26 + NW;
}
