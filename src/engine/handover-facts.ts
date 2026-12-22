// What the summary of a chat that starts fresh (handover.ts) is made of: its records, what they say of its work, and what
// git says of its files. Facts only: what the records do not say stays unknown.

import path from 'node:path';
import { cutOf, type TurnCut } from '../shared/cuts.js';
import { describeTool, toolArgs } from '../shared/describe.js';
import type { Id, IsoTime, Message, TranscriptEvent, TranscriptItem } from '../shared/protocol.js';
import { callKind, isReading } from '../shared/trail.js';
import { unpacked } from './packed.js';
import type { Store } from './store.js';
import { git, hasRef, inProgress, real, remoteOf } from './worktrees.js';

/* ---------- the records ---------- */

export interface Orders {
  events: TranscriptEvent[]; // what the chat was told, oldest first
  fromStart: boolean; // its first one is here
  gap: boolean; // some between the first ones and the newest are not here
}

export interface BriefRecords {
  events: TranscriptEvent[]; // the newest lines of the transcript, oldest first
  partial: boolean; // earlier ones are not here
  orders: Orders;
}

type Row = Record<string, unknown>;
const LINES = 1_500; // of the transcript that are looked at
const CHARS = 4_000_000; // the same, where they are long
const FIRST = 3; // orders from the beginning
const NEWEST = 100; // and from the end
// As the index transcript_turns in store.ts has it, or SQLite does not use it.
const TOLD = "json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.type') = 'user_text'";
const LEFT_OUT = /^Earlier messages from this outside chat were left out/;

export function briefRecords(store: Store, chatId: Id): BriefRecords {
  const { db } = store;
  const parse = (r: Row): TranscriptEvent => ({ chatId, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) });
  const events: TranscriptEvent[] = [];
  let chars = 0;
  for (const r of db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? ORDER BY seq DESC LIMIT ?').iterate(chatId, LINES) as Iterable<Row>) {
    chars += String(r.item).length;
    if (chars > CHARS && events.length) break;
    events.push(parse(r));
  }
  const told = (order: string, limit: number) =>
    (db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND ${TOLD} ORDER BY seq ${order} LIMIT ?`).all(chatId, limit) as Row[]).map(parse);
  const newest = told('DESC', NEWEST).reverse();
  const first = newest.length < NEWEST ? [] : told('ASC', FIRST).filter((e) => e.seq < newest[0]!.seq);
  const begin = db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? ORDER BY seq LIMIT 3').all(chatId) as Row[];
  const cutOff = begin.map(parse).some(({ item }) => item.type === 'note' && LEFT_OUT.test(item.text));
  events.reverse();
  return { events, partial: cutOff || (events[0]?.seq ?? 1) > 1, orders: { events: [...first, ...newest], fromStart: !cutOff, gap: first.length > 0 } };
}

// What the chat sent to others that they have not read yet, oldest first.
export function sentUnread(store: Store, chatId: Id): Message[] {
  const rows = store.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.from') = ? AND status = 'queued' ORDER BY seq").all(chatId) as Row[];
  return rows.map((r) => JSON.parse(String(r.data)) as Message);
}

export const hasReply = (store: Store, messageId: Id): boolean => !!store.db.prepare("SELECT 1 FROM messages WHERE json_extract(data, '$.replyTo') = ? LIMIT 1").get(messageId);

/* ---------- git ---------- */

export interface CodeFacts {
  at: IsoTime;
  folder: string;
  problem?: string; // git gave no answer: the rest is empty
  branch: string | null; // null: on no branch
  base: string; // "main", or "origin/main" as last fetched
  uncommitted: string[]; // a new folder ends in /
  commits: string[] | null; // not in the base, newest first ("abc1234 Fix the refresh"); null: not known
  moreCommits: boolean;
  committed: string[]; // the files in them
  unpushed: number | null; // commits that the branch's remote one lacks, as last fetched; null: it follows none
  unfinished: string | null; // e.g. "merge"
}

const GIT_MS = 5_000; // a move does not wait longer for one answer
const COMMITS = 20;

// Reads only, and asks no remote.
export async function readCode(folder: string, baseBranch: string, at: IsoTime): Promise<CodeFacts> {
  const facts: CodeFacts = { at, folder, branch: null, base: baseBranch, uncommitted: [], commits: null, moreCommits: false, committed: [], unpushed: null, unfinished: null };
  const ask = (...args: string[]) => git(folder, args, { limitMs: GIT_MS });
  const status = await ask('status', '--porcelain', '--branch', '-z', '--untracked-files=normal');
  if (!status.ok) return { ...facts, problem: status.err };
  const [head = '', ...tokens] = status.raw.split('\0').filter(Boolean);
  const on = /^## (?:No commits yet on )?(.+?)(?:\.\.\.(\S+)(?: \[(.*)\])?)?$/.exec(head);
  if (on && on[1] !== 'HEAD (no branch)') facts.branch = on[1]!;
  if (on?.[2] && !on[3]?.includes('gone')) facts.unpushed = Number(/ahead (\d+)/.exec(on[3] ?? '')?.[1] ?? 0);
  for (let i = 0; i < tokens.length; i++) {
    facts.uncommitted.push(tokens[i]!.slice(3));
    if (/[RC]/.test(tokens[i]!.slice(0, 2))) i++; // a rename or copy carries its old path next
  }
  facts.unfinished = inProgress(folder);
  const remote = await remoteOf(folder, baseBranch);
  const theirs = remote ? `refs/remotes/${remote}/${baseBranch}` : '';
  const ref = theirs && (await hasRef(folder, theirs)) ? theirs : `refs/heads/${baseBranch}`;
  if (ref === theirs) facts.base = `${remote}/${baseBranch}`;
  const [log, names] = await Promise.all([
    ask('log', '--no-show-signature', '--format=%h %s', '-n', String(COMMITS + 1), '--end-of-options', `${ref}..HEAD`),
    ask('diff', '--name-only', '--no-ext-diff', '-z', '--end-of-options', `${ref}...HEAD`),
  ]);
  if (log.ok) {
    const lines = log.out.split('\n').filter(Boolean);
    facts.commits = lines.slice(0, COMMITS);
    facts.moreCommits = lines.length > COMMITS;
  }
  if (names.ok) facts.committed = names.raw.split('\0').filter(Boolean);
  return facts;
}

// Where a file that the chat changed stands now, and its name in the folder.
export function fileState(code: CodeFacts, file: string): { name: string; state: string } {
  const abs = path.isAbsolute(file) ? file : path.join(code.folder, file);
  const name = [code.folder, real(code.folder)].map((root) => path.relative(root, abs)).find((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  if (!name) return { name: file, state: 'outside this folder' };
  if (code.problem) return { name, state: '' };
  const open = code.uncommitted.some((u) => u === name || (u.endsWith('/') && name.startsWith(u)));
  const committed = code.committed.includes(name);
  if (open) return { name, state: committed ? 'committed, and changed again since: not committed' : 'not committed' };
  if (committed) return { name, state: 'committed' };
  return { name, state: code.commits ? `git shows no change against ${code.base}` : 'not among the uncommitted files' };
}

/* ---------- what the transcript says ---------- */

export interface CommandFact {
  seq: number;
  command: string;
  by: 'chat' | 'agent' | 'user';
  check: boolean; // it looks like a test, a build or another check
  end: string; // how it ended, as far as the app knows
  said: string; // the end of what it printed
  stale: boolean; // files were changed after it
}

export interface WorkFacts {
  decisions: string[]; // oldest first
  reports: string[]; // the last words of turns that ended by themselves, oldest first
  files: string[]; // that its edit tools changed, the last changed one last
  commands: CommandFact[]; // oldest first
  todo: { text: string; state: 'done' | 'now' | 'open' }[]; // the list that the chat keeps for itself
  asked: string[]; // questions to the user without an answer
  last: LastTurn | null; // null: it did no work yet
  sinceFresh: boolean; // it did work after a move that gave it only a summary: its session file holds no more than that
}

export interface LastTurn {
  end: TurnCut | 'by itself' | null; // null: the app did not see its end
  orders: TranscriptEvent[]; // what it worked on
  steps: string[]; // the last ones, oldest first
  unknown: string[]; // begun, with no result seen
  agents: string[]; // agents of it that did not finish
  said: string; // its last words
}

const flat = (text: string): string => text.replace(/[\s\x85]+/g, ' ').trim();
const CHECK = /\b(?:tests?|vitest|jest|mocha|playwright|pytest|tox|tsc|typecheck|type-check|lint|eslint|biome|ruff|mypy|build|checks?|verify|cargo|vet|gradlew?|mvn|xcodebuild|make|rspec)\b/i;
const BACKGROUND = /^(?:Command|It|Process)\b[^\n]{0,120}\bbackground\b/i; // the CLIs' own words in place of a result
const CHAIN = /[|;\n]/; // its exit code can hide an error of an earlier part
const GOES_ON = /^\[From the app\] .*(?:Continue from where you left off|Please go on with your last message)/s;
const LAST_WORDS = 3; // reports
const SHOWN_STEPS = 6;

type Call = { seq: number; name: string; input: unknown; by: string | null; result?: Extract<TranscriptItem, { type: 'tool_result' }> };

const commandOf = (input: unknown): string => {
  const i = toolArgs(input);
  const c = i.command ?? i.CommandLine;
  return typeof c === 'string' ? c.trim() : '';
};
const fileOf = (input: unknown): string | null => {
  const i = toolArgs(input);
  const f = [i.file_path, i.notebook_path, i.filePath, i.path, i.Path, i.TargetFile, i.AbsolutePath].find((x) => typeof x === 'string' && x);
  return typeof f === 'string' ? f : null;
};
const lastLines = (text: string): string => flat(text.slice(-4_000).trimEnd().split('\n').filter((l) => l.trim()).slice(-3).join(' / '));

function howEnded(command: string, result: Call['result'], check: boolean): string {
  if (!result) return 'no end seen: not known';
  if (result.refused) return 'refused by the user, so it did not run';
  if (!result.ok) return 'ended with an error';
  if (BACKGROUND.test(result.text)) return 'left running in the background: its end is not known';
  return check && CHAIN.test(command) ? 'ended without an error, which for several commands in one speaks only for the last' : 'ended without an error';
}

// The list that Claude keeps with TodoWrite, or with TaskCreate and TaskUpdate.
function todoOf(calls: Call[]): WorkFacts['todo'] {
  let list = new Map<string, WorkFacts['todo'][number]>();
  const state = (s: unknown) => (s === 'completed' ? 'done' : s === 'in_progress' ? 'now' : 'open');
  for (const c of calls) {
    if (c.by || !c.result?.ok) continue;
    const i = toolArgs(c.input);
    if (c.name === 'TodoWrite' && Array.isArray(i.todos)) {
      list = new Map((i.todos as ({ content?: unknown; status?: unknown } | null)[]).flatMap((t, n) => (typeof t?.content === 'string' ? [[`w${n}`, { text: flat(t.content), state: state(t.status) }] as const] : [])));
    } else if (c.name === 'TaskCreate' && typeof i.subject === 'string') {
      const id = /#(\d+)/.exec(c.result.text)?.[1];
      if (id) list.set(id, { text: flat(i.subject), state: 'open' });
    } else if (c.name === 'TaskUpdate') {
      const t = list.get(String(i.taskId));
      if (!t) continue;
      if (i.status === 'deleted') list.delete(String(i.taskId));
      else if (i.status !== undefined) t.state = state(i.status);
    }
  }
  return [...list.values()];
}

// The turns, each up to its end. What ran outside the app has none, and is a part of the turn that comes after it.
function turnsOf(events: TranscriptEvent[]): TranscriptEvent[][] {
  const turns: TranscriptEvent[][] = [[]];
  for (const e of events) {
    turns.at(-1)!.push(e);
    if (e.item.type === 'turn_end') turns.push([]);
  }
  return turns.filter((t) => t.length);
}

const lastWords = (turn: TranscriptEvent[]): string => turn.flatMap(({ item }) => (item.type === 'assistant_text' ? [item.text] : [])).at(-1) ?? '';
const endedWell = (turn: TranscriptEvent[]): boolean => {
  const end = turn.at(-1)!.item;
  return end.type === 'turn_end' && !end.cut;
};
const isFresh = ({ item }: TranscriptEvent): boolean => item.type === 'note' && /^(?:Moved from .*)?started fresh with a summary\./is.test(item.text);
const works = ({ item }: TranscriptEvent): boolean => item.type === 'assistant_text' || item.type === 'tool_call';

function lastTurn(turns: TranscriptEvent[][], calls: Map<string, Call>): LastTurn | null {
  // One that did no work left nothing behind: what it was given comes to the chat again.
  const at = turns.findLastIndex((t) => t.some(works));
  if (at < 0) return null;
  let turn = turns[at]!;
  const end = turn.at(-1)!.item;
  const said = turn.findLast(({ item }) => item.type === 'note' && cutOf(item.text))?.item;
  const how = (end.type === 'turn_end' ? end.cut : null) ?? (said?.type === 'note' ? cutOf(said.text) : null) ?? (end.type === 'turn_end' ? 'by itself' : null);
  const told = (t: TranscriptEvent[]) => t.filter(({ item }) => item.type === 'user_text' && !GOES_ON.test(item.text));
  if (end.type !== 'turn_end') {
    // Without ends, one begins where somebody wrote after its last words.
    const starts = turn.findLastIndex(({ item }, i) => item.type === 'user_text' && turn.slice(0, i).findLast((e) => works(e) || e.item.type === 'tool_result')?.item.type === 'assistant_text');
    if (starts > 0) turn = turn.slice(starts);
  }
  // A turn that went on with a cut one is one with it.
  const goesOn = () => {
    const first = turn.find(({ item }) => item.type === 'user_text')?.item;
    return first?.type !== 'user_text' || GOES_ON.test(first.text);
  };
  for (let i = at - 1; i >= 0 && goesOn(); i--) turn = [...turns[i]!, ...turn];
  const mine = turn.flatMap(({ item }) => (item.type === 'tool_call' ? calls.get(item.callId) ?? [] : []));
  const own = mine.filter((c) => !c.by && callKind(c.name, c.input) !== 'quiet');
  const agents = new Map<string, { what: string; done: boolean }>();
  for (const { item } of turn) if (item.type === 'subagent') agents.set(item.callId, { what: flat(item.description) || agents.get(item.callId)?.what || 'without a name', done: item.status === 'done' });
  const step = (c: Call) => flat(commandOf(c.input) ? `Running ${commandOf(c.input)}` : describeTool(c.name, c.input));
  return {
    end: how,
    orders: told(turn),
    steps: own.filter((c) => c.result).slice(-SHOWN_STEPS).map((c) => `${step(c)}: ${c.result!.ok ? 'done' : 'failed'}`),
    unknown: mine.filter((c) => !c.result && !isReading(callKind(c.name, c.input)) && !['agent', 'message', 'quiet'].includes(callKind(c.name, c.input))).map(step),
    agents: [...agents.values()].filter((a) => !a.done).map((a) => a.what),
    said: lastWords(turn),
  };
}

export function workOf(events: TranscriptEvent[]): WorkFacts {
  const calls = new Map<string, Call>();
  const asked = new Map<string, string>();
  const wanted = new Map<string, string>();
  const files = new Map<string, number>();
  const commands: CommandFact[] = [];
  const shells = new Map<string, CommandFact>();
  const decisions: string[] = [];
  for (const { seq, item } of events) {
    if (item.type === 'user_text' && item.from === 'user') asked.clear(); // they went on without an answer
    if (item.type === 'tool_call') calls.set(item.callId, { seq, name: item.name, input: item.input, by: item.subagentOf });
    else if (item.type === 'tool_result') {
      const c = calls.get(item.callId);
      if (c) c.result = item;
      const edited = item.diffs?.map((d) => d.path) ?? (c && callKind(c.name, c.input) === 'file' ? [fileOf(c.input)] : []);
      for (const f of item.ok ? edited : []) {
        if (!f) continue;
        files.delete(f);
        files.set(f, seq);
      }
      if (item.refused && c) decisions.push(`The user refused: ${describeTool(c.name, c.input)}`);
    } else if (item.type === 'question') asked.set(item.requestId, flat(item.questions.map((q) => q.question).filter(Boolean).join(' / ') || item.raw || ''));
    else if (item.type === 'question_answered') {
      const q = asked.get(item.requestId);
      asked.delete(item.requestId);
      decisions.push(`${q ? `Asked "${q}", the user answered` : 'The user answered a question'}: "${flat(item.text)}"`);
    } else if (item.type === 'permission_request') wanted.set(item.requestId, describeTool(item.tool, item.input));
    else if (item.type === 'permission_closed' && item.allow === false) decisions.push(`The user did not allow: ${wanted.get(item.requestId) ?? 'a request'}`);
    else if (item.type === 'shell') {
      const c: CommandFact = { seq, command: flat(item.command), by: 'user', check: CHECK.test(item.command), end: 'no end seen: not known', said: '', stale: false };
      shells.set(item.id, c);
      commands.push(c);
    } else if (item.type === 'shell_end') {
      const c = shells.get(item.id);
      if (c) Object.assign(c, { end: item.exitCode === null ? `did not end by itself${item.ended ? ` (${flat(item.ended)})` : ''}` : `ended with code ${item.exitCode}`, said: lastLines(item.text) });
    }
  }
  for (const c of calls.values()) {
    const kind = callKind(c.name, c.input);
    if (kind !== 'command' && kind !== 'commit') continue;
    const command = commandOf(c.input);
    const check = kind === 'command' && CHECK.test(command);
    commands.push({ seq: c.seq, command: flat(command), by: c.by ? 'agent' : 'chat', check, end: howEnded(command, c.result, check), said: kind === 'commit' && c.result?.ok ? flat(c.result.text.trim().split('\n')[0]!) : lastLines(c.result?.text ?? ''), stale: false });
  }
  const changed = Math.max(0, ...files.values());
  for (const c of commands) c.stale = c.seq < changed;
  const turns = turnsOf(events);
  return {
    decisions,
    reports: turns.filter(endedWell).map(lastWords).filter(Boolean).slice(-LAST_WORDS),
    files: [...files.keys()],
    commands: commands.sort((a, b) => a.seq - b.seq),
    todo: todoOf([...calls.values()]),
    asked: [...asked.values()],
    last: lastTurn(turns, calls),
    sinceFresh: events.slice(0, events.findLastIndex(works) + 1).some(isFresh),
  };
}
