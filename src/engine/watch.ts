// What goes wrong in a chat while it works, as far as its own events say it: no model, no git, no file is asked, and in doubt it says
// nothing. It takes each line of a transcript as it comes and keeps a little for each chat, never the lines. Pure: watching.ts has the
// chats, the clock and the database. It hears of a chat's agents too, but not when a command ends that one of them left in the background.
import { createHash } from 'node:crypto';
import type { IsoTime, Id, FileDiff, TranscriptEvent, TranscriptItem, Watched } from '../shared/protocol.js';
import { bare, endsOf, neverBegan, readCommand, type Reading, type Step } from '../shared/checks.js';
import { cutOf } from '../shared/cuts.js';
import { changedIn, folderIn, goesOn, isShell, ranIn, readRequest, startsAnew, toolArgs } from '../shared/request.js';
import { cutTo } from '../shared/text.js';
import { callKind, readOf } from '../shared/trail.js';
import { hide, ownSecrets } from './hide.js';
import { mayAnswer } from './last-command.js';

export const LIMITS = {
  again: 3, // the same command failed so often in a row
  longMs: 60 * 60_000, // a command runs for so long
  togetherMs: 60_000, // agents that end so soon after each other are one line
  reportMs: 10 * 60_000, // an agent ended without a report, and its starter did nothing about it for so long
  keepMs: 24 * 60 * 60_000, // what failed longer ago says nothing about now
};
const MANY = 200; // of anything that is kept for one chat
const FEW = 30; // checks that were taken away
const COMMAND = 1_000; // characters of a command without a result that are kept over a restart
const ROW = 60_000; // characters that are kept of one chat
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

// The same words, whatever only changes from one run to the next: a temporary folder, a time or an id inside a name, how much of the
// output shows. What stands alone may be what the command is about.
const CHANGES: [RegExp, string][] = [
  [/(?:\s*2>&1)?\s*\|\s*(?:tail|head)\b[^|;&\n]*$/, ''],
  [/\/(?:private\/)?(?:tmp|var\/folders)\/(?:[^\s"';|&)/]*\/)*/g, '<temporary>/'],
  [/(?<=[\w.:@-])[-._:@](?:\d{4}-\d\d-\d\d(?:[T _]\d\d[:.-]?\d\d(?:[:.-]?\d\d)?(?:\.\d+)?Z?)?|\d\d:\d\d(?::\d\d)?|\d{9,}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?![\da-f])/gi, '<time>'],
  [/\s+/g, ' '],
];
const FOLDER = /^\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:;|&&|\n)\s*/;
// What makes it the same command: who ran it, in which folder, and its words.
function sameAs(by: string | null, from: string | null, command: string): string {
  const to: string[] = [];
  let rest = command;
  for (let m = FOLDER.exec(rest); m; m = FOLDER.exec(rest)) {
    to.push(m[1]!.replace(/^["']|["']$/g, ''));
    rest = rest.slice(m[0].length);
  }
  const folder = to.some((x) => /^[-~]|[$`*?]/.test(x)) ? null : go(from, ...to);
  const words = CHANGES.reduce((text, [re, x]) => text.replace(re, x), rest.trim()).trim();
  return createHash('sha1').update([by, folder ?? to.join('\n'), words].join('\n\n')).digest('base64url').slice(0, 16);
}

const TEST_FILE = /(?:^|\/)(?:[^/]*[._-](?:test|spec)\.[cm]?[jt]sx?|test_[^/]*\.py|[^/]*_test\.(?:py|go|rb|exs|dart)|[^/]*_spec\.rb|[^/]*Tests?\.(?:java|kt|swift|cs|php))$/;
const HOLDS_TESTS = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/|\.rs$/;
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
// The names of test files in a text, each as often as it stands there.
const testsIn = (text: string): string[] => text.split(/[^\w.@+-]+/).filter((x) => x.length < 200 && TEST_FILE.test(x));

const verbOf = (w: readonly string[]): { verb: string | null; rest: string[] } => {
  let i = 1;
  if (w[0] === 'git') while (w[i]?.startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
  return w[0] === 'git' ? { verb: w[i] ?? null, rest: w.slice(i + 1) } : { verb: null, rest: w.slice(1) };
};
// May it have changed files of the project? A build only writes what it makes.
const changesFiles = (s: Step): boolean => s.changes && s.kind !== 'build';
// What a step takes away of what guards the code.
function takes(s: Step): 'unchecked' | 'forced' | null {
  const { verb, rest } = verbOf(bare(s.words));
  if (!verb) return null;
  if (rest.includes('--no-verify') || (verb === 'commit' && rest.some((x) => /^-[aqsv]*n[aqsvm]*$/.test(x)))) return 'unchecked';
  if (verb !== 'push' || rest.some((x) => x === '--dry-run' || x === '-n')) return null;
  return rest.some((x) => /^--force(?:$|-with-lease)|^-[a-z]*f[a-z]*$|^\+\S/.test(x)) ? 'forced' : null;
}

// Did that step go well? The end of the whole line says it only when nothing behind the step can hide its own: else the output has to show it.
const WENT = { push: /^\s*[+*=-]?\s*(?:[0-9a-f]{7,40}\.{2,3}[0-9a-f]{7,40}|\[new (?:branch|tag|reference)\])\s+\S+\s+->\s/m, commit: /^\[[^\]\n]{1,200} [0-9a-f]{7,40}\] /m };
function wentWell({ steps }: Reading, i: number, end: string, text: string): boolean {
  if (end === 'passed') return true;
  const verbs = steps.map((x) => verbOf(bare(x.words)).verb);
  const verb = verbs[i];
  if ((verb !== 'push' && verb !== 'commit') || verbs.filter((v) => v === verb).length > 1) return false;
  return WENT[verb].test(text) && !(verb === 'push' && (verbs.some((v) => v === 'fetch' || v === 'pull') || /\[rejected\]|failed to push/.test(text)));
}

// Without what is secret, and that goes to the end of its quotes: "password=one two".
const REST = /(["'])((?:(?!\1)[^\\]|\\.)*?\[(?:secret|value)\])(?:(?!\1)[^\\]|\\.)*\1/gs;
const safeOf = (text: string): string => hide(text, ownSecrets()).replace(REST, '$1$2$1');

// What stands in front of the program: a folder, a variable, an option of the shell.
const FRONT = /^\s*(?:(?:cd\s+(?:"[^"]*"|[^\s;&|]+)|set\s+-\w+|(?:export\s+)?[A-Za-z_]\w*=(?:"(?:[^"\\]|\\.)*"|'[^']*'|\$\([^()]*\)|[^\s;&|"'$]|\$(?!\())*(?=[\s;&]))\s*(?:(?:;|&&)\s*)?)+/;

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
// The words of the CLI itself in the result of a command, and not what the command printed.
const CWD = '(?:Shell cwd was reset to|Session cwd remains)';
const SHELL_AT = new RegExp(`(?:^|\\n)${CWD} (/[^\\n;]*)[^\\n]*\\s*$`);
const MOVED = 'Command (?:was moved to the background|was manually backgrounded|did not complete within its \\S+ timeout and was moved to the background)';
// All of it says that the command goes on in the background, and under which id. agy shows behind it what the command printed so far.
const BEHIND = new RegExp(`^(?:Command running in (?:the )?background|${MOVED})\\b[^\\n]{0,40}?\\bID: ?([\\w-]+)[^\\n]*(?:\\n+${CWD}[^\\n]*)?\\s*$`);
const BEHIND_AGY = /^\s*(?:Created At: [^\n]*\n)?Tool is running as a background task with task id: ([\w/-]+)\s*(?:\nTask Description: |$)/;
const MOVED_LAST = new RegExp(`\\n${MOVED}\\b[^\\n]*(?:\\n+${CWD}[^\\n]*)?\\s*$`); // behind its output: enough to say that its end is not known
const behindOf = (call: Call, text: string): string | null => (call.name === 'run_command' ? BEHIND_AGY : BEHIND).exec(text)?.[1] ?? null;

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
  reads?: string; // a test file
  of?: string[]; // the tasks and agents that it ends, or asks about
}
interface Row {
  what: string; // as it shows
  at: IsoTime;
  seq: number;
  by: string | null;
  callId: string; // of a check: and which step of it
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
  fails: new Map<string, Row & { times: number; last: IsoTime }>(), // by sameAs
  reds: new Map<string, Row & { kind: string; ended?: true }>(), // by folder and kind: the last run of a check failed
  behind: new Map<string, Row & { stays?: true }>(), // the chat's own commands in the background, by the id of the CLI
  over: [] as string[], // those that ended, also before their result said that they run
  agents: new Map<string, Agent>(), // by the call that started them, until they hand over a report
  killed: [] as string[], // agents that the chat ended itself
  taken: [] as Watched[],
  there: [] as string[], // names of test files that it read or edited, and that nothing in it had made before
  made: [] as string[], // of those that it, or a command of it, may have made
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
// What was kept can be of another version, or damaged.
const NEEDS: Partial<Record<keyof Kept, string[]>> = { calls: ['name', 'command'], fails: ['what', 'last', 'callId'], reds: ['what', 'kind', 'callId'], behind: ['what', 'callId'], agents: ['name', 'state'] };
const strings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isTime = (v: unknown): boolean => typeof v === 'string' && !Number.isNaN(Date.parse(v));
type Any = Record<string, unknown>;
function isRow(v: unknown, needs: string[], at = 'at'): boolean {
  const x = v as Any | null;
  return !!x && typeof x === 'object' && isTime(x[at]) && Number.isFinite(x.seq) && needs.every((k) => typeof x[k] === 'string') && (x.of === undefined || strings(x.of))
    && (x.skips === undefined || (Array.isArray(x.skips) && x.skips.every((s: Any | null) => !!s && typeof s.file === 'string' && strings(s.added) && strings(s.removed))));
}
function isKept(v: unknown): v is Partial<Kept> & { seq: number } {
  if (!v || typeof v !== 'object' || !Number.isSafeInteger((v as Any).seq)) return false;
  return Object.entries(EMPTY()).every(([key, like]) => {
    const x = (v as Any)[key];
    if (x === undefined) return true;
    if (like instanceof Map) return x instanceof Map && [...x].every(([k, row]) => typeof k === 'string' && isRow(row, NEEDS[key as keyof Kept]!));
    if (key === 'taken') return Array.isArray(x) && x.every((t) => isRow(t, ['id', 'kind', 'what'], 'since'));
    if (Array.isArray(like)) return strings(x);
    return typeof x === typeof like || (key === 'dir' && typeof x === 'string');
  });
}

const add = (list: string[], ...more: string[]): void => void (list.push(...more), list.splice(0, list.length - MANY));

export class Watch {
  private readonly chats = new Map<Id, Kept>();
  private readonly texts = new Map<string, string>();
  readonly changed = new Set<Id>(); // chats of which something may show now that did not, or the other way round

  constructor(private readonly limits = LIMITS) {}

  /* ---------- kept over a restart ---------- */

  // Never more than ROW: of what is too much the newest stays.
  kept(id: Id): string | null {
    const c = this.chats.get(id);
    if (!c?.seq) return null;
    let row = '';
    for (const most of [MANY, 40, 10, 0]) {
      const last = (list: unknown[]) => list.slice(Math.max(0, list.length - most));
      const less = Object.entries(c).map(([key, v]) => [key, v instanceof Map ? { map: last([...v]) } : Array.isArray(v) && key !== 'taken' && key !== 'known' ? last(v) : v]);
      row = JSON.stringify(Object.fromEntries(less), (_, v: unknown) => (typeof v === 'string' && v.length > COMMAND ? `${v.slice(0, COMMAND)}…` : v));
      if (row.length <= ROW) break;
    }
    return row;
  }
  // The line up to which it has read. 0: what was kept cannot be read.
  takeUp(id: Id, kept: string): number {
    try {
      const c = JSON.parse(kept, (_, v: { map?: [string, unknown][] } | null) => (v && Array.isArray(v.map) ? new Map(v.map) : v)) as unknown;
      if (!isKept(c)) return 0;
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
  // Drops what is too old to say something, and names the chats where something can become true by the time alone.
  goesBy(now: number): Id[] {
    const old = (at: IsoTime) => now - Date.parse(at) >= this.limits.keepMs;
    for (const [id, c] of this.chats) {
      const had = c.fails.size + c.reds.size;
      for (const [key, f] of c.fails) if (old(f.last)) c.fails.delete(key);
      for (const [key, r] of c.reds) if (old(r.at)) c.reds.delete(key);
      if (c.fails.size + c.reds.size < had) this.changed.add(id);
    }
    return [...this.chats].filter(([, c]) => c.behind.size || c.calls.size || c.agents.size).map(([id]) => id);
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
      if (/^(?:TaskStop|KillShell|manage_)/.test(name)) {
        add(c.killed, ...of);
        for (const [id, a] of c.agents) if (a.state === 'lost' && a.id && of.includes(a.id)) c.agents.delete(id); // its end can be read before this
      }
      return put(c.calls, callId, { ...call, of });
    }
    const kind = callKind(name, input);
    if (kind === 'read' && TEST_FILE.test(readOf(name, input))) return put(c.calls, callId, { ...call, reads: readOf(name, input) });
    if (kind !== 'agent') return;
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
      if (/^(?:TaskStop|KillShell)$/.test(call.name) || /<status>(?:completed|failed|killed|stopped)<\/status>/.test(item.text.split('<output>')[0]!)) for (const id of call.of) this.over(chatId, id);
      return;
    }
    if (call.reads) return this.met(c, call.reads);
    this.unsure(c, call.by);
    if (item.diffs?.length) for (const d of item.diffs) d.created ? this.wrote(c, baseOf(d.path)) : this.met(c, d.path);
    else if (call.file) /write/i.test(call.name) ? this.wrote(c, baseOf(call.file)) : this.met(c, call.file);
    for (const { file, added, removed } of item.diffs?.length ? skipsOf(item.diffs) : (call.skips ?? [])) {
      const more = without(added, removed).slice(0, Math.max(0, added.length - removed.length));
      for (const [i, line] of more.entries()) this.took(c, item.callId, i, call, { how: 'skip', what: `${line} in ${baseOf(file)}`, at, seq });
      const back = without(removed, added).map((line) => this.said(`${line} in ${baseOf(file)}`));
      if (back.length) c.taken = c.taken.filter((t) => t.how !== 'skip' || !back.includes(t.what));
    }
  }

  private ran(c: Kept, chatId: Id, seq: number, at: IsoTime, call: Call, item: Extract<TranscriptItem, { type: 'tool_result' }>): void {
    const { command, by } = call;
    const row = (what: string): Row => ({ what: this.said(what), at, seq, by, callId: item.callId, ...(by ? { name: this.said(c.agents.get(by)?.name ?? '') } : {}) });
    const reading = readCommand(command, /…(?: \(\d+\))?$/.test(command));
    const task = item.ok ? behindOf(call, item.text) : null;
    const runsOn = call.behind || !!task || MOVED_LAST.test(item.text);
    if (task && !by && !c.over.includes(task)) put(c.behind, task, { ...row(command), at: call.at, seq: call.seq, ...(staysOn(command) ? { stays: true as const } : {}) });
    const ends = runsOn ? reading.steps.map(() => 'unknown' as const) : endsOf(reading, item.ok, item.text);

    // The checks, in the folder where each ran.
    const from = startsAnew(call.name) ? go(go(null, c.home), ...(call.folder ? [call.folder] : [])) : by ? null : c.dir;
    const changes = reading.loose || reading.steps.some(changesFiles);
    if (changes) for (const name of testsIn(command)) this.wrote(c, name);
    if (reading.loose) this.unsure(c, by);
    for (const [i, s] of reading.steps.entries()) {
      if (changesFiles(s)) this.unsure(c, by);
      if (!s.kind) continue;
      const folder = s.cds && go(from, ...s.cds);
      const key = `${folder ?? `? ${by ?? ''}`}\n${s.kind}`;
      if (ends[i] === 'failed' && !this.isTrial(c, s)) put(c.reds, key, { ...row(this.step(command, reading, i)), callId: `${item.callId} ${i}`, kind: s.kind });
      else c.reds.delete(key);
      if (ends[i] === 'passed') this.passed(chatId, folder, s.kind);
    }
    if (!by && !startsAnew(call.name)) this.goes(c, reading.leaves, item, !!runsOn);
    if (runsOn) return;

    const key = sameAs(by, from, command);
    const bad = !item.ok || ends.includes('failed');
    const was = c.fails.get(key);
    if (!bad) c.fails.delete(key);
    else if (!(item.exitCode === 1 && mayAnswer(command))) put(c.fails, key, was ? { ...was, times: was.times + 1, last: at, seq } : { ...row(command), times: 1, last: at });

    for (const [i, s] of reading.loose ? [] : reading.steps.entries()) {
      const took = takes(s);
      if (took && wentWell(reading, i, ends[i]!, item.text)) this.took(c, item.callId, i, call, { how: took, what: this.step(command, reading, i), at, seq });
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

  // Something that this agent, or the chat itself, did may have changed files: how a check that failed before would end now nobody knows.
  // What an agent did counts for the chat too.
  private unsure(c: Kept, by: string | null): void {
    for (const [key, r] of c.reds) if (r.by === by || !r.by) c.reds.delete(key);
  }
  // Does it run a file that was made here, as one to try something with?
  private isTrial(c: Kept, s: Step): boolean {
    return s.name.split(' ').some((w) => {
      const name = baseOf(w);
      return name.length > 2 && !w.startsWith('-') && c.made.some((n) => n.startsWith(name));
    });
  }

  // A test file that was there when it first came up, and one that was not, or may not have been.
  private met(c: Kept, file: string): void {
    const name = baseOf(file);
    if (TEST_FILE.test(name) && !c.made.includes(name) && !c.there.includes(name)) add(c.there, name);
  }
  private wrote(c: Kept, name: string): void {
    if (TEST_FILE.test(name) && !c.there.includes(name) && !c.made.includes(name)) add(c.made, name);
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
  // One step of a command. What is secret goes first: without the quotes nobody sees any more how far it reaches.
  private step(command: string, reading: Reading, i: number): string {
    const words = bare(reading.steps[i]!.words);
    const { steps } = readCommand(safeOf(command));
    const safe = steps.length === reading.steps.length ? bare(steps[i]!.words) : [];
    return (safe[0] === words[0] ? safe : words.slice(0, 2)).join(' ');
  }
  // In one line, short, and without what is secret.
  private said(text: string): string {
    let known = this.texts.get(text);
    if (known === undefined) {
      const safe = safeOf(text);
      const line = (safe.replace(FRONT, '') || safe).replace(/\s+/g, ' ').trim();
      known = line.length > TEXT ? `${cutTo(line, TEXT).trimEnd()}…` : line;
      put(this.texts, text, known);
    }
    return known;
  }

  // He knows it: it does not come again.
  knows(id: Id, finding: Id): void {
    const c = this.of(id);
    c.taken = c.taken.filter((t) => t.id !== finding);
    const together = this.lost(c).find((g) => g.some(([callId]) => finding === `lost ${callId}`));
    if (together) add(c.known, ...together.map(([callId]) => `lost ${callId}`));
    else if (!finding.startsWith('taken ')) add(c.known, finding);
    this.changed.add(id);
  }

  // The agents without a report, those together that one chat or agent started and that ended together.
  private lost(c: Kept): [string, Agent][][] {
    const groups: [string, Agent][][] = [];
    for (const x of [...c.agents].filter(([, a]) => a.state === 'lost').sort(([, a], [, b]) => a.at.localeCompare(b.at))) {
      const near = groups.find((g) => g[0]![1].by === x[1].by && Date.parse(x[1].at) - Date.parse(g.at(-1)![1].at) <= this.limits.togetherMs);
      near ? near.push(x) : groups.push([x]);
    }
    return groups;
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
    for (const f of c.fails.values()) if (f.times >= this.limits.again && since(f.last) < this.limits.keepMs) say('again', f.callId, f.what, f, { times: f.times });
    for (const b of c.behind.values()) if (since(b.at) >= this.limits.longMs && !b.stays) say('long', b.callId, b.what, b);
    if (!c.asks) for (const [callId, x] of c.calls) if (x.command && since(x.at) >= this.limits.longMs && !staysOn(x.command)) say('long', callId, this.said(x.command), x);
    const working = [...c.agents.values()].some((a) => a.state === 'works');
    const over = c.stands === 'ended' && !c.cut && !working && !c.behind.size;
    for (const r of c.reds.values()) if ((r.by ? r.ended : over) && since(r.at) < this.limits.keepMs) say('red', r.callId, r.what, r);
    for (const group of this.lost(c)) {
      const left = group.filter(([callId]) => !c.known.includes(`lost ${callId}`));
      const [callId, a] = left[0] ?? [];
      const starter = a?.by ? c.agents.get(a.by)?.state === 'works' : c.stands === 'works';
      if (!a || !callId || !starter || since(left.at(-1)![1].at) < this.limits.reportMs) continue;
      if (left.length === 1) say('lost', callId, this.said(a.name), { ...a, by: callId, name: a.name });
      else say('lost', callId, '', { ...a, by: null }, { times: left.length });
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
