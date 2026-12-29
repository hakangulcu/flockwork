// The summary of a trail: checks, changes, problems and decisions, counted from the stored lines while trail.ts walks through
// them, also where the tree has no room for their steps. One decides on a merge with it, so "passed" and "settled" are said
// only where that is certain. Everything else says what the app does not know.
import type { FileDiff, Id, IsoTime, TaskTime, TrailKind, TrailState, TrailStep, TrailSummary, TranscriptEvent } from './protocol.js';
import { HOOKED, endsOf, failLine, isScript, readCommand, toldOnly, wentOn, type End, type Reading, type Step } from './checks.js';
import { changedIn, isShell, ranIn } from './request.js';
import type { TrailSource } from './trail.js';

const LISTED = 200; // of one part; their number is always whole
const LOOKS = 20_000; // lines read only for what others did in the same folder, and for where a shell stood
const PAUSE = 200;
const SCRIPT = 'a script'; // any of them, in place of a runner

type Work<T> = Generator<undefined, T>;
type Check = TrailSummary['checks'][number];
type Later = { is: 'it' | 'all'; words: string }; // the same check passed later, or that of everything there, and by which command
type Problem = TrailSummary['problems'][number];

// Where a call of Claude itself stands in its chat, and its answer: not of an agent, nor of another CLI, which may do two at once.
export interface Line {
  seq: number;
  answer: number | null;
}
export interface Command {
  chatId: Id;
  by: Id | 'user';
  agent: string | null; // the step of the agent that ran it
  seq: number;
  at: IsoTime;
  text: string; // all of it
  said: string; // in one line
  cwd?: string; // its CLI says where
  end: { ms: number; ok: boolean; text: string; behind: boolean } | null;
  live: boolean;
  step: string;
  line?: Line;
  own?: boolean; // it only started a chat, whose own steps count, or only looked: a failure of it is no news
}
interface Ran extends Command {
  ms: number;
  reading: Reading;
  ends: End[];
  bad: boolean;
  from?: string | null; // the folder it began in; null: not known
}
interface Tried {
  key: string; // the same try
  like: string; // another try of the same thing
  other: string; // what is said of a failure that such a try came after
  ms: number;
  ok: boolean;
  kind: TrailKind;
  text: string;
  why: string;
  chatId: Id;
  step: string;
}

export const plainPath = (p: string): string => p.replace(/^\/private(?=\/)/, '').replace(/(?<=.)\/+$/, '');
// Of a very long one only the start is kept (engine/trail.ts, and sanitizeValue for a chat outside).
const isCut = (command: string): boolean => /…(?: \(\d+\))?$/.test(command);
export const linesOf = (diffs: readonly FileDiff[]): { added: number; removed: number } => {
  const lines = { added: 0, removed: 0 };
  for (const d of diffs) for (const h of d.hunks) for (const l of h.lines) l.startsWith('+') ? lines.added++ : l.startsWith('-') ? lines.removed++ : 0;
  return lines;
};

// A CLI can write times in whole seconds.
export const isDuring = (t: TaskTime, ms: number): boolean => ms >= Math.floor(Date.parse(t.from) / 1000) * 1000 && (!t.to || ms <= Date.parse(t.to));

function go(from: string | null, ...to: string[]): string | null {
  let at = from;
  for (const t of to) {
    if (!t.startsWith('/') && at === null) return null;
    const out: string[] = [];
    for (const x of (t.startsWith('/') ? t : `${at}/${t}`).split('/')) if (x === '..') out.pop();
      else if (x && x !== '.') out.push(x);
    at = plainPath(`/${out.join('/')}`);
  }
  return at;
}
// Is it in this folder, and not in another worktree that lies in it?
const within = (folder: string, path: string): boolean => path === folder || (path.startsWith(`${folder === '/' ? '' : folder}/`) && !path.slice(folder.length).includes('/worktrees/'));
const SHELL_AT = /(?:cwd was reset to|cwd remains) (\/[^\n;]*)/;

export class Facts {
  work: string[] = []; // where the code of this work is; empty: not known, and then nothing is left out
  partial = false; // something that belongs to it was not read
  times: ReadonlyMap<Id, readonly TaskTime[]> = new Map(); // of the chats of a task: when they were in it
  readonly homes = new Map<Id, string | null>(); // where a chat worked then, when that is not where it works now; null: not known
  private readonly ran: Ran[] = [];
  private readonly tries: Tried[] = [];
  private readonly edits: { path: string; ms: number; added: number; removed: number; step: string; chatId: Id; line?: Line }[] = [];
  private readonly decided: TrailSummary['decisions'] = [];
  private readonly gone = new Map<Id, number[]>(); // where a chat went to another worktree
  private readonly turns = new Map<Id, number[]>(); // where a turn begins: the shell may be a new one there
  private readonly starts = new Map<string, 'home' | 'away' | 'unknown'>(); // where each agent began
  private readonly worked = new Map<Id, number>(); // when a chat itself last did something
  private readonly cuts = new Set<string>(); // steps of chats whose last turn was cut
  private readonly alias = new Map<string, string>();
  private looks = LOOKS;

  constructor(private readonly src: TrailSource) {}

  /* ---------- what trail.ts tells it ---------- */

  command(c: Command): Ran {
    const reading = readCommand(c.text, isCut(c.text));
    const ends = c.end ? (c.end.behind ? reading.steps.map((): End => 'unknown') : endsOf(reading, c.end.ok, c.end.text)) : reading.steps.map((): End => 'unknown');
    const r: Ran = { ...c, ms: Date.parse(c.at), reading, ends, bad: !!c.end && (!c.end.ok || ends.includes('failed')) };
    if (this.counts(c.chatId, r.ms)) this.ran.push(r);
    return r;
  }
  turn(chatId: Id, seq: number): void {
    const list = this.turns.get(chatId);
    list ? list.push(seq) : this.turns.set(chatId, [seq]);
  }
  try(t: Tried): void {
    if (this.counts(t.chatId, t.ms)) this.tries.push(t);
  }
  edit(chatId: Id, path: string, ms: number, diffs: readonly FileDiff[], step: string, line?: Line): void {
    if (this.counts(chatId, ms)) this.edits.push({ path, ms, ...linesOf(diffs), step, chatId, ...(line ? { line } : {}) });
  }
  decide(d: TrailSummary['decisions'][number]): void {
    if (this.counts(d.chatId, Date.parse(d.at))) this.decided.push(d);
  }
  // A tool of its CLI took the chat, or this agent of it, to another worktree.
  moves(chatId: Id, agent: string | null, seq: number): void {
    if (agent) return void this.starts.set(agent, 'away');
    const list = this.gone.get(chatId);
    list ? list.push(seq) : this.gone.set(chatId, [seq]);
  }
  did(chatId: Id, ms: number): void {
    this.worked.set(chatId, Math.max(ms, this.worked.get(chatId) ?? 0));
  }
  wasCut(step: string): void {
    this.cuts.add(step);
  }
  agent(id: string, starts: 'home' | 'away' | 'unknown'): void {
    this.starts.set(id, starts);
  }
  shownAs(step: string, as: string): void {
    this.alias.set(step, as);
  }

  // Is what this chat did then work for the task that the trail is of?
  counts(chatId: Id, ms: number): boolean {
    return this.times.get(chatId)?.some((t) => isDuring(t, ms)) ?? true;
  }

  // Was it done before this command began, although its answer was written down after that? Claude writes down all calls of one
  // message, then does them one after the other. Its next message waits for all answers: so a call that had none yet when the
  // command was called stood before it in the same message.
  private doneBefore({ chatId, line }: { chatId: Id; line?: Line }, r: Ran): boolean {
    const test = r.line;
    if (!line?.answer || !test || chatId !== r.chatId || line.seq > test.seq || (test.answer !== null && line.answer > test.answer)) return false;
    return !this.turns.get(chatId)?.some((seq) => seq > line.seq && seq < test.seq);
  }

  /* ---------- where a command ran ---------- */

  private home(chatId: Id): string | null {
    const then = this.homes.get(chatId);
    if (then !== undefined) return then && plainPath(then);
    const now = this.src.chat(chatId)?.cwd ?? '';
    // In a task that it came into twice it can have worked in two folders.
    const all = new Set((this.times.get(chatId) ?? [{ cwd: now }]).map((t) => plainPath(t.cwd ?? now)));
    return (all.size === 1 && [...all][0]) || null;
  }

  // The shell of a chat goes on where the command before left it, as long as its turn lasts. An agent begins each time anew.
  private *places(seen: ReadonlyMap<Id, [number, number][]>): Work<void> {
    const byChat = groupBy(this.ran, (r) => r.chatId);
    // The CLI names the folder of an agent when it puts it back there.
    const put = new Map<string, string>();
    for (const r of this.ran) {
      const said = r.agent && r.end && /cwd was reset to (\/[^\n;]*)/.exec(r.end.text)?.[1];
      if (said) put.set(r.agent!, plainPath(said.trim()));
    }
    for (const [chatId, list] of byChat) {
      const home = this.home(chatId);
      list.sort((a, b) => a.seq - b.seq);
      const turns = (this.turns.get(chatId) ?? []).sort((a, b) => a - b);
      const ranges = seen.get(chatId) ?? [];
      let at: string | null = home;
      let next = 0;
      let before = 0; // the line of the last command
      let moved = false; // some command before went elsewhere
      let went = -1; // when the last command that moves the shell ended: one that began before that can stand in either folder
      for (const [n, r] of list.entries()) {
        if (n % PAUSE === 0) yield;
        if (r.by === 'user') {
          r.from = home;
          continue;
        }
        if (r.agent) {
          r.from = r.cwd ? go(home, r.cwd) : (put.get(r.agent) ?? (this.starts.get(r.agent) === 'home' ? home : null));
          continue;
        }
        let turned = false;
        while (next < turns.length && turns[next]! < r.seq) [next, turned] = [next + 1, true];
        // Lines between the two that this trail did not read can have moved it.
        const gap: boolean = !moved && !r.cwd && at === home && !covered(ranges, before + 1, r.seq - 1) && (yield* this.movedIn(chatId, before + 1, r.seq - 1, ranges));
        if (this.gone.get(chatId)?.some((x) => x > before && x < r.seq)) [at, moved] = [null, true];
        if (gap || (turned && (at !== home || moved))) at = at === home && !gap ? at : null;
        before = r.seq;
        if (!r.cwd && r.ms <= went) at = null;
        r.from = r.cwd ? go(home, r.cwd) : at;
        if (r.cwd) continue;
        const said = r.end && SHELL_AT.exec(r.end.text)?.[1];
        const { leaves } = r.reading;
        if (!said && r.end && !r.end.ok && !r.end.behind) continue; // the CLI keeps the folder only of a command that worked
        if (leaves === null || leaves.length) went = Math.max(went, r.end?.ms ?? Infinity);
        if (said) at = plainPath(said.trim());
        else if (leaves === null) at = null;
        else if (leaves.length) {
          const to: string | null = r.end?.ok && !r.end.behind ? go(at, ...leaves) : null;
          at = to !== null && home !== null && within(home, to) ? to : null;
        }
        moved = at !== home;
      }
    }
  }

  // Did a command of the chat itself leave the shell elsewhere, in the lines that this trail does not hold?
  private *movedIn(chatId: Id, from: number, to: number, ranges: readonly [number, number][]): Work<boolean> {
    let away = false;
    for (const [a, b] of gaps(ranges, from, to)) {
      for (let at = a; at <= b; ) {
        if (this.looks <= 0) return true;
        const page = this.src.rows(chatId, at, b, 100);
        yield;
        if (!page.length) break;
        this.looks -= page.length;
        at = page.at(-1)!.seq + 1;
        for (const { item } of page) {
          if (item.type === 'tool_call' && !item.subagentOf && item.name === 'Bash') {
            const command = ranIn(item.name, item.input);
            if (/\b(?:cd|pushd|popd)\b/.test(command) && readCommand(command, isCut(command)).leaves?.length !== 0) away = true;
          } else if (item.type === 'tool_result' && away) {
            const said = SHELL_AT.exec(item.text)?.[1];
            if (said && plainPath(said.trim()) === this.home(chatId)) away = false;
          }
        }
      }
    }
    return away;
  }

  private folderOf(r: Ran, s: Step): string | null {
    return s.cds === null ? null : go(r.from ?? null, ...s.cds);
  }
  // The same as a key. An agent begins each time anew, so where nobody knows that folder it is still one and the same for all it runs.
  private placeOf(r: Ran, s: Step): string {
    return this.folderOf(r, s) ?? (r.agent && s.cds ? `? ${r.agent} ${s.cds.join('/')}` : `? ${r.chatId} ${r.seq}`);
  }
  // Does it stand in the code of this work? Where the folder is not known, that of its chat says it.
  private here(r: Ran, folder: string | null): boolean {
    const known = folder ?? r.from ?? null;
    if (known === null && r.agent && this.starts.get(r.agent) === 'away') return false;
    const at = known ?? this.home(r.chatId);
    return !this.work.length || at === null || this.work.some((w) => within(w, at));
  }
  private named(folder: string | null): Pick<Check, 'folder'> {
    const [w] = this.work;
    if (folder === null || w === undefined || !within(w, folder)) return { folder };
    return w === folder ? {} : { folder: folder.slice(w.length + 1) };
  }

  /* ---------- the sum ---------- */

  *sum(steps: readonly TrailStep[], ranges: ReadonlyMap<Id, [number, number][]>, near: (folders: string[]) => Id[]): Work<TrailSummary> {
    const shown = this.finder(steps);
    yield* this.places(ranges);
    yield;

    // Files.
    const files = new Map<string, TrailSummary['files'][number] & { ms: number }>();
    for (const [n, e] of this.edits.sort((a, b) => a.ms - b.ms).entries()) {
      if (n % PAUSE === 0) yield;
      const path = plainPath(e.path);
      const has = files.get(path);
      const away = path.startsWith('/') && this.work.length > 0 && !this.work.some((w) => within(w, path));
      files.delete(path);
      files.set(path, { path: e.path, added: e.added + (has?.added ?? 0), removed: e.removed + (has?.removed ?? 0), step: e.step, ms: e.ms, ...(away ? { away } : {}) });
    }
    const changed = [...files.values()].reverse();
    const own = changed.filter((f) => !f.away);

    // The last run of each check in each folder, and when each command last passed in one.
    this.ran.sort((a, b) => a.ms - b.ms || a.seq - b.seq);
    const last = new Map<string, Check & { ms: number; run: Ran; nth: number; told: boolean }>();
    const passed = new Map<string, number>();
    const checked = new Map<string, { ms: number; words: string }>(); // the same of each runner or script there, and what it was run for
    const ended = new Map<string, number>(); // the same text, without an error, whatever that means
    const keyOf = (r: Ran, s: Step) => `${this.placeOf(r, s)}\n${s.words.join(' ')}`;
    const kindOf = (r: Ran, s: Step, name: string, tool = s.tool) => `${this.placeOf(r, s)}\n${s.kind} ${tool}\n${name}`;
    // Did this check pass later, or that of everything there? One file settles no failure of all, nor another config, runner or script one
    // of these: "npm run typecheck" may check more than "npx tsc". In a folder that is not known only the same command counts.
    const passedLater = (r: Ran, s: Step, ms: number, tool = s.tool): Later | null => {
      if (this.folderOf(r, s) === null) return null;
      const did = (name: string, is: 'it' | 'all') => {
        const run = checked.get(kindOf(r, s, name, tool));
        return run && run.ms > ms ? { is, words: run.words } : null;
      };
      return s.kind ? ((!s.name || s.whole ? did('', 'all') : null) ?? did(s.name, 'it')) : null;
    };
    // Did a script pass later that may well run what a runner failed at? That settles nothing, but nobody can say that it still fails.
    const scriptLater = (r: Ran, s: Step, ms: number) => (isScript(s) ? null : passedLater(r, s, ms, SCRIPT));
    for (const [n, r] of this.ran.entries()) {
      if (n % PAUSE === 0) yield;
      if (r.end?.ok && !r.end.behind && !wentOn(r.end.text)) ended.set(`${r.from}\n${r.text}`, r.ms);
      for (const [i, s] of r.reading.steps.entries()) {
        const key = keyOf(r, s);
        if (r.ends[i] === 'passed') {
          passed.set(key, r.ms);
          if (s.kind) checked.set(kindOf(r, s, s.name), { ms: r.ms, words: s.words.join(' ') });
          if (s.kind && isScript(s)) checked.set(kindOf(r, s, s.name, SCRIPT), { ms: r.ms, words: s.words.join(' ') });
        }
        const folder = this.folderOf(r, s);
        if (!s.kind || !this.here(r, folder)) continue;
        const now = !r.end && r.live ? 'running' : r.ends[i]!;
        const was = last.get(key);
        const told = r.end && !r.end.behind ? toldOnly(r.reading, i, r.ends[i]!, r.end.ok, r.end.text) : null;
        const open = was && (was.end === 'failed' || was.failedBefore) && !passedLater(was.run, was.run.reading.steps[was.nth]!, was.ms) ? was : null;
        // Only a pass settles a failure. But one that only the text told of is not known any more, once the same command shows none.
        if (now === 'unknown' && open?.end === 'failed' && !(open.told && told === 'none')) continue;
        last.set(key, { ...(open && now === 'unknown' ? { failedBefore: true as const } : {}), told: told === 'fails' && (open?.end !== 'failed' || open.told), kind: s.kind, name: s.name, ...this.named(folder), text: r.said, chatId: r.chatId, by: r.by, at: r.at, ms: r.ms, end: now, after: { files: 0, commands: 0 }, step: r.step, run: r, nth: i });
      }
    }
    yield;

    // What came after each of them.
    const checks = [...last.values()];
    const since = Math.min(...checks.map((c) => c.ms));
    const others = checks.length && this.work.length ? yield* this.others(near(this.work), since, ranges) : { edits: [], commands: [], all: true };
    const edits = groupBy([...this.edits.map((e) => ({ ...e, path: plainPath(e.path) })).filter((e) => !files.get(e.path)!.away), ...others.edits.map((e) => ({ ...e, chatId: '' }))], (e) => e.path);
    const may = [...this.ran.filter((r) => !r.own && this.here(r, null) && (r.reading.steps.some((s) => s.changes) || (r.end && HOOKED.test(r.end.text)))).map((r) => ({ ms: Math.max(r.ms, r.end?.ms ?? 0), run: r as Ran | null })), ...others.commands.map((ms) => ({ ms, run: null }))];
    for (const [n, c] of checks.entries()) {
      if (n % 20 === 0) yield;
      c.after.files = [...edits.values()].filter((of) => of.some((e) => e.ms > c.ms && !this.doneBefore(e, c.run))).length;
      c.after.commands = may.filter((m) => (m.run === c.run ? c.run.reading.steps.some((s, i) => i > c.nth && s.changes) : m.ms > c.ms && !(m.run && !goesOn(m.run) && this.doneBefore(m.run, c.run)))).length;
      if (!others.all) c.after.more = true;
    }
    for (const c of checks) {
      const step = c.run.reading.steps[c.nth]!;
      const again = c.end !== 'running' && passedLater(c.run, step, c.ms);
      const script = c.end === 'running' ? null : scriptLater(c.run, step, c.ms);
      if (again && (c.end !== 'passed' || !c.name)) c.covered = again.words; // one file that passed still did
      else if (script && c.end === 'failed') c.notAgain = true;
      else if (script && !c.failedBefore && (c.end === 'unknown' || !c.name)) c.covered = script.words; // the script, which may run more, speaks alone
    }
    const rank = (c: Check) => (c.covered ? 6 : c.notAgain ? 2 : { failed: 0, running: 1, unknown: c.name ? 4 : 2, passed: c.name ? 5 : 3 }[c.end]);
    checks.sort((a, b) => rank(a) - rank(b) || Number(b.kind === 'test') - Number(a.kind === 'test') || b.ms - a.ms);
    yield;

    const problems = yield* this.problems(steps, shown, { passed, passedLater, scriptLater, ended, keyOf });
    const count = (is: (p: Problem) => boolean) => problems.filter(is).length;
    return {
      checks: checks.slice(0, LISTED).map(({ ms: _, run: _r, nth: _n, told: _t, ...c }) => ({ ...c, step: shown(c.step) })),
      files: changed.slice(0, LISTED).map(({ ms: _, ...f }) => ({ ...f, step: shown(f.step) })),
      changed: { files: own.length, added: own.reduce((n, f) => n + f.added, 0), removed: own.reduce((n, f) => n + f.removed, 0) },
      problems: [...listed(problems, (p) => !p.settled && !p.maybe), ...listed(problems, (p) => !!p.maybe), ...listed(problems, (p) => !!p.settled)],
      counts: { open: count((p) => !p.settled && !p.maybe), maybe: count((p) => !!p.maybe), settled: count((p) => !!p.settled) },
      decisions: this.decided.sort((a, b) => a.at.localeCompare(b.at)).map((d) => ({ ...d, step: shown(d.step) })),
      ...(this.partial ? { partial: true as const } : {}),
    };
  }

  // What other chats did in these folders since then, in lines that this trail does not hold.
  private *others(ids: readonly Id[], since: number, ranges: ReadonlyMap<Id, [number, number][]>): Work<{ edits: { path: string; ms: number }[]; commands: number[]; all: boolean }> {
    const out = { edits: [] as { path: string; ms: number }[], commands: [] as number[], all: true };
    const from = new Date(since).toISOString();
    for (const id of ids) {
      const calls = new Map<string, { path: string; change: boolean; command: boolean }>();
      const home = this.home(id);
      const take = ({ at, item }: TranscriptEvent) => {
        const ms = Date.parse(at);
        if (item.type === 'tool_call') {
          const path = changedIn(item.name, item.input);
          const command = isShell(item.name) && ranIn(item.name, item.input);
          if (command) {
            const { steps } = readCommand(command, isCut(command));
            if (isCut(command) || steps.some((s) => s.changes)) calls.set(item.callId, { path: '', change: true, command: true });
          } else if (path && /edit|write|replace/i.test(item.name)) calls.set(item.callId, { path: go(home, path) ?? path, change: true, command: false });
          if (calls.get(item.callId)?.command && ms > since) out.commands.push(ms);
        } else if (item.type === 'tool_result' && item.ok && ms > since) {
          const c = calls.get(item.callId);
          if (c && !c.command && this.work.some((w) => within(w, c.path))) out.edits.push({ path: c.path, ms });
        } else if (item.type === 'shell' && ms > since && readCommand(item.command).steps.some((s) => s.changes)) out.commands.push(ms);
      };
      const start = this.src.seqAt(id, from);
      for (const [a, b] of gaps(ranges.get(id) ?? [], Math.max(1, start), Infinity)) {
        for (let at = a; at <= b; ) {
          if (this.looks <= 0) return { ...out, all: false };
          const page = this.src.rows(id, at, b, 100);
          yield;
          if (!page.length) break;
          this.looks -= page.length;
          at = page.at(-1)!.seq + 1;
          page.forEach(take);
        }
      }
    }
    return out;
  }

  private *problems(steps: readonly TrailStep[], shown: (step: string) => string, { passed, passedLater, scriptLater, ended, keyOf }: { passed: Map<string, number>; passedLater(r: Ran, s: Step, ms: number): Later | null; scriptLater(r: Ran, s: Step, ms: number): Later | null; ended: Map<string, number>; keyOf(r: Ran, s: Step): string }): Work<Problem[]> {
    const out: (Problem & { rank: number })[] = [];
    const add = (p: { kind: TrailKind; text: string; chatId: Id; step: string; why?: string; folder?: string | null }, ms: number, rank: number, state: { settled?: boolean; maybe?: string | false }) =>
      out.push({ kind: p.kind, text: p.text, ...(p.folder !== undefined ? { folder: p.folder } : {}), chatId: p.chatId, at: new Date(ms).toISOString(), ...(p.why ? { why: p.why } : {}), ...(state.settled ? { settled: true as const } : state.maybe ? { maybe: state.maybe } : {}), step: p.step, rank });

    // Commands: the last failure of each. It is settled when each part of it that had not passed did later, in the same folder.
    const failed = new Map<string, { r: Ran; keys: string[]; at: number }>();
    for (const r of this.ran) {
      if (!r.bad || r.own) continue;
      const keys = r.reading.loose ? [] : r.reading.steps.flatMap((s, i) => (s.cd || r.ends[i] === 'passed' || ['echo', 'set', 'export'].includes(s.words[0] ?? '') || s.part.before === '|' ? [] : [keyOf(r, s)]));
      const bad = r.ends.findIndex((e) => e === 'failed');
      failed.set(keys.length ? keys.join('\n') : `${r.from}\n${r.text}`, { r, keys, at: bad });
    }
    let n = 0;
    for (const { r, keys, at } of failed.values()) {
      if (n++ % PAUSE === 0) yield;
      const end = r.end!.ms;
      const later = (m: Map<string, number>, key: string) => (m.get(key) ?? 0) >= end;
      const s = r.reading.steps[at] ?? r.reading.steps.find((x) => x.kind) ?? r.reading.steps.find((x) => !x.cd);
      const again = s && passedLater(r, s, r.ms);
      const maybe = (again && (again.is === 'all' && s.kind === 'test' ? 'All tests passed later' : 'A later run of the same check passed')) || (s?.kind && scriptLater(r, s, r.ms) && 'A script of the same kind passed later') || (later(ended, `${r.from}\n${r.text}`) && 'It ended without an error later');
      const { folder } = this.named(s ? this.folderOf(r, s) : (r.from ?? null));
      if (!this.here(r, s ? this.folderOf(r, s) : null)) continue;
      add({ kind: 'command', text: r.said, chatId: r.chatId, step: shown(r.step), why: failLine(r.end!.text), ...(folder !== undefined ? { folder } : {}) }, end, r.reading.steps.some((x) => x.kind) ? 0 : 3, { settled: keys.length > 0 && keys.every((k) => later(passed, k)), maybe });
    }

    // Edits and other tools.
    const tries = new Map<string, { bad: Tried | null; ok: number }>();
    const like = new Map<string, number>();
    for (const [i, t] of this.tries.sort((a, b) => a.ms - b.ms).entries()) {
      if (i % PAUSE === 0) yield;
      const x = tries.get(t.key) ?? { bad: null, ok: -1 };
      tries.set(t.key, t.ok ? { ...x, ok: t.ms } : { ...x, bad: t });
      if (t.ok) like.set(t.like, t.ms);
    }
    for (const { bad, ok } of tries.values()) if (bad) add({ ...bad, step: shown(bad.step) }, bad.ms, 4, { settled: ok >= bad.ms, maybe: (like.get(bad.like) ?? 0) >= bad.ms && bad.other });
    yield;

    // Chats and agents.
    const parts = steps.filter(isPart);
    const same = groupBy(parts, (s) => [s.kind, s.by, s.chatId, s.name].join('\n'));
    const byId = new Map(steps.map((s) => [s.id, s]));
    const again = (s: TrailStep) => (same.get([s.kind, s.by, s.chatId, s.name].join('\n')) ?? []).filter((x) => x.at > s.at && x.state === 'done');
    const wentOnBy = (chatId: Id, at: number) => (this.worked.get(chatId) ?? 0) > at;
    // A chat that broke off, and what became of the order it was at.
    const became = (s: TrailStep | undefined, chatId: Id, at: number, ofOrder: TrailState | undefined) => ({
      settled: ofOrder === 'done' && wentOnBy(chatId, at),
      maybe: (wentOnBy(chatId, at) && 'The chat went on later') || (!!s && again(s).length > 0 && 'It was asked again later'),
    });
    const told = new Set(steps.filter((s) => (s.kind === 'error' || s.kind === 'note') && s.tags?.includes('problem')).map((s) => s.parentId));
    for (const [i, s] of steps.entries()) {
      if (i % PAUSE === 0) yield;
      const [at, why] = [Date.parse(s.at), s.kind === 'agent' ? undefined : s.notes?.at(-1)];
      const of = { kind: s.kind, text: s.name ?? s.text, chatId: s.chatId, step: s.id };
      const tagged = !!s.tags?.includes('problem');
      if (s.kind === 'error' || s.kind === 'note') {
        const up = byId.get(s.parentId ?? '');
        // A chat that moved to another account at a limit, and worked on there, lost nothing.
        if (tagged) add(of, at, 1, s.text.startsWith('Moved from') && wentOnBy(s.chatId, at) ? { settled: true } : became(up, s.chatId, at, up?.state));
      } else if (s.kind === 'said') {
        if (tagged) add({ ...of, why }, at, 2, {});
      } else if (isPart(s) && (tagged || s.state === 'failed')) {
        if (this.cuts.has(s.id)) {
          const end = at + (s.ms ?? 0);
          if (!told.has(s.id)) add({ ...of, why }, end, 1, became(s, s.chatId, end, undefined));
        } else if (s.state === 'failed' || s.state === 'stopped') {
          const next = again(s);
          add({ ...of, why }, at, 2, { settled: next.some((x) => x.text === s.text), maybe: next.length > 0 && (s.kind === 'agent' ? 'An agent with this name was done later' : 'It was asked again later') });
        } else if (s.notes?.some((x) => x.startsWith(CUT_BEFORE)) && !told.has(s.id)) add({ ...of, why }, at, 2, became(undefined, s.chatId, at, s.state));
      }
    }
    return out.sort((a, b) => a.rank - b.rank || b.at.localeCompare(a.at)).map(({ rank: _, ...p }) => p);
  }

  // The step that shows a line: the one that stands for it, or else the part that it belongs to.
  private finder(steps: readonly TrailStep[]): (step: string) => string {
    const ids = new Set(steps.map((s) => s.id));
    const parts = new Map<Id, { from: number; to: number; id: string }[]>();
    for (const s of steps) if (isPart(s) && s.kind !== 'agent') for (const [from, to] of s.rows?.ranges ?? []) parts.set(s.chatId, [...(parts.get(s.chatId) ?? []), { from, to, id: s.id }]);
    const found = new Map<string, string>();
    return (step) => {
      const as = this.alias.get(step) ?? step;
      if (ids.has(as)) return as;
      const has = found.get(as);
      if (has) return has;
      const [, chatId, seq] = /^s:(.*):(\d+)$/.exec(as) ?? [];
      const id = parts.get(chatId ?? '')?.find((p) => Number(seq) >= p.from && Number(seq) <= p.to)?.id ?? steps[0]?.id ?? '';
      found.set(as, id);
      return id;
    };
  }
}

export const CUT_BEFORE = 'An earlier turn of it was cut.';
// Somebody at work: a chat that got an order, was asked, told or run, or an agent.
export const isOrder = (s: TrailStep): boolean => ['order', 'ask', 'tell', 'started'].includes(s.kind);
export const isPart = (s: TrailStep): boolean => isOrder(s) || s.kind === 'agent';

function groupBy<T, K>(list: readonly T[], key: (x: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const x of list) {
    const has = out.get(key(x));
    has ? has.push(x) : out.set(key(x), [x]);
  }
  return out;
}
// Can something that it started still be at work after its answer?
const goesOn = (r: Ran): boolean => !r.end || r.end.behind || r.reading.loose || r.reading.steps.some((s) => s.part.after === '&');
const listed = <T>(list: readonly T[], is: (x: T) => boolean): T[] => list.filter(is).slice(0, LISTED);
const covered = (ranges: readonly [number, number][], from: number, to: number): boolean => to < from || ranges.some(([a, b]) => a <= from && b >= to);
// The stretches of from..to that no range holds.
function gaps(ranges: readonly [number, number][], from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (b < at) continue;
    if (a > to) break;
    if (a > at) out.push([at, a - 1]);
    at = Math.max(at, b + 1);
  }
  if (at <= to) out.push([at, to]);
  return out;
}
