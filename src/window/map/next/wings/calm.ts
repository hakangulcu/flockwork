// The wings of a chat with many agents: every agent is a dot of its team and stays where it is, and only who has news has words
// beside it, as near to its own dot as the others allow.
import { HALVES, MIN, WINGS, clamp, ease, isLive, isOpen, isSilent, lerp, level, one, wide, type Agent, type Chat, type Half, type Model, type Note, type Wing } from './model';
import { half } from './paths';
import { grown, wrapAt } from './text';
import { when, doing, lasted, why } from './world';

// Whether he can ask for more names, or for fewer again: an agent at work stands in the window as a dot without its name.
export const canName = (m: Model): boolean =>
  m.chats.some((c) => c.big && c.open > 0.5 && c.inside > 0.5 && (m.names || c.agents.some((a) => a.st === 'work' && a.app > 0.5 && !a.named)));

// Words keep the size of reading when one comes nearer.
export const reading = (m: Model): number => Math.min(1, 1.12 / m.k);
// How far a dot stands inside the bow, at its height.
export function bend(m: Model, c: Chat, y: number): number {
  const p = Math.min(1.04, Math.abs(y) / Math.max(480, m.VH * 0.54)); // the bow is as high as the window
  return ((wide(m, 'bend') * (1 - Math.sqrt(1 - 0.9 * p * p))) / 0.684) * (1 - (c.flat ?? 0));
}
// Few at work or failed, and nobody of a workflow at work: whoever finished leaves the wing. Many begin at 25, and few again at 18, so
// that it does not jump to and fro. Between two steps of a workflow nobody of it may be at work for a moment.
const [FEW, AGAIN, STEP] = [24, 18, 10_000];
export function fewOf(m: Model, c: Chat): boolean | undefined {
  if (!c.big || c.agents.some((a) => a.now.run && (a.st === 'work' || (a.end !== null && m.now - a.end < STEP)))) return undefined;
  return c.agents.filter(isLive).length <= (c.few === false ? AGAIN : FEW);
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
function newsOf(m: Model, a: Agent, near: boolean): (Omit<Note, 'lines' | 'under' | 'h'> & { under: string }) | null {
  const at = a.end ?? m.now;
  const fresh = m.now - at < one(m, 'stay') * MIN;
  const time = a.end === null ? '' : when(m, a.end);
  const open = a.id === m.sel;
  const name = a.now.run ? a.name : a.full;
  const say = (rank: number, when: number, text: string, weight: number, colour: Note['colour'], under: string, underColour: Note['colour'] = 'ink3') => ({ rank: open ? 0 : rank, at: when, text, weight, colour, under, underColour, still: false });
  if (a.st === 'failed') return say(1, at, name, 600, 'ink', `${why(a).replace(/\.$/, '') || 'Failed'}${time && `, ${time}`}`, 'failed');
  if (a.st === 'done' && fresh && !a.chat.listOn) return a.now.result ? say(3, at, name, 500, 'ink', `${a.now.result.replace(/\.$/, '')}, ${time}`) : say(3, at, name, 400, 'ink1', `Finished ${time}`);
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
  const few = !!c.few;
  const seen = isOpen(m, c);
  const steps = m.v.dots;
  const room: Record<Half, number> = { up: (m.VH - 76) * 0.56, dn: (m.VH - 76) * 0.45 };
  const lane = level(m, 'lane') * Z;
  const from = (h: Half, sd: Wing) => (h === 'up' ? (sd === 'L' ? lane : lerp(20, lane, c.lane!)) : sd === 'L' || c.lane! > 0.5 ? 26 : 10);
  const of = (h: Half, sd: Wing) => c.parts.filter((p) => p.half === h && p.side === sd);
  for (const p of c.parts) p.n = few ? p.list.filter((a) => !a.listed).length : p.list.reduce((n, a) => Math.max(n, a.slot + 1), 0);
  const teams = new Set(c.parts.filter((p) => p.n).map((p) => p.squad));
  ease(m, c, 'titles', teams.size > 1 || [...teams].some((s) => s.flow) ? 1 : 0, 7, seen);
  ease(m, c, 'flat', few ? 1 : 0, 7, seen);
  const HEAD = one(m, 'head') * Z * c.titles!;
  const tight = (P: number) => HALVES.some((h) => WINGS.some((sd) => of(h, sd).reduce((f, p) => f + (p.goesOn || !p.n ? 0 : HEAD) + p.n * P, from(h, sd)) > room[h]));
  if (!m.alive) c.dotStep = 0;
  while (c.dotStep < steps.length - 1 && tight(steps[c.dotStep]!)) c.dotStep++;
  const most = Math.max(1, ...HALVES.flatMap((h) => WINGS.map((sd) => of(h, sd).reduce((n, p) => n + p.n, 0))));
  ease(m, c, 'dots', few ? clamp(one(m, 'column') / most, steps[c.dotStep]!, one(m, 'column', 1)) : steps[c.dotStep]!, 5, seen);
  const P = c.dots!;
  const bow = half(m) + wide(m, 'wing-many');
  c.bow = { L: bow, R: bow };
  const q = reading(m);
  const near = (few ? Math.min(P, 14) : P) * m.k >= 17;
  const NW = wide(m, 'note-w');
  const width = Math.round((NW * Z) / q / 10) * 10;
  const noteOf = (a: Agent, all: boolean, own = false): Note | null => {
    const is = newsOf(m, a, all);
    if (!is) return null;
    const news = { ...is, still: is.still && !own };
    const lines = wrapAt(m, news.text, grown(m, 14), news.weight, width, 2, m.KF);
    // Why it failed: two lines, and the time only where the whole reason leaves room for it.
    const two = a.st === 'failed' && brief(m, news.under, 13, width, 2);
    const under = two ? (two.at(-1)!.endsWith('…') ? brief(m, why(a), 13, width, 2) : two) : news.under ? brief(m, news.under, 13, width, 1).map((s) => s.replace(/^(Silent for [^.]*)\.$/, '$1')) : [];
    return { ...news, lines, under, h: (lines.length * (news.still ? 15 : 19) + under.length * 17) * Z * q };
  };
  // No column with more than twelve, and room for their words: each has its name beside its own dot, and as much height as those need.
  // Once it was too much, a few less must do, so that the names do not come and go.
  const own = new Map<Agent, { note: Note; h: number }>();
  const gap = level(m, 'apart') * Z * q;
  let slim = few && most <= (c.slim === false ? 9 : 12);
  if (slim)
    for (const h of HALVES)
      for (const sd of WINGS) {
        let f = from(h, sd);
        for (const p of of(h, sd))
          for (const a of p.list) {
            if (a.listed) continue;
            const note = noteOf(a, true, true)!;
            own.set(a, { note, h: note.h + gap });
            f += note.h + gap;
          }
        if (f > room[h] * (c.slim === false ? 1 : 1.2)) slim = false;
      }
  c.slim = few ? slim : undefined;
  if (!m.alive) c.low = { L: 0, R: 0 };
  for (const h of HALVES)
    for (const sd of WINGS) {
      const up = h === 'up';
      const parts = of(h, sd);
      let y = from(h, sd);
      parts.forEach((p, i) => {
        ease(m, p, 'there', p.n ? 1 : 0, 5, seen);
        const head = p.goesOn ? 0 : HEAD * p.there!;
        // Each at its slot, or in a straight column one behind the other.
        let [n, at] = [0, 0];
        for (const a of p.list) {
          const o = slim ? own.get(a) : undefined;
          if (!few) ease(m, a, 'pos', (a.slot + 0.5) * P, 7, seen);
          else if (!a.listed) {
            ease(m, a, 'pos', o ? (up ? at + o.h - 9 * Z * q - gap / 2 : at + 9 * Z * q + gap / 2) : (n + 0.5) * P, 7, seen);
            n++;
            at += o?.h ?? 0;
          }
        }
        ease(m, p, 'len', slim ? at : p.n * P, 5, seen);
        if (!up) {
          p.head = y;
          y += head;
        }
        for (const a of p.list) {
          a.hp = P;
          a.ry = (up ? -1 : 1) * (y + (a.pos ?? 0));
          a.rx = bow - bend(m, c, a.ry);
        }
        const y0 = y;
        y += p.len!;
        if (up) {
          p.head = y;
          y += head;
        }
        const last = i === parts.length - 1;
        const at1 = new Map<Agent, { note: Note; p: number }>();
        if (slim) {
          for (const [a, { note }] of own) if (a.spot === p && a.app > 0.5) at1.set(a, { note, p: a.ry - 9 * Z * q + note.h / 2 });
        } else {
          const all: (Placed & { a: Agent; note: Note })[] = [];
          for (const a of p.list) {
            const note = a.app > 0.5 && !a.listed ? noteOf(a, near) : null;
            if (note) all.push({ a, note, h: note.h, y: a.ry - 9 * Z * q + note.h / 2, p: 0 });
          }
          all.sort((a, b) => a.note.rank - b.note.rank || b.note.at - a.note.at);
          const lo = up ? -(y0 + p.len! + (p.goesOn ? 40 : -4)) : y0 - 4;
          const hi = up ? -(y0 + 7) : last ? Math.max(y0 + p.len! + 8, room.dn + 6) : y0 + p.len! + 4;
          const shown = spread(all.filter((o) => !o.note.still).slice(0, near ? 9 : level(m, 'notes')), lo, hi, 13 * Z * q);
          // Who has no news shows his name only where it fits beside his own dot.
          for (const o of all) if (o.note.still && shown.every((b) => Math.abs(b.p - o.y) >= (b.h + o.h) / 2 + q)) shown.push(Object.assign(o, { p: o.y }));
          for (const o of shown) at1.set(o.a, o);
        }
        for (const a of p.list) {
          const o = at1.get(a);
          a.named = !!o;
          if (o) {
            a.note = o.note;
            if (slim || (a.na ?? 0) < 0.04) a.ny = o.p;
            ease(m, a, 'ny', o.p, 5, seen);
            if (few && !up) c.low[sd] = Math.max(c.low[sd], o.p + o.note.h / 2 + 12);
          }
          ease(m, a, 'na', o ? 1 : 0, 5, seen);
          ease(m, a, 'w', !isLive(a) && (o || (a.st === 'done' && m.now - (a.end ?? 0) < one(m, 'stay') * MIN)) ? 1 : 0, 5, seen);
        }
      });
      if (!parts.some((p) => p.n)) continue;
      if (up) c.U = Math.max(c.U, y);
      else c.D = Math.max(c.D, y + 30, few ? c.low[sd] : 0);
    }
  for (const sd of WINGS) if (c.parts.some((p) => p.side === sd && p.n)) c.ext[sd] = bow + 26 + NW;
}
