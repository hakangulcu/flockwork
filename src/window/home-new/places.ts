// Where each piece of work stands on Home. At the left who needs him and what is at work, in the middle what is new, at the right what
// is from before. One piece stands in one place only, the first that fits, and what he may not have heard stands in its row there. Only an
// open question to him has a row of its own, as what came after it says something else. And how the lists keep still while he
// looks: what comes does not push away what he reads. Pure; HomeNew.tsx draws it.
import type { Id, IsoTime } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import type { Model } from '../model';
import { foundIn, isHis, SEEN_FOR, type Out, type Piece, type Waiting } from './brought';
import type { Ended } from './ended';
import type { LookRow } from './looks';

/* ---------- the rows ---------- */

interface With {
  looks: LookRow[]; // of branches that its chats pushed
  found: number; // of its task
}
export interface PieceRow extends With {
  key: string;
  p: Piece;
}
export interface EndedRow extends With {
  key: string;
  x: Ended;
  p: Piece | null;
  name: string;
  project: { id: Id; name: string };
  who: string; // the chat, where the piece has another name; ''
  only: boolean; // the piece stands nowhere else
}
export interface ResultRow extends With {
  key: string;
  p: Piece | null; // null: no chat of it is there any more, only what he may not have heard
  taskId: Id | null; // then it is of this task
  out: Out | null;
  inside: boolean; // what another chat of the piece answered him, in a row of its own
  name: string;
  project: { id: Id; name: string };
  at: IsoTime;
  isNew: boolean; // he has opened neither it nor what he may not have heard
}

export interface Places {
  lanes: Readonly<Record<string, PieceRow>>; // what else there is to say in the lane of a piece, by its key
  ended: EndedRow[]; // the newest first
  work: PieceRow[];
  limit: PieceRow[];
  silent: PieceRow[];
  results: ResultRow[]; // the newest first; with those that he opened since he came
  merge: ResultRow[];
  earlier: ResultRow[];
  older: number; // that stand only in All projects
}

const EARLIER = 5; // rows
const newest = (a: ResultRow, b: ResultRow) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key);

// looks: those that were new when he came. heard: those that he opened by now. laned: the pieces that have a lane, also when nothing waits there
// any more. stand: the new results as they stood until now.
export function placesOf(model: Model, x: { pieces: readonly Piece[]; ended: readonly Ended[]; looks: readonly LookRow[]; heard: ReadonlySet<Id>; laned: ReadonlySet<string>; stand: readonly ResultRow[] }): Places {
  const of = new Map(x.pieces.flatMap((p) => p.chats.map((id) => [id, p] as const)));
  const inPiece = <T extends { chatId: Id }>(list: readonly T[]) => (p: Piece) => list.filter((y) => of.get(y.chatId) === p);
  const [looksOf, askedOf] = [inPiece(x.looks), inPiece(x.ended)];
  const stood = new Set(x.stand.map((r) => r.key));
  const isNew = (looks: LookRow[]) => looks.some((l) => !x.heard.has(l.id));

  const lanes: Record<string, PieceRow> = {};
  const ended: EndedRow[] = [];
  const at: Record<'works' | 'limit' | 'silent', PieceRow[]> = { works: [], limit: [], silent: [] };
  const rest: ResultRow[] = [];
  const alone: LookRow[] = x.looks.filter((l) => !of.has(l.chatId));
  const result = (p: Piece, out: Out, more: Partial<ResultRow> = {}): ResultRow => ({ key: out.key, p: stillFailed(p, out.key), taskId: null, out, inside: false, looks: [], found: 0, name: p.name, project: p.project, at: out.at, isNew: out.isNew, ...more });

  // His press is a look at the agents of it that failed, and the line that says so stays as long as its row.
  const stillFailed = (p: Piece, key: string): Piece => {
    const agents = p.far.agents ?? x.stand.find((r) => r.key === key)?.p?.far.agents;
    return agents && !p.far.agents ? { ...p, far: { ...p.far, agents } } : p;
  };
  for (const p of x.pieces) {
    const [looks, asked] = [looksOf(p), askedOf(p)];
    const row: PieceRow = { key: p.key, p, looks, found: p.found };
    // Nothing came of it but the question: that row stands for the piece.
    const only = p.is === 'rests' && !!p.out?.asks && asked.length > 0 && !p.waits.length && !x.laned.has(p.key);
    asked.forEach((y, i) => ended.push(endedRow(model, y, p, only && !i ? { looks, found: p.found } : { looks: [], found: 0 }, only)));
    // What several chats of a task answered him has a row for each, also while the piece stands elsewhere: one press reads only that one.
    const inside = p.inside.filter((o) => !o.failed && !o.asks && o.isNew).map((o) => result(p, o, { inside: true, name: `${p.name} · ${o.name}` }));
    const goesOn = p.is === 'works' || p.is === 'waits'; // then only what was for him: the rest comes at the end
    const read = x.stand.filter((r) => r.inside && r.p?.key === p.key && !inside.some((y) => y.key === r.key) && (!goesOn || r.out!.marks.some((id) => isHis(model.chat(id)))));
    rest.push(...inside, ...read.map((r) => ({ ...r, isNew: false })));
    if (p.waits.length || x.laned.has(p.key)) lanes[p.key] = row;
    else if (only) continue;
    else if (p.is === 'works' || p.is === 'limit' || p.is === 'silent') at[p.is].push(row);
    else if (!p.out || p.out.waits) alone.push(...looks); // behind his trust in the project: it has not begun
    else rest.push(result(p, p.out, { looks, found: p.found, isNew: (p.out.isNew && !p.failed) || isNew(looks) }));
  }
  for (const y of x.ended) if (!of.has(y.chatId)) ended.push(endedRow(model, y, null, { looks: [], found: 0 }, false));
  for (const l of alone) rest.push({ key: `told:${l.id}`, p: null, taskId: null, out: null, inside: false, looks: [l], found: 0, name: l.name, project: l.project, at: l.merged ?? l.at, isNew: isNew([l]) });
  const tasks = new Set(x.pieces.flatMap((p) => p.chats.map((id) => model.chat(id)?.taskId)));
  for (const t of model.offline ? [] : model.tasks) {
    const found = tasks.has(t.id) ? 0 : foundIn(t);
    if (found) rest.push({ key: `task:${t.id}`, p: null, taskId: t.id, out: null, inside: false, looks: [], found, name: t.name, project: { id: t.projectId, name: model.project(t.projectId)?.name ?? '' }, at: t.unheard!.at, isNew: false });
  }

  rest.sort(newest);
  const results = rest.filter((r) => r.isNew || r.looks.length > 0 || r.inside || stood.has(r.key));
  const others = rest.filter((r) => !results.includes(r));
  const merge = others.filter((r) => r.found > 0 || !!r.p?.verdict);
  const known = others.filter((r) => !merge.includes(r));
  const earlier = known.filter((r) => model.now - Date.parse(r.at) < SEEN_FOR).slice(0, EARLIER);
  const lately = (list: PieceRow[]) => list.sort((a, b) => b.p.lastAt - a.p.lastAt);
  ended.sort((a, b) => b.x.at.localeCompare(a.x.at) || a.key.localeCompare(b.key));
  return { lanes, ended, work: lately(at.works), limit: lately(at.limit), silent: lately(at.silent), results, merge, earlier, older: known.length - earlier.length };
}

function endedRow(model: Model, x: Ended, p: Piece | null, more: With, only: boolean): EndedRow {
  const c = model.chat(x.chatId)!;
  const name = p?.name ?? nameOf(c);
  return { key: `ended:${x.chatId}:${x.id}`, x, p, name, project: p?.project ?? { id: c.projectId, name: model.project(c.projectId)?.name ?? '' }, who: p && p.chats.length > 1 && nameOf(c) !== name ? nameOf(c) : '', only, ...more };
}

// The tasks whose row on the page says that checks failed on GitHub (rows.tsx). Of two that build both answers it says that of none.
export function saysOfChecks({ lanes, ended, work, limit, silent, results, merge, earlier }: Places): Set<Id> {
  const rows = [...Object.values(lanes), ...work, ...limit, ...silent, ...[...results, ...merge, ...earlier].filter((r) => !r.inside), ...ended.filter((r) => r.only)];
  return new Set(rows.flatMap(({ p }) => (p?.taskId && p.far.more.some((x) => x.checks) ? [p.taskId] : [])));
}

/* ---------- the lists stand still ---------- */

// A new result comes in on top, but not while he points at the list: then only the head counts it. All others keep their places.
export function rowsOf<T extends { key: string }>(was: readonly T[] | null, now: readonly T[], held: boolean): { rows: T[]; more: number } {
  if (!was) return { rows: [...now], more: 0 };
  const by = new Map(now.map((x) => [x.key, x]));
  const had = new Set(was.map((x) => x.key));
  const fresh = now.filter((x) => !had.has(x.key));
  return { rows: [...(held ? [] : fresh), ...was.flatMap((x) => by.get(x.key) ?? [])], more: held ? fresh.length : 0 };
}

// While he points at the left column, its rows keep their places, so that a second press never meets another one: one that is over or
// stands elsewhere by now stays there until he looks away (gone), and one that comes waits until then. The heads count it at once.
export function heldRows<T extends { key: string }>(was: readonly T[] | null, now: readonly T[], held: boolean): { row: T; gone: boolean }[] {
  if (!was || !held) return now.map((row) => ({ row, gone: false }));
  const by = new Map(now.map((x) => [x.key, x]));
  return was.map((x) => ({ row: by.get(x.key) ?? x, gone: !by.has(x.key) }));
}

/* ---------- the lanes ---------- */

export interface Lane {
  key: string; // of the request
  p: Piece;
  w: Waiting;
  over: number | null; // since when nothing waits there any more: it says what became of it
}
export interface Lanes {
  all: Lane[];
  come: { key: string; since: number }[]; // that wait until he does not point there
  next: number | null; // when it is to be asked again though nothing changed
}
export const WAITS_MS = 10_000;

// Who waits, each with a lane that is open from the start. They stand in the order of his arrival, and who asks later comes in below the
// others. So nothing that goes on elsewhere moves a lane that asks: one that he answered keeps its place until he is away from
// there for a while, and as long as one below it asks. now: who waits, in turn. held: he points at that column. left: when he went from it last.
// rowsUntil: he points at the rows below the lanes, and looks there until then: a lane that came in would push them down.
export function lanesOf(was: Lanes | null, now: readonly { p: Piece; w: Waiting }[], { at, held, left, rowsUntil }: { at: number; held: boolean; left: number; rowsUntil?: number }): Lanes {
  if (!was) return { all: now.map(({ p, w }) => ({ key: w.key, p, w, over: null })), come: [], next: null };
  const by = new Map(now.map((x) => [x.w.key, x]));
  const all = was.all.map((l): Lane => {
    const x = by.get(l.key);
    return x ? { key: l.key, ...x, over: null } : { ...l, over: l.over ?? at };
  });
  const asksBelow = (i: number) => all.slice(i + 1).some((l) => l.over === null);
  const come: Lanes['come'] = [];
  const comesAt = (since: number) => rowsUntil ?? since + WAITS_MS;
  for (const { p, w } of now) {
    if (all.some((l) => l.key === w.key)) continue;
    // The next request of a chat stands where he answered the one before, unless somebody below would move.
    const i = all.findIndex((l, n) => l.over !== null && !!w.chat && l.w.chat === w.chat && !asksBelow(n));
    const since = was.come.find((x) => x.key === w.key)?.since ?? at;
    if (i >= 0) all[i] = { key: w.key, p, w, over: null };
    else if (!held || at >= comesAt(since)) all.push({ key: w.key, p, w, over: null });
    else come.push({ key: w.key, since });
  }
  const goesAt = (l: Lane, i: number) => (l.over === null || held || asksBelow(i) ? Infinity : Math.max(l.over, left) + WAITS_MS);
  const due = all.map(goesAt);
  const next = Math.min(...due.filter((x) => x > at), ...come.map((x) => comesAt(x.since)));
  return { all: all.filter((_, i) => due[i]! > at), come, next: next === Infinity ? null : next };
}

// Free above the first lane (down), and how far the page goes up (up), so that a lane that asks stands still in the window while
// what is above it changes. want: how much would have to be free for that; less than nothing moves the page. scrolled: how far down the page
// is; it goes back first when more is wanted.
export function holds({ down, up }: { down: number; up: number }, want: number, scrolled: number): { down: number; up: number } {
  const back = want > down ? Math.min(up, scrolled, want - down) : 0;
  const free = Math.max(0, want - back);
  return { down: free, up: up - back + (want < 0 ? -want : 0) };
}

/* ---------- the arrow keys ---------- */

export interface Spot {
  x: number; // its middle: about the same for all of one column
  y: number;
  h: number;
}
const COLUMN = 40; // px: rows of one column can begin further in than others
// Up and down in a column, left and right to the row at the same height in the next one. null: there is none.
export function nextSpot(all: readonly Spot[], at: number, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): number | null {
  const me = all[at];
  if (!me) return all.length ? 0 : null;
  const same = (x: Spot) => Math.abs(x.x - me.x) < COLUMN;
  const best = (of: (x: Spot) => boolean, far: (x: Spot) => number) => all.reduce<number | null>((n, x, i) => (i !== at && of(x) && (n === null || far(x) < far(all[n]!)) ? i : n), null);
  if (key === 'ArrowDown') return best((x) => same(x) && x.y > me.y, (x) => x.y);
  if (key === 'ArrowUp') return best((x) => same(x) && x.y < me.y, (x) => -x.y);
  const side = key === 'ArrowRight' ? 1 : -1;
  const next = Math.min(...all.filter((x) => (x.x - me.x) * side >= COLUMN).map((x) => (x.x - me.x) * side));
  return best((x) => Math.abs((x.x - me.x) * side - next) < COLUMN, (x) => (x.y > me.y ? x.y - me.y : Math.max(0, me.y - x.y - x.h + 1)));
}
