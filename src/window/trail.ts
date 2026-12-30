// The trail of an order as the window lists it: which steps show with this filter and these folds, and the words for them.
// Pure: no React, no I/O.
import type { CheckKind, Id, Trail, TrailKind, TrailOf, TrailStep, TrailSummary, TrailTag } from '../shared/protocol';
import { failLine, notAnswered } from '../shared/checks';
import { toolArgs } from '../shared/describe';
import { FAILED } from '../shared/says';
import { isUnsettled } from '../shared/verdict';
import { asksUser, callKind, CUT_WORDS, editedFile, isReading, NOT_ANSWERED, readOf } from '../shared/trail';
import { clock, shortPath, type Model, type Shape } from './model';
import { mainArg, toolName, went, type ToolCall } from './rows';

export type TrailFilter = 'all' | TrailTag;
export const FILTERS: { id: TrailFilter; label: string; none: string }[] = [
  { id: 'all', label: 'Everything', none: '' },
  { id: 'decision', label: 'Decisions', none: 'You were not asked anything, as far as the app knows.' },
  { id: 'change', label: 'Changes', none: 'No file was changed with an edit tool, and nothing was committed or merged. A command can still have changed files.' },
  { id: 'problem', label: 'Problems', none: 'Nothing failed, as far as the app knows.' },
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

// The folds after the trail was read again. A step keeps the fold it came with, or was given: nothing folds by itself when
// somebody is done. The lines that stand for a run of commands are no steps, and keep theirs too.
export function foldsAfter(was: ReadonlyMap<string, boolean>, steps: readonly TrailStep[], opens: (s: TrailStep) => boolean): ReadonlyMap<string, boolean> {
  return new Map([...was, ...steps.map((s) => [s.id, was.get(s.id) ?? opens(s)] as const)]);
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
    const [failed, cut, open] = ['failed', 'stopped', 'waiting'].map((is) => row.filter((s) => s.state === is).length) as [number, number, number];
    const ran = row.length - cut - open;
    const spans = row.flatMap((s) => s.rows?.ranges ?? []);
    const times = row.map((s) => s.ms).filter((ms) => ms !== null);
    const run: TrailStep = {
      ...first,
      id: `g:${first.id}`,
      kind: 'command',
      text: [ran > 0 && `Ran ${ran} commands`, failed && `${failed} failed`, cut && (ran ? `${cut} did not finish` : `${cut} commands did not finish`), open && `${open} without a result yet`].filter(Boolean).join(', '),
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

// The steps that the top of the page lists under this name, so that both say one number. How many: there it is counted whole.
const foundIn = ({ steps, summary: s }: Trail, filter: TrailTag): Set<string> =>
  new Set(filter === 'change' ? steps.filter((x) => x.tags?.includes(filter)).map((x) => x.id) : (filter === 'decision' ? s.decisions : s.problems).map((x) => x.step));
export function foundBy(trail: Trail, filter: TrailTag): number {
  const { open, maybe, settled } = trail.summary.counts;
  return filter === 'decision' ? trail.summary.decisions.length : filter === 'problem' ? open + maybe + settled : foundIn(trail, filter).size;
}

export function trailLines(trail: Trail, filter: TrailFilter, open: ReadonlyMap<string, boolean>, picked: string | null = null): TrailLine[] {
  const byId = new Map(trail.steps.map((s) => [s.id, s]));
  let keep: Set<string> | null = null;
  if (filter !== 'all') {
    keep = new Set();
    const found = foundIn(trail, filter);
    for (const s of trail.steps) if (found.has(s.id)) for (let at: TrailStep | undefined = s; at && !keep.has(at.id); at = byId.get(at.parentId ?? '')) keep.add(at.id);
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

const VERB: Partial<Record<TrailKind, string>> = { ask: 'asked', tell: 'told', started: 'ran', opened: 'opened', interrupt: 'interrupted', task: 'suggested a branch', command: 'ran', commit: 'ran', tool: 'used', said: 'you added', refused: 'not allowed', note: 'noted', error: 'failed' };
// A call without a result, of a chat that waits for the user: it may run, or be what he is asked about.
const isOpen = (s: TrailStep): boolean => s.state === 'waiting' && !isPart(s) && s.kind !== 'question' && s.kind !== 'permission';

// The user said No: here, or in its terminal. A refusal of the app is not by him.
export const isHisNo = (s: TrailStep): boolean => s.state === 'failed' && (s.kind === 'permission' || (s.kind === 'refused' && s.by === 'user'));
const HIS_NO = 'You refused it';
// Nobody answered whether it may run, so it did not.
export const isSilent = (s: TrailStep): boolean => s.kind === 'permission' && s.state === 'stopped' && !!s.notes?.includes(NOT_ANSWERED);
const SILENT = 'Not answered';

// A call that was cut before a result came: nobody knows how far it got.
export const isHalted = (s: TrailStep): boolean => s.state === 'stopped' && s.by !== 'user' && ['command', 'commit', 'file', 'tool'].includes(s.kind);

export function verbOf(s: TrailStep): string {
  if (isOpen(s)) return 'no result yet';
  if (isHisNo(s) || isSilent(s)) return 'did not run';
  if (isHalted(s)) return 'did not finish';
  if (s.kind === 'file') return s.state === 'failed' ? 'could not change' : 'changed';
  if (s.kind === 'command' && s.by === 'user') return 'you ran';
  if (s.kind === 'said' && s.by !== 'user') return 'wrote';
  if (s.kind === 'question') return s.state === 'waiting' ? 'asks you' : 'asked you';
  if (s.kind === 'permission') return { done: 'you allowed', waiting: 'asks to allow' }[s.state as string] ?? 'asked to allow';
  return VERB[s.kind] ?? '';
}

const STATE: Record<TrailStep['state'], [string, Shape]> = { queued: ['Not read yet', 'starting'], working: ['At work', 'working'], waiting: ['Asks you', 'waiting'], done: ['Finished', 'done'], failed: [FAILED, 'crashed'], stopped: ['Not finished', 'paused'] };

type Decisions = TrailSummary['decisions'];
// How a step stands, in the word and with the sign that a chat has for it on the other pages. An order can have ended, with a
// chat that then said what it needs from the user: the summary has that.
export function wordOf(model: Pick<Model, 'named' | 'label'>, s: TrailStep, decisions: Decisions = []): [string, Shape] {
  if (isOpen(s)) return ['No result yet', 'paused'];
  if (isHisNo(s)) return [HIS_NO, 'paused'];
  if (isSilent(s)) return [SILENT, 'paused'];
  if (isHalted(s)) return ['Did not finish', 'paused'];
  if (s.state === 'done' && isPart(s) && decisions.some((d) => d.kind === 'waiting' && d.step === s.id)) return STATE.waiting;
  if (s.state === 'waiting' && isPart(s)) {
    // Not every one waits for him.
    const c = model.named(s.chatId);
    if (c && !asksUser(c)) {
      if (c.state === 'waiting_for_chat') return [model.label(c), 'blocked'];
      if (c.state === 'account_limit') return ['Used up', 'limit'];
      if (s.kind === 'ask') return [`Waits for ${c.name}`, 'blocked']; // that has not come to it yet
    }
  }
  const [word, sign] = STATE[s.state];
  if (s.state !== 'stopped') return [word, sign];
  const cut = (how: keyof typeof CUT_WORDS) => !!s.notes?.includes(CUT_WORDS[how]);
  return [cut('stopped') || cut('interrupted') ? 'Stopped' : cut('quit') ? 'Cut off' : word, sign];
}

// The step whose word stands at the top: the newest order. Of a task that goes on first one that asks him, then one at work.
export function headOf(model: Pick<Model, 'named' | 'label'>, steps: readonly TrailStep[], task: boolean, decisions: Decisions = []): TrailStep {
  const newest = steps.findLast((s) => !s.parentId)!;
  return (task && (steps.find((s) => isPart(s) && wordOf(model, s, decisions)[1] === 'waiting') ?? steps.find((s) => s.state === 'working'))) || newest;
}

// The chat of this step waits for the user: of its calls without a result the app does not know whether they run.
export const unsure = (steps: readonly TrailStep[], of: TrailStep): boolean => steps.some((s) => (s.id === of.id || s.parentId === of.id) && s.state === 'waiting' && !isPart(s));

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
  const of = (kind: TrailKind) => work.filter((s) => s.kind === kind && s.state !== 'waiting' && s.state !== 'stopped');
  const n = (list: readonly TrailStep[]) => list.reduce((sum, s) => sum + (s.count ?? 1), 0);
  const count = (x: number, one: string, many: string) => x > 0 && `${x} ${x === 1 ? one : many}`;
  return [
    ...of('reads').map((s) => s.text),
    count(of('file').length, 'file changed', 'files changed'),
    count(n(of('command')), 'command run', 'commands run'),
    count(n(of('tool')), 'other tool used', 'other tools used'),
    count(n(work.filter((s) => s.state === 'stopped')), 'step did not finish', 'steps did not finish'),
    count(work.filter((s) => s.state === 'waiting').length, 'step without a result yet', 'steps without a result yet'),
  ].filter(Boolean).join(', ');
}

// A path as the chat sees it: from its own folder on.
export const inFolder = (path: string, cwd: string | undefined): string => (cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);

export interface Did {
  files: { path: string; calls: ToolCall[] }[];
  commands: ToolCall[];
  tools: ToolCall[];
  reads: { text: string; times: number }[];
  open: ToolCall[]; // without a result, of a chat that asks
  never: ToolCall[]; // that did not begin: refused, by him or by a rule
  broke: ToolCall[]; // cut before a result came: nobody knows whether it began
}

// What the calls of one step come to: the files they changed, the commands, other tools, and what was only read.
export function didOf(calls: readonly ToolCall[], unsure = false): Did {
  const files = new Map<string, ToolCall[]>();
  const reads = new Map<string, number>();
  const did: Did = { files: [], commands: [], tools: [], reads: [], open: [], never: [], broke: [] };
  for (const t of calls) {
    const kind = callKind(t.name, t.input);
    if (unsure && t.status === 'running') {
      if (!['quiet', 'message', 'agent'].includes(kind)) did.open.push(t);
    } else if (['never', 'unsure'].includes(went(t)) && !['quiet', 'agent'].includes(kind)) did[went(t) === 'never' ? 'never' : 'broke'].push(t);
    else if (kind === 'file') {
      const path = editedFile(t.name, t.input, t.diffs);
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
export function lineOf(t: ToolCall): { text: string; more: number; whole: string } {
  const text = mainArg(t.name, t.input);
  const whole = Object.values(toolArgs(t.input)).find((v): v is string => typeof v === 'string' && v.trimStart().startsWith(text)) ?? text;
  return { text, whole, more: whole.split('\n').filter((l) => l.trim()).length - 1 };
}

// Why a call failed, in one line of what it printed.
export function whyFailed(t: ToolCall): string {
  if (t.asked === 'no' || /^\s*(?:The user (?:refused this|doesn't want)|permission check failed for [^]*: user denied permission\b)/.test(t.result ?? '')) return HIS_NO;
  if (notAnswered(t.result ?? '')) return SILENT;
  const line = failLine(t.result ?? '');
  if (line && went(t) === 'never') return line;
  return line ? `Failed: ${line}` : 'Failed';
}

/* ---------- the summary ---------- */

const CHECK: Record<CheckKind, string> = { test: 'tests', types: 'types', lint: 'lint', build: 'build' };
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const END = { passed: 'passed', failed: 'failed', running: '', unknown: 'ran, the result is not known', notAgain: 'failed, and no run by itself passed later' } as const;
const SHAPE: Record<keyof typeof END, Shape> = { passed: 'done', failed: 'crashed', running: 'working', unknown: 'paused', notAgain: 'paused' };

// The time, of another day with it.
export const when = clock;

export interface CheckRow {
  words: string; // "Types and tests passed", "src/a.test.ts passed", "Tests passed in web"
  is: Shape;
  text: string; // the command
  chatId: Id;
  by: Id | 'user';
  at: string;
  after?: string; // "3 files changed after it"
  covered?: string; // what passed later in its place
  test: boolean; // tests are in it
  unsettled?: true; // it failed, and nobody can say whether it still does
  name: string; // what it was run for, when that was not everything
  step: string;
}
type OneCheck = TrailSummary['checks'][number];

// What a check that did not run everything was run for: one file or folder by its name.
function picked({ kind, name }: OneCheck): string {
  const words = name.split(' ');
  if (kind !== 'test' || !words.every((w) => /[/.]/.test(w) && !w.startsWith('-'))) return `${upper(CHECK[kind])} (${name.length > 40 ? `${name.slice(0, 40)}…` : name})`;
  const first = words[0]!.length > 48 ? `…${words[0]!.slice(-47)}` : words[0]!;
  return words.length > 1 ? `${first} and ${words.length - 1} more` : first;
}
const inWhich = ({ folder }: OneCheck): string => (folder === undefined ? '' : folder === null ? ', its folder is not known' : ` in ${folder.startsWith('/') ? shortPath(folder) : folder}`);

function changesAfter({ after: { files, commands, more } }: OneCheck): string | undefined {
  const did = [files && `${count(files, 'file', 'files')} changed after it`, commands && `${count(commands, 'command', 'commands')} ran after it that may have changed files`].filter(Boolean).join(', and ');
  return did || (more ? 'What other chats did after it is not all read' : undefined);
}

// What one command checked in one folder is one row, in the order of the summary.
export function checkRows({ checks }: TrailSummary): CheckRow[] {
  const groups = new Map<string, OneCheck[]>();
  for (const [i, c] of checks.entries()) {
    const key = c.name ? String(i) : `${c.step} ${c.at} ${c.end} ${c.notAgain} ${c.failedBefore} ${c.folder}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()].map((g) => {
    const first = g[0]!;
    const { text, chatId, by, at, covered, step } = first;
    const end = first.notAgain ? 'notAgain' : first.end;
    const kinds = g.map((c) => CHECK[c.kind]);
    const what = first.name ? picked(first) : kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0]!;
    const after = changesAfter(first);
    return { words: end === 'running' ? `Now running: ${what}${inWhich(first)}` : `${first.name ? what : upper(what)} ${END[end]}${inWhich(first)}`, is: covered ? 'paused' : SHAPE[end], text, chatId, by, at, ...(covered ? { covered } : after ? { after } : {}), test: g.some((c) => c.kind === 'test'), ...(isUnsettled(first) ? { unsettled: true as const } : {}), name: first.name, step };
  });
}

export function decisionText(d: TrailSummary['decisions'][number]): string {
  if (d.answer) return `You said: ${d.answer}`;
  return { question: 'The app does not know your answer', allowed: 'You allowed it', refused: HIS_NO, unanswered: SILENT, unknown: 'The app does not know your answer', waiting: 'It waits for you' }[d.kind];
}

export const noTest = (s: TrailSummary): string => `No test run was seen${s.partial ? ', but not all of the work was read' : ''}`;

// The same in two to four lines. step: where a click on it leads; title: what the line has no room for.
export function sumLines(s: TrailSummary): { text: string; title?: string; is?: Shape; step?: string }[] {
  const [check] = checkRows({ ...s, checks: s.checks.filter((c) => c.kind === 'test') });
  const { files, added, removed } = s.changed;
  const own = s.files.find((f) => !f.away);
  const { open, maybe, settled } = s.counts;
  const of = (...kinds: TrailSummary['decisions'][number]['kind'][]) => s.decisions.filter((d) => kinds.includes(d.kind));
  const [answered, refused, waits] = [s.decisions.filter((d) => d.answer), of('refused'), of('waiting')];
  const said = [answered.length && `answered ${count(answered.length, 'question', 'questions')}`, refused.length && `refused ${count(refused.length, 'command', 'commands')}`].filter(Boolean).join(' and ');
  const decided = waits[0] ?? refused.at(-1) ?? answered.at(-1);
  const trouble = open ? count(open, 'problem is open', 'problems are open') : maybe ? `${count(maybe, 'problem', 'problems')} may still be open` : `${count(settled, 'problem', 'problems')}, settled`;
  return [
    check ? { text: [check.words, check.after].filter(Boolean).join(', '), title: check.text, is: check.is, step: check.step } : { text: noTest(s) },
    { text: files ? `${count(files, 'file', 'files')} changed, +${added} −${removed}` : 'No file was changed with an edit tool', ...(own ? { step: own.step } : {}) },
    ...(s.problems[0] ? [{ text: trouble, is: open ? ('crashed' as const) : maybe ? ('paused' as const) : ('done' as const), step: s.problems[0].step }] : []),
    ...(decided ? [{ text: waits.length ? 'It waits for your answer' : `You ${said}`, ...(waits.length ? { is: 'waiting' as const } : {}), step: decided.step }] : []),
    ...(s.partial ? [{ text: 'Not all of the work was read' }] : []),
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
