// What goes wrong in a chat while it works, as far as its own events say it: no model, no git, no file is asked, and in doubt it says
// nothing. It takes each line of a transcript as it comes and keeps a little for each chat, never the lines. Pure: watching.ts has the
// chats, the clock and the database. It hears of a chat's agents too, but not when a command ends that one of them left in the background.
import type { IsoTime, Id, FileDiff, TranscriptEvent, TranscriptItem, Watched } from '../shared/protocol.js';
import { bare, endsOf, neverBegan, readCommand, wentOn, type Step } from '../shared/checks.js';
import { cutOf } from '../shared/cuts.js';
import { changedIn, folderIn, goesOn, isShell, ranIn, readRequest, startsAnew, toolArgs } from '../shared/request.js';
import { cutTo } from '../shared/text.js';
import { callKind } from '../shared/trail.js';
import { hide, ownSecrets } from './hide.js';
import { mayAnswer } from './last-command.js';

export const LIMITS = {
  again: 3, // the same command failed so often in a row
  longMs: 60 * 60_000, // a command runs for so long
  reportMs: 10 * 60_000, // an agent ended without a report, and its starter did nothing about it for so long
  keepMs: 24 * 60 * 60_000, // what failed longer ago says nothing about now
};
const MANY = 200; // of anything that is kept for one chat
const FEW = 30; // checks that were taken away
const COMMAND = 4_000; // characters of a command that are kept
const TEXT = 100;

/* ---------- what a command or an edit is ---------- */

// Made to stay, or to wait for something that the chat named.
const NAMED = '(?:serve|server|start|dev|preview|watch|runserver|storybook|port-forward|nodemon|uvicorn|gunicorn|hypercorn|caffeinate|ngrok|jupyter|ollama|tailwindcss|emulator)';
const STAYS = [
  new RegExp(`(?:^|[\\s/:;&|("'._-])${NAMED}(?=$|[\\s:;&|)"'.-])`),
  /--watch|--follow|\btail\s(?:[^\n;|&]*\s)?-[a-zA-Z0-9]*[fF]|\blogs?\s(?:[^\n;|&]*\s)?-f\b/,
  /\b(?:while|until|for)\b[^]*\bsleep\b|^\s*sleep\s/,
  /\bhttp\.server\b|\bflask run\b|\brails s\b|\bdocker(?:-| )compose up\b|\bdocker run\b|\bssh\s+(?:\S+\s+)*-[a-zA-Z]*[NLRD]|\bwait\b|(?:^|[\s/;&|])vite(?:\s*$|\s+(?!build))/,
];
const staysOn = (command: string): boolean => STAYS.some((re) => re.test(command));

// The same words, whatever only changes from one run to the next: a time, a temporary path, how much of the output shows.
const CHANGES: [RegExp, string][] = [
  [/^(?:cd\s+(?:"[^"]*"|\S+)\s*(?:;|&&|\n)\s*)+/, ''],
  [/(?:\s*2>&1)?\s*\|\s*(?:tail|head)\b[^|;&\n]*$/, ''],
  [/\/(?:private\/)?(?:tmp|var\/folders)\/[^\s"';|&)]*/g, '<temporary>'],
  [/\b\d{4}-\d\d-\d\d(?:[T _]\d\d[:.-]?\d\d(?:[:.-]?\d\d)?(?:\.\d+)?Z?)?\b|\b\d\d:\d\d(?::\d\d)?\b|\b\d{9,}\b/g, '<time>'],
  [/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '<id>'],
  [/\s+/g, ' '],
];
const same = (command: string): string => CHANGES.reduce((text, [re, by]) => text.replace(re, by), command.trim()).trim();

const TEST_FILE = /(?:^|\/)(?:[^/]*[._-](?:test|spec)\.[cm]?[jt]sx?|test_[^/]*\.py|[^/]*_test\.(?:py|go|rb|exs|dart)|[^/]*_spec\.rb|[^/]*Tests?\.(?:java|kt|swift|cs|php))$/;
const HOLDS_TESTS = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/|\.rs$/;
const NOT_OURS = /^\/(?:private\/)?(?:tmp|var\/folders)\/|(?:^|\/)node_modules\//;
const SKIP = [
  /^(?:it|test|describe|context|suite|bench)(?:\.\w+)*\.(?:skip|only|fixme)\b(?!If)/,
  /^(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
  /^@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip|Disabled|Ignore)\b/,
  /^(?:pytest\.skip|self\.skipTest|t\.Skip(?:Now|f)?)\s*\(/,
  /^#\[ignore\b/,
];
const isSkip = (line: string): boolean => SKIP.some((re) => re.test(line.trim()));

interface Skips {
  file: string;
  added: string[];
  removed: string[];
}
function skipsOf(diffs: readonly FileDiff[]): Skips[] {
  return diffs
    .filter((d) => !d.created && (TEST_FILE.test(d.path) || HOLDS_TESTS.test(d.path)))
    .map((d) => {
      const lines = d.hunks.flatMap((h) => h.lines).filter((l) => isSkip(l.slice(1)));
      const of = (sign: string) => lines.filter((l) => l.startsWith(sign)).map((l) => l.slice(1).trim());
      return { file: d.path, added: of('+'), removed: of('-') };
    });
}
// The same of an edit whose result shows no lines, as that of an agent.
function skipsIn(name: string, input: unknown): Skips[] {
  const { file, changes } = readRequest(name, input);
  if (!file || !changes || !(TEST_FILE.test(file) || HOLDS_TESTS.test(file))) return [];
  const of = (key: 'was' | 'now') => changes.flatMap((c) => c[key].split('\n')).filter(isSkip).map((l) => l.trim());
  return [{ file, added: of('now'), removed: of('was') }];
}
const without = (list: readonly string[], those: readonly string[]): string[] => {
  const left = [...those];
  return list.filter((x) => {
    const at = left.indexOf(x);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
};
const baseOf = (file: string): string => file.split('/').at(-1)!;

// What a step takes away of what guards the code.
function takes(s: Step): { how: 'deleted' | 'unchecked' | 'forced'; files?: string[] } | null {
  const w = bare(s.words);
  let i = 1;
  if (w[0] === 'git') while (w[i]?.startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
  const verb = w[0] === 'git' ? w[i] : null;
  const rest = w.slice(verb ? i + 1 : 1);
  if (w[0] === 'rm' || verb === 'rm') {
    const files = rest.filter((x) => !x.startsWith('-') && TEST_FILE.test(x) && !NOT_OURS.test(x));
    return files.length && !rest.includes('--cached') && !s.cds?.some((d) => NOT_OURS.test(`${d}/`)) ? { how: 'deleted', files } : null;
  }
  if (!verb) return null;
  if (rest.includes('--no-verify') || (verb === 'commit' && rest.some((x) => /^-[aqsv]*n[aqsvm]*$/.test(x)))) return { how: 'unchecked' };
  if (verb !== 'push' || rest.some((x) => x === '--dry-run' || x === '-n')) return null;
  return rest.some((x) => /^--force(?:$|-with-lease)|^-[a-z]*f[a-z]*$|^\+\S/.test(x)) ? { how: 'forced' } : null;
}

/* ---------- where a command ran ---------- */

function go(from: string | null, ...to: string[]): string | null {
  let at = from;
  for (const t of to) {
    if (!t.startsWith('/') && at === null) return null;
    const out: string[] = [];
    for (const x of (t.startsWith('/') ? t : `${at}/${t}`).split('/')) x === '..' ? out.pop() : x && x !== '.' && out.push(x);
    at = `/${out.join('/')}`.replace(/^\/private(?=\/)/, '');
  }
  return at;
}
const SHELL_AT = /(?:cwd was reset to|cwd remains) (\/[^\n;]*)/;
const TASK = /(?:\bbackground[^\n]{0,80}?\bID: ?|\btask id: ?)([\w/-]+)/i; // of a command that goes on in the background, as the CLIs name it in its result

/* ---------- what is kept of a chat ---------- */

type Agent = { name: string; seq: number; by: string | null; state: 'works' | 'lost'; at: IsoTime; id?: string; run?: true };
interface Call {
  by: string | null; // the agent whose call it is
  name: string;
  at: IsoTime;
  seq: number;
  command: string; // '': none
  folder?: string; // that it names for it
  behind?: true;
  file?: string;
  skips?: Skips[];
  of?: string[]; // the tasks and agents that it ends, or asks about
}
interface Row {
  what: string;
  at: IsoTime;
  seq: number;
  by: string | null;
  callId: string;
  name?: string; // of the agent, which may have left the list
}
const EMPTY = () => ({
  seq: 0,
  home: '',
  dir: null as string | null, // where its shell stands; null: not known
  stands: 'works' as Stands,
  asks: false,
  cut: false,
  calls: new Map<string, Call>(),
  fails: new Map<string, Row & { times: number; last: IsoTime }>(), // by who ran it, and the command
  reds: new Map<string, Row & { kind: string; ended?: true }>(), // by folder and kind: the last run of a check failed
  behind: new Map<string, Row>(), // the chat's own commands in the background, by the id of the CLI
  over: [] as string[], // those that ended, also before their result said that they run
  agents: new Map<string, Agent>(), // by the call that started them, until they hand over a report
  killed: [] as string[], // agents that the chat ended itself
  taken: [] as Watched[],
  made: [] as string[], // names of test files that it wrote or moved itself
  known: [] as Id[],
});
type Kept = ReturnType<typeof EMPTY>;
// ended: its turn is over, and it was no end that somebody or something else made.
export type Stands = 'works' | 'ended' | 'cut';

function put<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MANY) map.delete(map.keys().next().value!);
}
const add = (list: string[], ...more: string[]): void => void (list.push(...more), list.splice(0, list.length - MANY));

export class Watch {
  private readonly chats = new Map<Id, Kept>();
  private readonly texts = new Map<string, string>();
  readonly changed = new Set<Id>(); // chats of which something may show now that did not, or the other way round

  constructor(private readonly limits = LIMITS) {}

  /* ---------- kept over a restart ---------- */

  kept(id: Id): string | null {
    const c = this.chats.get(id);
    return c ? JSON.stringify(c, (_, v: unknown) => (v instanceof Map ? { map: [...v] } : typeof v === 'string' && v.length > COMMAND ? `${v.slice(0, COMMAND)}…` : v)) : null;
  }
  // The line up to which it has read. 0: what was kept cannot be read.
  takeUp(id: Id, kept: string): number {
    try {
      const c = JSON.parse(kept, (_, v: { map?: [string, unknown][] } | null) => (v && Array.isArray(v.map) ? new Map(v.map) : v)) as Kept;
      this.chats.set(id, { ...EMPTY(), ...c });
      this.changed.add(id);
      return c.seq;
    } catch {
      return 0;
    }
  }
  forget(id: Id): void {
    this.chats.delete(id);
    this.changed.delete(id);
  }
  clear(): void {
    this.chats.clear();
    this.changed.clear();
  }
  // Those where something can become true by the time alone.
  *running(): Generator<Id> {
    for (const [id, c] of this.chats) if (c.behind.size || c.calls.size || c.agents.size || c.fails.size || c.reds.size) yield id;
  }

  private of(id: Id): Kept {
    let c = this.chats.get(id);
    if (!c) this.chats.set(id, (c = EMPTY()));
    return c;
  }

  /* ---------- what it hears ---------- */

  // How the chat stands now. asks: something of it waits for the user, so a call without a result may not run. gone: its CLI has ended,
  // and all that ran in it.
  stands(id: Id, stands: Stands, { asks = false, gone = false, at = '' }: { asks?: boolean; gone?: boolean; at?: IsoTime } = {}): void {
    const c = this.chats.get(id);
    if (!c) return;
    const rests = stands !== 'works' && c.stands === 'works';
    if (c.stands === stands && c.asks === asks && !(gone && (c.behind.size || c.agents.size || c.calls.size))) return;
    if (c.asks && !asks) for (const call of c.calls.values()) call.at = at > call.at ? at : call.at; // it runs since he answered, at the earliest
    [c.stands, c.asks] = [stands, asks];
    if (rests) {
      for (const [callId, call] of c.calls) if (!call.by) c.calls.delete(callId);
      this.leftAlone(c, null);
    }
    if (gone) {
      c.behind.clear();
      c.agents.clear();
      c.calls.clear();
    }
    this.changed.add(id);
  }

  // A command in the background has ended, by the id that its CLI gave it.
  over(id: Id, task: string): void {
    const c = this.of(id);
    add(c.over, task);
    if (c.behind.delete(task)) this.changed.add(id);
  }

  line({ chatId, seq, at, item }: TranscriptEvent, home = ''): void {
    if (item.type === 'assistant_text' || item.type === 'thinking') return;
    const c = this.of(chatId);
    if (seq <= c.seq) return;
    c.seq = seq;
    if (home && home !== c.home) [c.home, c.dir] = [home, go(null, home)];
    if (item.type === 'user_text') {
      c.cut = false;
      if (c.dir !== go(null, c.home)) c.dir = null; // a new turn can have a new shell
    } else if (item.type === 'turn_end') c.cut = !!item.cut;
    else if (item.type === 'note') c.cut ||= !!cutOf(item.text);
    else if (item.type === 'tool_call') this.called(c, seq, at, item);
    else if (item.type === 'tool_result') this.answered(c, chatId, seq, at, item);
    else if (item.type === 'subagent') this.agent(c, seq, at, item);
    else return;
    this.changed.add(chatId);
  }

  private called(c: Kept, seq: number, at: IsoTime, { callId, name, input, subagentOf: by }: Extract<TranscriptItem, { type: 'tool_call' }>): void {
    const call = { by, name, at, seq, command: '' };
    if (isShell(name)) {
      const folder = folderIn(name, input);
      return put(c.calls, callId, { ...call, command: ranIn(name, input), ...(folder ? { folder } : {}), ...(goesOn(name, input) ? { behind: true } : {}) });
    }
    const file = changedIn(name, input);
    if (file) return put(c.calls, callId, { ...call, file, skips: skipsIn(name, input) });
    const args = toolArgs(input);
    if (/^(?:TaskStop|KillShell|TaskOutput|BashOutput|manage_\w+|command_status)$/.test(name)) {
      const of = Object.values(args).filter((v): v is string => typeof v === 'string');
      if (/^(?:TaskStop|KillShell|manage_)/.test(name)) add(c.killed, ...of);
      return put(c.calls, callId, { ...call, of });
    }
    if (callKind(name, input) !== 'agent') return;
    const job = String(args.description ?? args.Role ?? args.name ?? '');
    for (const [id, a] of c.agents) if (a.state === 'lost' && a.by === by && alike(a.name, job)) c.agents.delete(id);
    put(c.agents, callId, { name: job, seq, by, state: 'works', at, ...(name === 'Workflow' ? { run: true } : {}) });
  }

  private agent(c: Kept, seq: number, at: IsoTime, item: Extract<TranscriptItem, { type: 'subagent' }>): void {
    if (item.status === 'progress') return;
    const a = c.agents.get(item.callId) ?? { name: item.description, seq, by: null, state: 'works', at };
    const id = item.agentId ?? a.id;
    if (item.status === 'started') return put(c.agents, item.callId, { ...a, name: a.name || item.description, state: 'works', at, ...(id ? { id } : {}), ...(item.kind === 'workflow' ? { run: true as const } : {}) });
    c.agents.delete(item.callId);
    this.leftAlone(c, item.callId);
    for (const [callId, call] of c.calls) if (call.by === item.callId) c.calls.delete(callId);
    for (const [key, f] of c.fails) if (f.by === item.callId) c.fails.delete(key);
    for (const [key, r] of c.reds)
      if (r.by === item.callId) {
        if (item.status === 'done') r.ended = true;
        else c.reds.delete(key);
      }
    // The agents of a workflow are its own matter, and what the chat ended itself needs no report.
    const wanted = (!!id && c.killed.includes(id)) || c.killed.includes(item.callId) || (item.stopped && c.cut);
    if (item.status === 'failed' && !a.run && !wanted && !(a.by && (c.agents.get(a.by)?.run ?? true))) put(c.agents, item.callId, { ...a, state: 'lost', at });
  }
  // Who started them has ended: nobody can say any more that it forgot them.
  private leftAlone(c: Kept, by: string | null): void {
    for (const [id, a] of c.agents) if (a.state === 'lost' && a.by === by) c.agents.delete(id);
  }

  private answered(c: Kept, chatId: Id, seq: number, at: IsoTime, item: Extract<TranscriptItem, { type: 'tool_result' }>): void {
    const call = c.calls.get(item.callId);
    c.calls.delete(item.callId);
    if (!call && !item.ok && !c.agents.get(item.callId)?.id) c.agents.delete(item.callId); // an agent that never began
    if (!call || item.refused || neverBegan(item.text)) return;
    if (call.command) return this.ran(c, chatId, seq, at, call, item);
    if (!item.ok) return;
    if (call.of) {
      if (/^(?:TaskStop|KillShell)$/.test(call.name) || /<status>(?:completed|failed|killed|stopped)<\/status>/.test(item.text)) for (const id of call.of) this.over(chatId, id);
      return;
    }
    for (const d of item.diffs ?? []) if (d.created) this.madeIt(c, d.path);
    for (const { file, added, removed } of item.diffs?.length ? skipsOf(item.diffs) : (call.skips ?? [])) {
      const more = without(added, removed).slice(0, Math.max(0, added.length - removed.length));
      for (const [i, line] of more.entries()) this.took(c, item.callId, i, call, { how: 'skip', what: `${line} in ${baseOf(file)}`, at, seq });
      const back = without(removed, added).map((line) => this.said(`${line} in ${baseOf(file)}`));
      if (back.length) c.taken = c.taken.filter((t) => t.how !== 'skip' || !back.includes(t.what));
    }
  }

  private ran(c: Kept, chatId: Id, seq: number, at: IsoTime, call: Call, item: Extract<TranscriptItem, { type: 'tool_result' }>): void {
    const { command, by } = call;
    const row = (what: string): Row => ({ what: what.slice(0, COMMAND), at, seq, by, callId: item.callId, ...(by ? { name: c.agents.get(by)?.name ?? '' } : {}) });
    const reading = readCommand(command, /…(?: \(\d+\))?$/.test(command));
    const runsOn = call.behind || wentOn(item.text) || (call.name === 'run_command' && /^[^]{0,400}\btask id: /.test(item.text));
    const task = item.ok && runsOn ? TASK.exec(item.text)?.[1] : null;
    if (task && !by && !c.over.includes(task)) put(c.behind, task, { ...row(command), at: call.at, seq: call.seq });
    const ends = runsOn ? reading.steps.map(() => 'unknown' as const) : endsOf(reading, item.ok, item.text);

    // The checks, in the folder where each ran.
    const from = startsAnew(call.name) ? go(go(null, c.home), ...(call.folder ? [call.folder] : [])) : by ? null : c.dir;
    for (const [i, s] of reading.steps.entries()) {
      if (!s.kind) continue;
      const folder = s.cds && go(from, ...s.cds);
      const key = `${folder ?? `? ${by ?? ''}`}\n${s.kind}`;
      if (ends[i] === 'failed') put(c.reds, key, { ...row(bare(s.words).join(' ')), kind: s.kind });
      else c.reds.delete(key);
      if (ends[i] === 'passed') this.passed(chatId, folder, s.kind);
    }
    if (!by && !startsAnew(call.name)) this.goes(c, reading.leaves, item, !!runsOn);
    if (runsOn) return;

    const key = `${by ?? ''} ${same(command).slice(0, COMMAND)}`;
    const bad = !item.ok || ends.includes('failed');
    const was = c.fails.get(key);
    if (!bad) c.fails.delete(key);
    else if (!(item.exitCode === 1 && mayAnswer(command))) put(c.fails, key, was ? { ...was, times: was.times + 1, last: at, seq } : { ...row(command), times: 1, last: at });

    for (const [i, s] of reading.loose ? [] : reading.steps.entries()) {
      if (['cp', 'mv'].includes(bare(s.words)[0]!) || (s.words[0] === 'git' && s.words.includes('mv'))) for (const w of s.words) if (TEST_FILE.test(w)) this.madeIt(c, w);
      const took = (item.ok && s.part.before !== '||') || ends[i] === 'passed' ? takes(s) : null;
      const files = took?.files?.filter((f) => !c.made.includes(baseOf(f)));
      if (took && files?.length !== 0) this.took(c, item.callId, i, call, { how: took.how, what: files ? files.join(' ') : bare(s.words).join(' '), at, seq });
    }
  }

  // Where the shell of the chat itself stands behind a command, as the CLI keeps it.
  private goes(c: Kept, leaves: string[] | null, item: { ok: boolean; text: string }, behind: boolean): void {
    const said = SHELL_AT.exec(item.text)?.[1];
    if (said) c.dir = go(null, said.trim());
    else if (!item.ok || behind) return;
    else if (leaves === null) c.dir = null;
    else if (leaves.length) {
      const [home, to] = [go(null, c.home), go(c.dir, ...leaves)];
      c.dir = to !== null && home !== null && (to === home || to.startsWith(`${home}/`)) ? to : null;
    }
  }

  // A check passed: what failed there before is settled, whoever ran it. Of a failure in a folder that nobody knows, any pass in its chat may be the one.
  private passed(chatId: Id, folder: string | null, kind: string): void {
    for (const [id, c] of this.chats)
      for (const [key, r] of c.reds)
        if (r.kind === kind && ((folder !== null && key === `${folder}\n${kind}`) || (id === chatId && (key.startsWith('? ') || folder === null)))) {
          c.reds.delete(key);
          this.changed.add(id);
        }
  }

  private madeIt(c: Kept, file: string): void {
    const name = baseOf(file);
    if (!TEST_FILE.test(name)) return;
    add(c.made, name);
    c.taken = c.taken.filter((t) => t.how !== 'deleted' || !t.what.split(' ').some((f) => baseOf(f) === name)); // it was moved
  }

  private took(c: Kept, callId: string, n: number, call: Call, { how, what, at, seq }: { how: Watched['how']; what: string; at: IsoTime; seq: number }): void {
    const agent = this.who(c, call.by);
    c.taken.push({ id: `taken ${callId} ${n}`, kind: 'taken', how, what: this.said(what), since: at, seq, ...(agent ? { agent } : {}) });
    c.taken.splice(0, c.taken.length - FEW);
  }

  /* ---------- what shows ---------- */

  private who(c: Kept, by: string | null, name = ''): Watched['agent'] {
    return by ? { callId: by, name: c.agents.get(by)?.name || name } : undefined;
  }
  // In one line, short, and without what is secret.
  private said(text: string): string {
    let known = this.texts.get(text);
    if (known === undefined) {
      const line = hide(text.replace(CHANGES[0]![0], ''), ownSecrets()).replace(/\s+/g, ' ').trim();
      known = line.length > TEXT ? `${cutTo(line, TEXT).trimEnd()}…` : line;
      put(this.texts, text, known);
    }
    return known;
  }

  // He knows it: it does not come again.
  knows(id: Id, finding: Id): void {
    const c = this.of(id);
    c.taken = c.taken.filter((t) => t.id !== finding);
    if (!finding.startsWith('taken ')) add(c.known, finding);
    this.changed.add(id);
  }

  list(id: Id, now: number): Watched[] {
    const c = this.chats.get(id);
    if (!c) return [];
    const since = (at: IsoTime) => now - Date.parse(at);
    const found: Watched[] = [...c.taken];
    const say = (kind: Watched['kind'], callId: string, what: string, row: { at: IsoTime; seq: number; by: string | null; name?: string }, more: Partial<Watched> = {}) => {
      const agent = this.who(c, row.by, row.name);
      const finding = `${kind} ${callId}`;
      if (!c.known.includes(finding)) found.push({ id: finding, kind, what, since: row.at, seq: row.seq, ...(agent ? { agent } : {}), ...more });
    };
    for (const f of c.fails.values()) if (f.times >= this.limits.again && since(f.last) < this.limits.keepMs) say('again', f.callId, this.said(f.what), f, { times: f.times });
    for (const b of c.behind.values()) if (since(b.at) >= this.limits.longMs && !staysOn(b.what)) say('long', b.callId, this.said(b.what), b);
    if (!c.asks) for (const [callId, x] of c.calls) if (x.command && since(x.at) >= this.limits.longMs && !staysOn(x.command)) say('long', callId, this.said(x.command), x);
    const working = [...c.agents.values()].some((a) => a.state === 'works');
    const over = c.stands === 'ended' && !c.cut && !working && !c.behind.size;
    for (const r of c.reds.values()) if ((r.by ? r.ended : over) && since(r.at) < this.limits.keepMs) say('red', r.callId, this.said(r.what), r);
    for (const [callId, a] of c.agents) {
      const starter = a.by ? c.agents.get(a.by)?.state === 'works' : c.stands === 'works';
      if (a.state === 'lost' && starter && since(a.at) >= this.limits.reportMs) say('lost', callId, this.said(a.name), { ...a, by: callId, name: a.name });
    }
    return found.sort((a, b) => a.since.localeCompare(b.since) || a.seq - b.seq);
  }
}

// Do two agents have the same job, as far as its few words say it? At least half of the shorter ones.
function alike(a: string, b: string): boolean {
  const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return true;
  return [...x].filter((w) => y.has(w)).length * 2 >= Math.min(x.size, y.size);
}
