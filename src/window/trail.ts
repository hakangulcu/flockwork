// The trail of an order as the window lists it: which steps show with this filter and these folds, and the words for them.
// Pure: no React, no I/O.
import type { CheckKind, Id, Trail, TrailKind, TrailOf, TrailStep, TrailSummary, TrailTag } from '../shared/protocol';
import { failLine } from '../shared/checks';
import { toolArgs } from '../shared/describe';
import { callKind, editedFile, isReading, readOf } from '../shared/trail';
import { clock, type Model, type Shape } from './model';
import { mainArg, toolName, type ToolCall } from './rows';

export type TrailFilter = 'all' | TrailTag;
export const FILTERS: { id: TrailFilter; label: string; none: string }[] = [
  { id: 'all', label: 'Everything', none: '' },
  { id: 'decision', label: 'Decisions', none: 'Nobody was asked for anything, and nothing was refused or moved.' },
  { id: 'change', label: 'Changes', none: 'No file was changed with an edit tool, and nothing was committed or merged. A command can still have changed files.' },
  { id: 'problem', label: 'Problems', none: 'Nothing failed or was refused, and every question was answered, as far as the app knows.' },
];
const MANY = 6; // more commands in a row than this are one line
const ALL_OPEN = 60; // a trail with no more steps than this shows unfolded

export interface TrailLine {
  step: TrailStep;
  depth: number;
  kids: boolean;
  open: boolean;
  now: boolean; // at work, and no step below it in the list is
  rails: boolean[]; // for each step above it: does its line go on below this one?
}

// Somebody who worked on the order, not a step of theirs.
export const isPart = (s: TrailStep): boolean => ['order', 'agent', 'ask', 'tell', 'started'].includes(s.kind);

// Which steps show their own at first: down to `at`, the one asked for, and whoever is at work.
export function opensAt(trail: Trail, at: string | null = trail.at): (s: TrailStep) => boolean {
  const path = new Set<string | null>();
  const byId = new Map(trail.steps.map((s) => [s.id, s]));
  for (let id: string | null = at; id && !path.has(id); id = byId.get(id)?.parentId ?? null) path.add(id);
  // Of the many orders of a task only the one asked for.
  const alone = trail.steps.filter((s) => !s.parentId).length === 1;
  return (s) => trail.steps.length <= ALL_OPEN || (alone && !s.parentId) || path.has(s.id) || s.state === 'working' || s.state === 'waiting';
}

// Commands of one worker that stand in a row, more than a few: the step that stands for them, by the id of each.
function runsOf(steps: readonly TrailStep[]): Map<string, TrailStep> {
  const rows = new Map<string, TrailStep[]>(); // the last row of each worker
  const all: TrailStep[][] = [];
  for (const s of steps) {
    if (s.parentId === null) continue;
    if ((s.kind !== 'command' && s.kind !== 'commit') || s.by === 'user') rows.delete(s.parentId);
    else if (rows.has(s.parentId)) rows.get(s.parentId)!.push(s);
    else {
      const row = [s];
      rows.set(s.parentId, row);
      all.push(row);
    }
  }
  const out = new Map<string, TrailStep>();
  for (const row of all) {
    if (row.length <= MANY) continue;
    const first = row[0]!;
    const failed = row.filter((s) => s.state === 'failed').length;
    const spans = row.flatMap((s) => s.rows?.ranges ?? []);
    const times = row.map((s) => s.ms).filter((ms) => ms !== null);
    const run: TrailStep = {
      ...first,
      id: `g:${first.id}`,
      kind: 'command',
      text: `Ran ${row.length} commands${failed ? `, ${failed} failed` : ''}`,
      state: row.some((s) => s.state === 'working') ? 'working' : 'done',
      ms: times.length ? times.reduce((a, b) => a + b, 0) : null,
      count: undefined,
      tags: undefined,
      notes: undefined,
      ...(first.rows && spans.length ? { rows: { chatId: first.rows.chatId, ranges: [[Math.min(...spans.map((r) => r[0])), Math.max(...spans.map((r) => r[1]))]], calls: row.flatMap((s) => s.rows?.calls ?? []) } } : {}),
    };
    for (const s of row) out.set(s.id, run);
  }
  return out;
}
export const isRun = (s: TrailStep): boolean => s.id.startsWith('g:');

export function trailLines(trail: Trail, filter: TrailFilter, open: ReadonlyMap<string, boolean>, picked: string | null = null): TrailLine[] {
  const byId = new Map(trail.steps.map((s) => [s.id, s]));
  let keep: Set<string> | null = null;
  if (filter !== 'all') {
    keep = new Set();
    for (const s of trail.steps) if (s.tags?.includes(filter)) for (let at: TrailStep | undefined = s; at && !keep.has(at.id); at = byId.get(at.parentId ?? '')) keep.add(at.id);
  }
  const parents = new Set(trail.steps.flatMap((s) => (!keep || keep.has(s.id) ? (s.parentId ?? []) : [])));
  const depth = new Map<string, number>();
  const lines: TrailLine[] = [];
  const runs = keep ? new Map<string, TrailStep>() : runsOf(trail.steps);
  const at = (step: TrailStep, d: number, kids: boolean, open: boolean) => lines.push({ step, depth: d, kids, open, now: step.state === 'working', rails: [] });
  for (const step of trail.steps) {
    if (keep && !keep.has(step.id)) continue;
    const up = step.parentId;
    // Under a folded step nothing shows. With a filter all that it finds does.
    if (up !== null && (!depth.has(up) || (!keep && !open.get(up)))) continue;
    depth.set(step.id, up === null ? 0 : depth.get(up)! + 1);
    const kids = parents.has(step.id);
    const run = runs.get(step.id);
    if (run) {
      if (!depth.has(run.id)) {
        depth.set(run.id, depth.get(step.id)!);
        at(run, depth.get(run.id)!, true, !!open.get(run.id));
      }
      // Shut, it still shows what failed or goes on, what the user did, commits, and the chosen one.
      if (!open.get(run.id) && step.kind === 'command' && step.state === 'done' && step.id !== picked) continue;
      depth.set(step.id, depth.get(run.id)! + 1);
    }
    at(step, depth.get(step.id)!, kids, kids && (!!keep || !!open.get(step.id)));
  }
  const goes: boolean[] = [];
  for (const l of lines.toReversed()) {
    goes.length = Math.min(goes.length, l.depth + 1);
    l.rails = Array.from({ length: l.depth }, (_, i) => !!goes[i + 1]);
    goes[l.depth] = true;
  }
  for (const [i, l] of lines.entries()) if (l.now) for (let k = i + 1; k < lines.length && lines[k]!.depth > l.depth; k++) if (lines[k]!.now) l.now = false;
  return lines;
}

const VERB: Partial<Record<TrailKind, string>> = { ask: 'asked', tell: 'told', started: 'ran', opened: 'opened', interrupt: 'interrupted', task: 'suggested a task', command: 'ran', commit: 'ran', tool: 'used', said: 'you added', refused: 'not allowed', note: 'noted', error: 'failed' };
export function verbOf(s: TrailStep): string {
  if (s.kind === 'file') return s.state === 'failed' ? 'could not change' : 'changed';
  if (s.kind === 'command' && s.by === 'user') return 'you ran';
  if (s.kind === 'said' && s.by !== 'user') return 'wrote';
  if (s.kind === 'question') return s.state === 'waiting' ? 'asks you' : 'asked you';
  if (s.kind === 'permission') return { done: 'you allowed', failed: 'you refused', waiting: 'asks to allow' }[s.state as string] ?? 'asked to allow';
  return VERB[s.kind] ?? '';
}

export const STATE_WORDS: Record<TrailStep['state'], string> = { queued: 'Not read yet', working: 'Working', waiting: 'Waiting', done: 'Finished', failed: 'Failed', stopped: 'Not finished' };
// The dot of a step, as chats have them.
export const STATE_DOT: Record<TrailStep['state'], Shape> = { queued: 'starting', working: 'working', waiting: 'waiting', done: 'done', failed: 'crashed', stopped: 'paused' };

// "8 s", "4 min", "1 h 20 min"; nothing for less than a second.
export function took(ms: number | null): string {
  if (ms === null || !(ms >= 1000)) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

export interface CourseLine {
  step: TrailStep;
  work: TrailStep[]; // what the line stands for when it is only work, else nothing
}

const WORK: TrailKind[] = ['reads', 'file', 'command', 'tool'];
const WENT_WRONG = (s: TrailStep) => s.state === 'failed' || (s.kind === 'command' && !!s.tags?.includes('problem')); // a command also when it worked later

// The course of one chat's job, oldest first: the order, and what the chat itself did for it. What it read, changed and ran
// between two other things is one line; what failed, a commit and what the user ran stand alone.
export function courseOf(trail: Trail): CourseLine[] {
  const order = trail.steps.find((s) => s.id === trail.at) ?? trail.steps[0];
  if (!order) return [];
  const out: CourseLine[] = [{ step: order, work: [] }];
  const own = trail.steps.filter((s) => s.parentId === order.id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const step of own) {
    const works = WORK.includes(step.kind) && step.by !== 'user' && !WENT_WRONG(step);
    const last = out.at(-1)!;
    if (works && last.work.length) last.work.push(step);
    else out.push({ step, work: works ? [step] : [] });
  }
  return out;
}

// "12 files read, 3 files changed, 6 commands run"
export function workText(work: readonly TrailStep[]): string {
  const of = (kind: TrailKind) => work.filter((s) => s.kind === kind);
  const n = (list: readonly TrailStep[]) => list.reduce((sum, s) => sum + (s.count ?? 1), 0);
  const count = (x: number, one: string, many: string) => x > 0 && `${x} ${x === 1 ? one : many}`;
  return [
    ...of('reads').map((s) => s.text),
    count(of('file').length, 'file changed', 'files changed'),
    count(n(of('command')), 'command run', 'commands run'),
    count(n(of('tool')), 'other tool used', 'other tools used'),
  ].filter(Boolean).join(', ');
}

// A path as the chat sees it: from its own folder on.
export const inFolder = (path: string, cwd: string | undefined): string => (cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);

export interface Did {
  files: { path: string; calls: ToolCall[] }[];
  commands: ToolCall[];
  tools: ToolCall[];
  reads: { text: string; times: number }[];
}

// What the calls of one step come to: the files they changed, the commands, other tools, and what was only read.
export function didOf(calls: readonly ToolCall[]): Did {
  const files = new Map<string, ToolCall[]>();
  const reads = new Map<string, number>();
  const did: Did = { files: [], commands: [], tools: [], reads: [] };
  for (const t of calls) {
    const kind = callKind(t.name, t.input);
    if (kind === 'file') {
      const path = editedFile(t.input, t.diffs);
      files.set(path, [...(files.get(path) ?? []), t]);
    } else if (kind === 'command' || kind === 'commit') did.commands.push(t);
    else if (isReading(kind)) {
      const text = `${kind === 'search' ? 'Searched for ' : ''}${t.name.startsWith('mcp__') ? toolName(t.name) : readOf(t.name, t.input)}`;
      reads.set(text, (reads.get(text) ?? 0) + 1);
    } else if (kind === 'tool' || (kind === 'message' && t.status === 'failed')) did.tools.push(t); // the others are steps of their own
  }
  did.files = [...files].map(([path, list]) => ({ path, calls: list }));
  did.reads = [...reads].map(([text, times]) => ({ text, times }));
  return did;
}

// A call in one line, and how many more its text has.
export function lineOf(t: ToolCall): { text: string; more: number } {
  const text = mainArg(t.name, t.input);
  const whole = Object.values(toolArgs(t.input)).find((v): v is string => typeof v === 'string' && v.trimStart().startsWith(text)) ?? text;
  return { text, more: whole.split('\n').filter((l) => l.trim()).length - 1 };
}

// Why a call failed, in one line of what it printed.
export function whyFailed(t: ToolCall): string {
  if (/^The user refused this/.test(t.result ?? '')) return 'You refused it';
  const line = failLine(t.result ?? '');
  return line ? `Failed: ${line}` : 'Failed';
}

/* ---------- the summary ---------- */

const CHECK: Record<CheckKind, string> = { test: 'tests', types: 'types', build: 'build' };
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const END = { passed: 'passed', failed: 'failed', running: '', unknown: 'ran, the result is not known' } as const;
const SHAPE: Record<keyof typeof END, Shape> = { passed: 'done', failed: 'crashed', running: 'working', unknown: 'paused' };

// "11:51 AM", of another day with it: "Sun 11:51 AM", "Dec 3, 11:51 AM".
export function when(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  if (at.toDateString() === new Date(now).toDateString()) return clock(iso);
  return now - at.getTime() < 6 * 86_400_000 ? `${at.toLocaleDateString('en', { weekday: 'short' })} ${clock(iso)}` : `${at.toLocaleDateString('en', { month: 'short', day: 'numeric' })}, ${clock(iso)}`;
}

export interface CheckRow {
  words: string; // "Types and tests passed"
  is: Shape;
  text: string; // the command
  chatId: Id;
  by: Id | 'user';
  at: string;
  after?: string; // "3 files changed after it"
  step: string;
}
// What one command checked is one row: tests first, the other rows by time.
export function checkRows({ checks }: TrailSummary): CheckRow[] {
  const groups = new Map<string, TrailSummary['checks']>();
  for (const c of [...checks].sort((a, b) => Number(b.kind === 'test') - Number(a.kind === 'test'))) {
    const key = `${c.step} ${c.at} ${c.end}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()].map((g) => {
    const { end, text, chatId, by, at, after, step } = g[0]!;
    const kinds = g.map((c) => CHECK[c.kind]);
    const what = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0]!;
    return { words: end === 'running' ? `Now running: ${what}` : `${upper(what)} ${END[end]}`, is: SHAPE[end], text, chatId, by, at, ...(after ? { after: `${count(after, 'file', 'files')} changed after it` } : {}), step };
  });
}

// What changed in the folders of the work.
export function sumOf({ files }: TrailSummary): { files: number; added: number; removed: number } {
  const own = files.filter((f) => !f.away);
  return { files: own.length, added: own.reduce((n, f) => n + f.added, 0), removed: own.reduce((n, f) => n + f.removed, 0) };
}

export function decisionText(d: TrailSummary['decisions'][number]): string {
  if (d.answer) return `You said: ${d.answer}`;
  return { question: 'The app does not know your answer', allowed: 'You allowed it', refused: 'You refused it', unknown: 'The app does not know your answer', waiting: 'It waits for you' }[d.kind];
}

// The same in two to four lines. step: where a click on it leads.
export function sumLines(s: TrailSummary): { text: string; is?: Shape; step?: string }[] {
  const [check] = checkRows({ ...s, checks: s.checks.filter((c) => c.kind === 'test') });
  const total = sumOf(s);
  const open = s.problems.filter((p) => !p.settled);
  const of = (...kinds: TrailSummary['decisions'][number]['kind'][]) => s.decisions.filter((d) => kinds.includes(d.kind));
  const [answered, refused, waits] = [s.decisions.filter((d) => d.answer), of('refused'), of('waiting')];
  const said = [answered.length && `answered ${count(answered.length, 'question', 'questions')}`, refused.length && `refused ${count(refused.length, 'command', 'commands')}`].filter(Boolean).join(' and ');
  const decided = waits[0] ?? refused.at(-1) ?? answered.at(-1);
  return [
    check ? { text: [check.words, check.after].filter(Boolean).join(', '), is: check.is, step: check.step } : { text: 'No test was run' },
    { text: total.files ? `${count(total.files, 'file', 'files')} changed, +${total.added} −${total.removed}` : 'No file was changed with an edit tool', ...(total.files ? { step: s.files.find((f) => !f.away)!.step } : {}) },
    ...(s.problems.length ? [{ text: open.length ? count(open.length, 'problem is open', 'problems are open') : `${count(s.problems.length, 'problem', 'problems')}, settled`, is: open.length ? ('crashed' as const) : ('done' as const), step: s.problems[0]!.step }] : []),
    ...(decided ? [{ text: waits.length ? 'It waits for your answer' : `You ${said}`, ...(waits.length ? { is: 'waiting' as const } : {}), step: decided.step }] : []),
  ];
}

/* ---------- which trail ---------- */

// "What happened" of a chat in a task is that of the whole task; one order, or one message, stays what was asked for.
export function wholeTask(model: Pick<Model, 'named' | 'task' | 'standsIn'>, of: TrailOf): TrailOf {
  if (!('chatId' in of) || 'taskId' in of || of.seq !== undefined) return of;
  const chat = model.named(of.chatId);
  const taskId = chat && (model.task(chat.taskId)?.id ?? model.task(model.standsIn(chat))?.id);
  return taskId ? { taskId, chatId: chat.id } : of;
}
