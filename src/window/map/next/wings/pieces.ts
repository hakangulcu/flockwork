// The map from afar, where the letters on the cards can no longer be read: which pieces of work stand on it, what each of them says in
// letters that keep their size, and where these words stand. A piece is a task with its branch, or else a chat that he gave an order to,
// each with all that it leads, down to the next task. Nothing changes its place for it, and nothing is drawn here (paint.ts).
import type { Id } from '../../../../shared/protocol';
import { farY } from './beyond';
import { FOOT, ROOF } from './camera';
import { rightOf } from './edge';
import { MIN, clamp, ease, isLive, one, smooth, type Chat, type Look, type Model } from './model';
import { half } from './paths';
import { clean, grown, widthAt } from './text';
import { askers, lasted, plural, wantHim, when } from './world';

export type Stands = 'asks' | 'failed' | 'works' | 'still' | 'over' | 'rests'; // still: silent, or its limit is used up; over: finished or merged
export interface Piece {
  id: string; // piece:<task>, or piece:<chat>
  first: Chat; // it leads the others
  chats: Chat[];
  /* all of it, on the map */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /* its words */
  name: string;
  is: Stands;
  state: string;
  last: string; // what it waits for, why it failed, or what came last, with who said it
  at: string; // at work: when that came
  far: string; // how far it is, only as the app knows it
  bad: string; // the part of that which failed
  farFirst: boolean; // nobody is at work on the task: how far it is says more than its last words
}
export const PIECE = 'piece:';
const MOST_SAID = 300; // letters: more never has room in one line

const isOver = (c: Chat): boolean => c.t.st.k === 'rests' && c.t.st.text.startsWith('Finished');

// Of two that build both answers of a question the app itself made the second one: they are one piece.
function taskOf(m: Model, c: Chat): Id | null {
  const pair = m.tasks.get(c.now.taskId ?? '')?.pair;
  return pair?.made ? pair.other : c.now.taskId;
}
// It begins at a chat that nobody on the map leads, at one that another chat only started for another job (Chat.startedBy), and at one
// whose lead stands in another task or in none.
const begins = (m: Model, c: Chat): boolean => !c.parent || !c.now.parentId || (!!c.now.taskId && taskOf(m, c.parent) !== taskOf(m, c));

export function piecesOf(m: Model): Piece[] {
  const all = new Map<string, Chat[]>();
  const of = new Map<Id, string>();
  for (const c of m.chats) {
    if (c.vis < 0.3) continue;
    const id = (begins(m, c) ? undefined : of.get(c.parent!.id)) ?? PIECE + (taskOf(m, c) ?? c.id); // who leads comes before whom it leads
    of.set(c.id, id);
    all.set(id, [...(all.get(id) ?? []), c]);
  }
  const waits = askers(m);
  return [...all].map(([id, chats]) => pieceOf(m, id, chats, waits.filter((c) => chats.includes(c))));
}

function pieceOf(m: Model, id: string, chats: Chat[], asks: Chat[]): Piece {
  const H = half(m);
  const [first] = chats as [Chat];
  const task = m.tasks.get(taskOf(m, first) ?? '') ?? null;
  const its = (...k: Chat['t']['st']['k'][]) => chats.filter((c) => k.includes(c.t.st.k));
  const [failed, works, still, over] = [its('failed'), its('works'), its('limit', 'silent'), chats.filter(isOver)];
  const is: Stands = asks[0] ? 'asks' : failed[0] ? 'failed' : works[0] ? 'works' : still[0] ? 'still' : task?.merged || isOver(first) ? 'over' : 'rests';
  const who = (c: Chat, s: string) => (s ? `${chats.length > 1 ? `${c.role}: ` : ''}${clean(s.slice(0, MOST_SAID))}` : '');
  const one1 = asks[0] ?? failed[0] ?? still[0] ?? first;
  const state = is === 'asks' ? `${asks.length > 1 ? `${asks.length} ${wantHim(asks.length, asks.some((c) => c.cut))}` : one1.t.st.text}${m.now - one1.since < MIN ? '' : `, ${lasted(m.now - one1.since)}`}`
    : is === 'works' ? 'At work'
    : is === 'over' ? (task?.merged ? 'Merged' : `Finished ${when(m, Math.max(...over.map((c) => c.last)))}`)
    : one1.t.st.text;
  const said = chats.filter((c) => c.says.length).sort((a, b) => b.says.at(-1)!.at - a.says.at(-1)!.at)[0];
  const why = is === 'asks' ? one1.inShort || one1.asks || '' : is === 'failed' ? one1.inShort || one1.now.words?.failed?.text || '' : '';
  const n = chats.length;
  const agents = chats.reduce((a, c) => a + c.t.n.work, 0);
  const how = n < 2 ? '' : over.length === n ? `${n === 2 ? 'Both' : `All ${n}`} chats finished`
    : [works.length && `${works.length} of ${n} chats at work`, over.length && `${over.length}${works.length ? '' : ` of ${n} chats`} finished`].filter(Boolean).join(', ');
  const checks = task?.pullNews?.failed?.count;
  const marks = chats.flatMap((c) => c.agents.filter((a) => a.app > 0.5 && (isLive(a) || c.open > 0.5)).map((a) => a.gx));
  return {
    id, first, chats, is, state,
    x0: Math.min(...chats.map((c) => c.x - H), ...marks.map((x) => x - 8)), x1: Math.max(...chats.map((c) => c.x + H), ...marks.map((x) => x + 8)),
    y0: Math.min(...chats.map((c) => c.y - c.U)), y1: Math.max(...chats.map((c) => c.y + c.D)),
    name: task?.name ?? first.name,
    last: is === 'asks' || is === 'failed' ? who(one1, why) : said ? who(said, said.says.at(-1)!.text) : '',
    at: is === 'works' && said ? when(m, said.says.at(-1)!.at) : '',
    far: [task?.pull && !task.pull.merged && `Pull request ${task.pull.number} open`, how, agents && `${plural(agents, 'agent')}${works.length && n > 1 ? '' : ' at work'}`].filter(Boolean).join(' · '),
    bad: checks ? `${plural(checks, 'check')} failed` : '',
    farFirst: (is === 'over' || is === 'rests') && !!task,
  };
}

/* ---------- when they come and go ---------- */

// Letters of the cards on the screen, in px: smaller than the first the words of the pieces come, larger than the second they go.
const [FAR, NEAR] = [10, 10.8];
const letters = (m: Model, k: number): number => grown(m, one(m, 'type-words')) * k;
export const farSize = (m: Model): number => (FAR - 0.1) / grown(m, one(m, 'type-words')); // the largest at which they are there
export const isAfar = (m: Model): boolean => !m.heard && !!m.steps.get('away')?.on;
// Whether they stand there once the map is so large.
export const willBeAfar = (m: Model, k: number): boolean => !m.heard && letters(m, k) < (isAfar(m) ? NEAR : FAR);
export const awayOf = (m: Model): number => stepOf(m, 'away', m.heard ? -Infinity : -letters(m, m.k), -NEAR, -FAR);
// There or not, and never half: it comes and goes within 0.2 s. Between off and on it stays as it is, so nothing goes to and fro at a limit.
export function stepOf(m: Model, key: string, v: number, off: number, on: number): number {
  let s = m.steps.get(key);
  if (!s) m.steps.set(key, (s = { on: v >= (off + on) / 2, a: v >= (off + on) / 2 ? 1 : 0 }));
  else s.on = s.on ? v >= off : v >= on;
  ease(m, s, 'a', s.on ? 1 : 0, 16);
  if (Math.abs(s.a - Number(s.on)) < 0.02) s.a = Number(s.on);
  return s.a;
}

/* ---------- where their words stand, in px of the window ---------- */

export interface Slice { x0: number; x1: number; y0: number; y1: number }
export interface Row {
  p: Piece;
  // Its ground, from left to right: from its first card to the end of its words. Its edge goes around the cards of those above and below.
  lane: Slice[];
  y0: number; // of the lane where its words stand
  y1: number;
  x: number;
  right: number;
  big: number; // px of its name
  state: number; // where its state begins
  more: number; // and what stands behind that, where only one line has room
  second: number; // 0 to 1: there is room for a second line
  third: number;
  plate: boolean; // it leads other pieces: its name, and its state below that, in the place of its card
}
export interface Afar {
  rows: Row[];
  over: Slice | null; // no room beside the small map: the words lie over this part of it
  quiet: Piece[]; // the window is not high enough for the words of all: these have none
  more: { text: string; x: number; y: number } | null; // the line that counts them
  lanes: boolean; // false: he put the cards so that no lane goes from each piece to its words
}
type Box = [x0: number, y0: number, x1: number, y1: number];
interface Part { p: Piece | null; boxes: Box[]; x0: number; x1: number; y: number }
// Between the cards and the words; the words at most and at least; inside a lane; beside the edge of the window; the height of one line.
const [GAP, WIDEST, LEAST, PAD, EDGE, LINE] = [30, 870, 300, 14, 28, 26];
const LINES = { second: [50, 54], third: [76, 80] } as const; // px of a lane: below the first the line goes, from the second on it comes
type Step = (key: string, v: number, off: number, on: number) => number;

// step: how a limit is kept; left out, only the places are asked for.
export function rowsAt(m: Model, [k, tx, ty]: Look, step: Step = () => 1): Afar {
  const [X, Y, H] = [(x: number) => x * k + tx, (y: number) => y * k + ty, half(m)];
  const all = piecesOf(m);
  if (!all.length) return { rows: [], over: null, quiet: [], more: null, lanes: true };
  const pieceAt = new Map(all.flatMap((p) => p.chats.map((c) => [c, p] as const)));
  const leads = new Set(all.flatMap((p) => (p.first.parent && pieceAt.get(p.first.parent)) || []));
  for (const p of all) if (p.first.parent && pieceAt.get(p.first.parent) === p) leads.delete(p);
  const boxOf = (c: Chat): Box => [X(c.x - H), Y(c.y - c.h! / 2), X(c.x + H), Y(c.y + c.h! / 2 + (c.listH ?? 0) * c.open)];
  const boxesOf = (c: Chat): Box[] => {
    const wing = (sg: 1 | -1): Box[] => {
      const l = c.agents.filter((a) => a.sg === sg && a.app > 0.5 && (isLive(a) || c.open > 0.5));
      const [xs, ys] = [l.map((a) => a.gx), l.map((a) => a.gy)];
      return l.length ? [[X(Math.min(...xs)) - 3, Y(Math.min(...ys)) - 3, X(Math.max(...xs)) + 3, Y(Math.max(...ys)) + 3]] : [];
    };
    const beyond = m.far.filter((f) => f.here === c).map((f): Box => [X(c.x - H), Y(farY(f) - f.h / 2), X(c.x + H - 40), Y(farY(f) + f.h / 2)]);
    return [boxOf(c), ...wing(1), ...wing(-1), ...beyond];
  };
  const gap = clamp(k * 20, 3, 6);
  const every = all.filter((p) => !leads.has(p));
  // The words of all are never higher than the window, or than the map if that is higher.
  const free = Math.max(m.VH - m.top.bottom - ROOF - FOOT, (Math.max(...every.map((p) => p.y1)) - Math.min(...every.map((p) => p.y0))) * k);
  // Each has one line at least; who asks him has as many as its cards leave it, unless that would take more than half of the window.
  const its = (p: Piece) => clamp((p.y1 - p.y0) * k, LINE, LINES.third[1]);
  const asks = every.filter((p) => p.is === 'asks');
  const more1 = asks.reduce((a, p) => a + its(p) + gap, 0) <= free / 2;
  const least = (p: Piece) => (more1 && p.is === 'asks' ? its(p) : LINE);
  const quiet = withoutWords(every, least, gap, free);
  const own = every.filter((p) => !quiet.includes(p));
  // The words begin beside the widest piece, or over the small map where the window ends before that.
  const end = Math.max(...every.map((p) => X(p.x1))) + GAP;
  const last = rightOf(m) - EDGE;
  const x = Math.max(Math.min(...every.map((p) => X(p.x0))) + PAD, Math.min(end, last - LEAST));
  const right = Math.max(x + 120, Math.min(last, x + WIDEST));
  const from = x < end - GAP / 2 ? x - 12 : end - GAP / 2;

  const parts: Part[] = own.map((p) => {
    const boxes = p.chats.flatMap(boxesOf);
    return { p, boxes, x0: Math.min(...boxes.map((b) => b[0])) - PAD, x1: Infinity, y: Y(p.first.y) };
  });
  const inWay = (boxes: Box[], y: number) => parts.push({ p: null, boxes, x0: Math.min(...boxes.map((b) => b[0])), x1: Math.max(...boxes.map((b) => b[2])), y });
  for (const p of quiet) inWay(p.chats.flatMap(boxesOf), Y(p.first.y));
  const plates = new Map<Piece, Box>();
  for (const p of leads)
    for (const c of p.chats) {
      const boxes = boxesOf(c);
      inWay(boxes, Y(c.y));
      if (c !== p.first) continue;
      const [x0, y0, x1, y1] = boxes[0]!;
      const next = Math.min(...all.filter((q) => q !== p && q.first.parent && pieceAt.get(q.first.parent) === p).map((q) => X(q.x0) - PAD - 20));
      const high = Math.max(y1 - y0 + 8, 56);
      plates.set(p, [x0 - PAD, (y0 + y1 - high) / 2, Math.max(x1 + PAD, Math.min(next, x0 + 260)), (y0 + y1 + high) / 2]);
    }

  const lanes = lanesOf(parts, from, gap);
  const state = x + 22 + Math.max(0, ...own.map((p) => widthAt(m, p.name, 18, 600))) + 22;
  const more = state + Math.max(0, ...own.map((p) => widthAt(m, p.state, 14, 600))) + 26;
  const spots = apart(own.map((p) => {
    const l = lanes?.get(p)?.at(-1);
    return { p, y0: l?.y0 ?? Y(p.y0), y1: l?.y1 ?? Math.min(Y(p.y1), Y(p.y0) + 84) };
  }), least, gap, free - (quiet.length ? LINE : 0));
  const bigOf = (high: number) => Math.round((14 + 4 * smooth(30, 78, high)) * 2) / 2;
  const rows = spots.map(({ p, y0, y1 }): Row => {
    const lane = lanes?.get(p) ?? [];
    const near = lane.at(-1);
    if (near && Math.abs(near.y0 - y0) < 4) near.y0 = y0; // no step for a hair's breadth
    if (near && Math.abs(near.y1 - y1) < 4) near.y1 = y1;
    const high = y1 - y0;
    return {
      p, lane: [...lane, { x0: lanes ? from : x - 12, x1: right + PAD, y0, y1 }], y0, y1, x, right, big: bigOf(high), plate: false, more,
      state: Math.max(x + 60, Math.min(state, right - widthAt(m, p.state, 14, 600))), second: step(`2 ${p.id}`, high, ...LINES.second), third: step(`3 ${p.id}`, high, ...LINES.third),
    };
  });
  for (const [p, [x0, y0, x1, y1]] of plates)
    rows.push({ p, lane: [{ x0, y0, x1, y1 }], y0, y1, x: x0 + PAD, right: x1 - PAD, big: widthAt(m, p.name, 18, 600) > x1 - x0 - 2 * PAD - 22 ? 14 : bigOf(y1 - y0), state: 0, more: 0, second: 1, third: 0, plate: true });
  const ys = [...parts.flatMap((p) => p.boxes.flatMap((b) => [b[1], b[3]])), ...spots.flatMap((q) => [q.y0, q.y1])];
  const n = countsOf(quiet);
  return { rows, quiet, more: n ? { text: n, x: x + 22, y: Math.max(...spots.map((q) => q.y1)) + gap + 17 } : null, over: from < end - GAP / 2 ? { x0: from, x1: right + PAD, y0: Math.min(...ys) - 12, y1: Math.max(...ys) + 12 } : null, lanes: !!lanes };
}

// Who has no line of words, because there are too many for the window: who needs him has them first, who rests last, in each the newest first.
const RANK: readonly Stands[] = ['asks', 'failed', 'works', 'still', 'over', 'rests'];
const rankOf = (p: Piece): number => Math.min(RANK.indexOf(p.is), 4); // finished or not, both rest
function withoutWords(all: readonly Piece[], least: (p: Piece) => number, gap: number, free: number): Piece[] {
  let sum = all.reduce((a, p) => a + least(p) + gap, -gap);
  if (sum <= free) return [];
  const newest = (p: Piece) => Math.max(...p.chats.map((c) => c.last));
  const need = [...all].sort((a, b) => rankOf(a) - rankOf(b) || newest(b) - newest(a));
  let n = need.length;
  while (n > 1 && sum + LINE > free) sum -= least(need[--n]!) + gap;
  return need.slice(n);
}
function countsOf(quiet: readonly Piece[]): string {
  const all = ['ask you', 'failed', 'at work', 'silent or used up', 'at rest'].flatMap((s, i) => {
    const n = quiet.filter((p) => rankOf(p) === i).length;
    return n ? [[n, s] as const] : [];
  });
  return all.length > 1 ? `${quiet.length} more: ${all.map(([n, s]) => `${n} ${s}`).join(', ')}` : all.map(([n, s]) => `${n} more ${s}`).join('');
}

// The lane of each piece up to where the words begin (until), from left to right in slices of the same height. Between two that follow
// each other lies one edge, as straight as the cards on both sides let it be. null: a card stands in the way of another piece.
function lanesOf(all: readonly Part[], until: number, gap: number): Map<Piece, Slice[]> | null {
  const parts = [...all].sort((a, b) => a.y - b.y);
  const cuts = [...new Set([until, ...parts.flatMap((p) => [p.x0, p.x1, ...p.boxes.flatMap((b) => [b[0], b[2]])])].filter((v) => v <= until).map(Math.round))].sort((a, b) => a - b);
  // For each two neighbours the room between them, slice by slice.
  const edges = new Map<string, { i: number; lo: number; hi: number }[]>();
  const slices: { x0: number; x1: number; now: number[] }[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const mid = (cuts[i]! + cuts[i + 1]!) / 2;
    const now = parts.flatMap((p, n) => (p.x0 < mid && p.x1 > mid ? [n] : []));
    slices.push({ x0: cuts[i]!, x1: cuts[i + 1]!, now });
    const at = now.map((n) => parts[n]!.boxes.filter((b) => b[0] < mid && b[2] > mid));
    let lo = -Infinity;
    const los = at.map((l) => (lo = Math.max(lo, ...l.map((b) => b[3]))));
    let hi = Infinity;
    const his = at.map(() => 0);
    for (let n = at.length - 1; n >= 0; n--) his[n] = hi = Math.min(hi, ...at[n]!.map((b) => b[1]));
    for (let n = 0; n + 1 < now.length; n++) {
      if (los[n]! > his[n + 1]! + 1) return null;
      const key = `${now[n]}|${now[n + 1]}`;
      const l = edges.get(key);
      const edge = { i, lo: los[n]!, hi: his[n + 1]! };
      if (l) l.push(edge);
      else edges.set(key, [edge]);
    }
  }
  const edgeAt = new Map<string, number>();
  for (const [key, l] of edges) {
    const [up, dn] = key.split('|').map((n) => parts[Number(n)]!.y) as [number, number];
    for (let a = 0; a < l.length; ) {
      let [lo, hi, b] = [l[a]!.lo, l[a]!.hi, a + 1];
      for (; b < l.length && l[b]!.i === l[b - 1]!.i + 1 && Math.max(lo, l[b]!.lo) <= Math.min(hi, l[b]!.hi); b++) [lo, hi] = [Math.max(lo, l[b]!.lo), Math.min(hi, l[b]!.hi)];
      const y = lo === -Infinity ? (hi === Infinity ? (up + dn) / 2 : hi - 12) : hi === Infinity ? lo + 12 : (lo + hi) / 2;
      for (; a < b; a++) edgeAt.set(`${key}|${l[a]!.i}`, y);
    }
  }
  const out = new Map<Piece, Slice[]>();
  const reach = parts.map((p) => [Math.min(...p.boxes.map((b) => b[1])) - 12, Math.max(...p.boxes.map((b) => b[3])) + 12] as const);
  slices.forEach(({ x0, x1, now }, i) =>
    now.forEach((at, n) => {
      const { p } = parts[at]!;
      if (!p) return;
      const [up, dn] = [now[n - 1], now[n + 1]];
      let y0 = Math.max(reach[at]![0], up === undefined ? -Infinity : edgeAt.get(`${up}|${at}|${i}`)! + gap / 2);
      let y1 = Math.min(reach[at]![1], dn === undefined ? Infinity : edgeAt.get(`${at}|${dn}|${i}`)! - gap / 2);
      if (y1 - y0 < 2) [y0, y1] = [(y0 + y1) / 2 - 1, (y0 + y1) / 2 + 1];
      const l = out.get(p) ?? [];
      out.set(p, l);
      const was = l.at(-1);
      if (was && Math.abs(was.y0 - y0) < 0.5 && Math.abs(was.y1 - y1) < 0.5) was.x1 = x1;
      else l.push({ x0, x1, y0, y1 });
    }));
  return out;
}
// One below the other, each at least as high as it has to be, and each as near as it can be to where it wants to stand. Where all together are higher
// than free the highest get lower.
function apart<T extends { p: Piece; y0: number; y1: number }>(all: readonly T[], least: (p: Piece) => number, gap: number, free: number): T[] {
  let most = Infinity;
  const high = (t: T) => Math.max(least(t.p), Math.min(most, t.y1 - t.y0));
  const sum = () => all.reduce((a, t) => a + high(t) + gap, -gap);
  if (sum() > free) for (let i = 0, [lo, hi] = [LINE, free]; i < 12; i++) {
    most = (lo + hi) / 2;
    if (sum() > free) hi = most;
    else lo = most;
    most = lo;
  }
  const groups: { of: T[]; at: number; h: number }[] = [];
  for (const t of [...all].sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1)) {
    let now = { of: [t], h: high(t), at: (t.y0 + t.y1 - high(t)) / 2 };
    for (let up = groups.at(-1); up && up.at + up.h + gap > now.at; up = groups.at(-1)) {
      groups.pop();
      const [a, b] = [up.of.length, now.of.length];
      now = { of: [...up.of, ...now.of], h: up.h + gap + now.h, at: (up.at * a + (now.at - up.h - gap) * b) / (a + b) };
    }
    groups.push(now);
  }
  return groups.flatMap(({ of, at }) => {
    let y = at;
    return of.map((t) => {
      const o = { ...t, y0: y, y1: y + high(t) };
      y = o.y1 + gap;
      return o;
    });
  });
}

// What a screen reader says of each, from top to bottom: the pieces stand there in the place of the chats.
export function afarReader(m: Model): { id: string; name: string }[] {
  const { rows, quiet } = rowsAt(m, [m.k, m.tx, m.ty]);
  const says = (p: Piece) => [p.name, p.state, p.last, [p.bad, p.far.replaceAll(' · ', ', ')].filter(Boolean).join(', ')].filter(Boolean).join('. ');
  return [...rows.map((r) => r.p), ...quiet].sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1).map((p) => ({ id: p.id, name: says(p) }));
}
