// What the summary of a chat that starts fresh (handover.ts) is made of: its records, what they say of its work, and what
// git says of its files. Facts only: what the records do not say stays unknown.

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { cutOf, type TurnCut } from '../shared/cuts.js';
import { describeTool, toolArgs } from '../shared/describe.js';
import type { Id, IsoTime, Message, TranscriptEvent, TranscriptItem } from '../shared/protocol.js';
import { callKind, isReading, type CallKind } from '../shared/trail.js';
import { hide, ownSecrets } from './hide.js';
import { lengthOf, unpacked } from './packed.js';
import type { Store } from './store.js';
import { git, hasRef, inProgress, real, remoteOf } from './worktrees.js';

/* ---------- the records ---------- */

export interface Orders {
  events: TranscriptEvent[]; // the lines that tell the chat something, oldest first
  sent?: Map<number, Pick<Message, 'kind' | 'status'>>; // the messages of other chats in it, by line: an answer gives no work, and an answered one is over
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
    const e = parse(r);
    chars += lengthOf(String(r.item), e.item);
    if (chars > CHARS && events.length) break;
    events.push(e);
  }
  const told = (order: string, limit: number) =>
    (db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND ${TOLD} ORDER BY seq ${order} LIMIT ?`).all(chatId, limit) as Row[]).map(parse);
  const newest = told('DESC', NEWEST).reverse();
  const first = newest.length < NEWEST ? [] : told('ASC', FIRST).filter((e) => e.seq < newest[0]!.seq);
  const begin = db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? ORDER BY seq LIMIT 3').all(chatId) as Row[];
  const cutOff = begin.map(parse).some(({ item }) => item.type === 'note' && LEFT_OUT.test(item.text));
  events.reverse();
  const sent = new Map([...first, ...newest].flatMap(({ seq, item }) => {
    const m = item.type === 'user_text' && item.messageId && item.from !== 'user' ? store.getMessage(item.messageId) : undefined;
    return m ? [[seq, { kind: m.kind, status: m.status }] as const] : [];
  }));
  return { events, partial: cutOff || (events[0]?.seq ?? 1) > 1, orders: { events: [...first, ...newest], sent, fromStart: !cutOff, gap: first.length > 0 } };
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
  committed: string[] | null; // the files in them; null: not known
  unpushed: number | null; // commits that the branch's remote one lacks, as last fetched; null: it follows none
  unfinished: string | null; // e.g. "merge"
}

const GIT_MS = 5_000; // a move does not wait longer for all of its answers
const COMMITS = 20;

// Reads only, and asks no remote. What git has not said in time stays unknown.
export async function readCode(folder: string, baseBranch: string, at: IsoTime, limitMs = GIT_MS): Promise<CodeFacts> {
  const facts: CodeFacts = { at, folder, problem: 'it took too long', branch: null, base: baseBranch, uncommitted: [], commits: null, moreCommits: false, committed: null, unpushed: null, unfinished: null };
  const late = new AbortController();
  await Promise.race([askGit(facts, baseBranch), delay(limitMs, undefined, { signal: late.signal }).catch(() => {})]);
  late.abort();
  return { ...facts };
}

async function askGit(facts: CodeFacts, baseBranch: string): Promise<void> {
  const { folder } = facts;
  const ask = (...args: string[]) => git(folder, args, { limitMs: GIT_MS });
  const status = await ask('status', '--porcelain', '--branch', '-z', '--untracked-files=normal');
  if (!status.ok) return void (facts.problem = status.err);
  const [head = '', ...tokens] = status.raw.split('\0').filter(Boolean);
  const on = /^## (?:No commits yet on )?(.+?)(?:\.\.\.(\S+)(?: \[(.*)\])?)?$/.exec(head);
  if (on && on[1] !== 'HEAD (no branch)') facts.branch = on[1]!;
  if (on?.[2] && !on[3]?.includes('gone')) facts.unpushed = Number(/ahead (\d+)/.exec(on[3] ?? '')?.[1] ?? 0);
  for (let i = 0; i < tokens.length; i++) {
    facts.uncommitted.push(tokens[i]!.slice(3));
    if (/[RC]/.test(tokens[i]!.slice(0, 2))) i++; // a rename or copy carries its old path next
  }
  facts.unfinished = inProgress(folder);
  delete facts.problem;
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
}

// Where a file that the chat changed stands now, and its name in the folder.
export function fileState(code: CodeFacts, file: string): { name: string; state: string } {
  const abs = path.isAbsolute(file) ? file : path.join(code.folder, file);
  const name = [code.folder, real(code.folder)].map((root) => path.relative(root, abs)).find((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  if (!name) return { name: file, state: 'outside this folder' };
  if (code.problem) return { name, state: '' };
  const open = code.uncommitted.some((u) => u === name || (u.endsWith('/') && name.startsWith(u)));
  const committed = !!code.committed?.includes(name);
  if (open) return { name, state: committed ? 'committed, and changed again since: not committed' : 'not committed' };
  if (committed) return { name, state: 'committed' };
  return { name, state: code.committed ? `git shows no change against ${code.base}` : 'nothing uncommitted in it; whether it is in a commit is not known' };
}

/* ---------- what the transcript says ---------- */

export interface CommandFact {
  seq: number;
  command: string; // as it is: clean() it to show it
  by: 'chat' | 'agent' | 'user';
  check: boolean; // it looks like a test, a build or another check
  end: string; // how it ended, as far as the app knows
  said(): string; // the end of what it printed, made when it is shown: most commands are not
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
  unknown: string[]; // begun, and nothing says whether it was done
  agents: string[]; // agents of it that did not finish
  said: string; // its last words
  dropped: { by: 'stopped' | 'interrupted'; order: string }[]; // orders after it that were ended before any work on them
}

// Keys and passwords do not go to another vendor. In words only what has the form or the name of one: hide() would also take
// "MAX_ITEMS=50" and "the key: free over 60 EUR" out of an order.
export const withoutKeys = (text: string): string =>
  text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[^]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[secret]')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [secret]')
    .replace(/\b(\w*(?:key|token|secret|password|passwd|credentials?)["']?=["']?)(?!\[)[^\s"'&,}]{4,}/gi, '$1[secret]')
    .replace(/\b(\w*(?:key|token|secret|password|passwd|credentials?)["']?:\s?["']?)(?!\[)(?=[^\s"'&,}]*\d)[^\s"'&,}]{6,}/gi, '$1[secret]')
    .replace(/(--?(?:password|token|secret|api-?key)[ =])(?!\[)\S+/gi, '$1[secret]')
    .replace(/\b(?:sk[-_]|pk_live_|rk_live_|whsec_|AIza|ya29\.|AKIA|ASIA|gh[a-z]_|github_pat_|glpat-|npm_|xox[a-z]-|eyJ)[\w.-]{8,}/g, '[secret]')
    .replace(/:\/\/[^\s/@]+@/g, '://[secret]@');
// In commands and what they print it is rather a word too much. Before anything is cut: half a key is not known as one.
export const clean = (text: string): string => hide(withoutKeys(text), (own ??= ownSecrets()));
let own: string[] | undefined;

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
// The end of a long output, from the start of a word: half a key would not be known as one.
const LONG = 30_000;
const endOf = (text: string): string => (text.length > LONG ? text.slice(-LONG).replace(/^\S*/, '') : text);
const lastLines = (text: string): string => flat(clean(endOf(text)).trimEnd().split('\n').filter((l) => l.trim()).slice(-3).join(' / '));

// Git's steps that others see or that must not be done twice, and git's own words that one was done.
const GIT_STEP = /\bgit\b[^|;&\n]*?\s(commit|merge|push|rebase|cherry-pick|revert|am)(?![-\w])|\bgh pr (create|merge)\b/g;
const PROOF: Record<string, RegExp> = {
  commit: /^\[[^\]\n]+ [0-9a-f]{7,}\].*$/m,
  push: /^\s*(?:[0-9a-f]{7,}\.\.[0-9a-f]{7,}\s.*->|\* \[new (?:branch|tag)\]|\+ [0-9a-f]{7,}\.{3}[0-9a-f]{7,}).*$|^Everything up-to-date$/m,
};
const NOT_DONE = /^.*(?:\[(?:remote )?rejected\]|\bCONFLICT\b|failed to push|hook declined|nothing to commit|nothing added to commit|no changes added).*$|^\s*(?:error|fatal|remote: error):.*$/im;

const nothing = () => '';
// What is known of a command's end: `ok` null when nothing says whether it did what it should.
function outcome(command: string, kind: CallKind, result: Call['result']): { ok: boolean | null; end: string; said(): string } {
  if (!result) return { ok: null, end: 'no end seen: not known', said: nothing };
  const said = () => lastLines(result.text);
  if (result.refused) return { ok: false, end: 'refused by the user, so it did not run', said: nothing };
  const git = kind === 'commit';
  const failed = git ? NOT_DONE.exec(result.text)?.[0] : undefined;
  if (!result.ok) return { ok: false, end: 'ended with an error', said: failed ? () => clean(flat(failed)) : said };
  if (BACKGROUND.test(result.text)) return { ok: null, end: 'left running in the background: its end is not known', said };
  if (failed) return { ok: false, end: 'it did not all go through', said: () => clean(flat(failed)) };
  if (!CHAIN.test(command)) return { ok: true, end: 'ended without an error', said: git ? () => clean(flat(result.text.trim().split('\n')[0]!)) : said };
  if (!git) return { ok: null, end: 'ended without an error, which for several commands in one speaks only for the last', said };
  const proofs = [...command.matchAll(GIT_STEP)].map((m) => PROOF[m[1] ?? '']?.exec(result.text)?.[0]);
  if (proofs.length && proofs.every(Boolean)) return { ok: true, end: 'went through, as git said', said: () => clean(flat(proofs.join(' / '))) };
  return { ok: null, end: 'not known whether it went through: several commands in one, and git did not say', said };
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
  const told = (t: TranscriptEvent[]) => t.filter(({ item }) => item.type === 'user_text' && item.text !== '' && !GOES_ON.test(item.text));
  if (end.type !== 'turn_end') {
    // Without ends, one begins where somebody wrote after its last words.
    const starts = turn.findLastIndex(({ item }, i) => item.type === 'user_text' && !item.within && turn.slice(0, i).findLast((e) => works(e) || e.item.type === 'tool_result')?.item.type === 'assistant_text');
    if (starts > 0) turn = turn.slice(starts);
  }
  // A turn that went on with a cut one is one with it.
  const goesOn = () => {
    const first = turn.find(({ item }) => item.type === 'user_text' && !item.within)?.item;
    return first?.type !== 'user_text' || GOES_ON.test(first.text);
  };
  for (let i = at - 1; i >= 0 && goesOn(); i--) turn = [...turns[i]!, ...turn];
  const mine = turn.flatMap(({ item }) => (item.type === 'tool_call' ? calls.get(item.callId) ?? [] : []));
  const own = mine.filter((c) => !c.by && callKind(c.name, c.input) !== 'quiet');
  const agents = new Map<string, { what: string; done: boolean }>();
  for (const { item } of turn) if (item.type === 'subagent') agents.set(item.callId, { what: flat(item.description) || agents.get(item.callId)?.what || 'without a name', done: item.status === 'done' });
  const step = (c: Call) => clean(flat(commandOf(c.input) ? `Running ${commandOf(c.input)}` : describeTool(c.name, c.input)));
  const ok = (c: Call) => (commandOf(c.input) ? outcome(commandOf(c.input), callKind(c.name, c.input), c.result).ok : c.result ? c.result.ok : null);
  const word = (c: Call) => (ok(c) === null ? 'not known whether it worked' : ok(c) ? 'done' : 'failed');
  const after = turns.slice(at + 1).flatMap((t) => {
    const cut = t.at(-1)!.item;
    const by = cut.type === 'turn_end' && (cut.cut === 'stopped' || cut.cut === 'interrupted') ? cut.cut : null;
    return by ? told(t).flatMap(({ item }) => (item.type === 'user_text' && item.text ? [{ by, order: item.text }] : [])) : [];
  });
  return {
    end: how,
    orders: told(turn),
    steps: own.filter((c) => c.result).slice(-SHOWN_STEPS).map((c) => `${step(c)}: ${word(c)}`),
    unknown: mine.filter((c) => { const kind = callKind(c.name, c.input); return ok(c) === null && (c.result ? kind === 'commit' : !isReading(kind) && !['agent', 'message', 'quiet'].includes(kind)); }).map(step),
    agents: [...agents.values()].filter((a) => !a.done).map((a) => a.what),
    said: withoutKeys(lastWords(turn)),
    dropped: after,
  };
}

// A line that this chat may not see any more, or that it gets again by itself. Its place stays: a turn began there.
export function hidden(e: TranscriptEvent): TranscriptEvent | null {
  if (e.item.type !== 'user_text') return null;
  return { ...e, item: { type: 'user_text', from: 'app', text: GOES_ON.test(e.item.text) ? '[From the app] Continue from where you left off.' : '' } };
}

// Does this line give the chat work? Answers to its asks, replies and news of the app come in the same way.
export const givesWork = ({ seq, item }: TranscriptEvent, sent?: Orders['sent']): boolean =>
  item.type === 'user_text' && item.text !== '' && (item.from === 'user' || (item.from !== 'app' && item.text.startsWith('[From chat ') && ['ask', 'tell', undefined].includes(sent?.get(seq)?.kind)));

export function workOf(events: TranscriptEvent[]): WorkFacts {
  const calls = new Map<string, Call>();
  const asked = new Map<string, string>();
  const wanted = new Map<string, { what: string; says: string }>();
  const files = new Map<string, number>();
  const commands: CommandFact[] = [];
  const shells = new Map<string, CommandFact>();
  const decisions: string[] = [];
  const refused = new Map<string, string>(); // what was refused, and the line that says so
  const refuse = (what: string, line: string) => {
    refused.set(what, line);
    decisions.push(line);
  };
  // The later word counts.
  const allow = (what: string | undefined, line: string) => {
    const before = what === undefined ? undefined : refused.get(what);
    if (before === undefined) return;
    refused.delete(what!);
    decisions.splice(decisions.lastIndexOf(before), 1);
    decisions.push(line);
  };
  const same = (name: string, input: unknown) => `${name} ${JSON.stringify(input)}`;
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
      if (item.refused && c) refuse(same(c.name, c.input), `The user refused: ${clean(describeTool(c.name, c.input))}`);
      else if (item.ok && c) allow(same(c.name, c.input), `Refused at first by the user, and it ran later: ${clean(describeTool(c.name, c.input))}`);
    } else if (item.type === 'question') asked.set(item.requestId, flat(item.questions.map((q) => q.question).filter(Boolean).join(' / ') || item.raw || ''));
    else if (item.type === 'question_answered') {
      const q = asked.get(item.requestId);
      asked.delete(item.requestId);
      decisions.push(`${q ? `Asked "${q}", the user answered` : 'The user answered a question'}: "${flat(item.text)}"`);
    } else if (item.type === 'permission_request') wanted.set(item.requestId, { what: same(item.tool, item.input), says: clean(describeTool(item.tool, item.input)) });
    else if (item.type === 'permission_closed' && item.allow !== undefined) {
      const w = wanted.get(item.requestId);
      if (item.allow) allow(w?.what, `The user refused this at first and allowed it later: ${w?.says}`);
      else refuse(w?.what ?? item.requestId, `The user did not allow: ${w?.says ?? 'a request that is not shown here'}`);
    }
    else if (item.type === 'shell') {
      const c: CommandFact = { seq, command: flat(item.command), by: 'user', check: CHECK.test(item.command), end: 'no end seen: not known', said: nothing, stale: false };
      shells.set(item.id, c);
      commands.push(c);
    } else if (item.type === 'shell_end') {
      const c = shells.get(item.id);
      if (c) Object.assign(c, { end: item.exitCode === null ? `did not end by itself${item.ended ? ` (${flat(item.ended)})` : ''}` : `ended with code ${item.exitCode}`, said: () => lastLines(item.text) });
    }
  }
  for (const c of calls.values()) {
    const kind = callKind(c.name, c.input);
    if (kind !== 'command' && kind !== 'commit') continue;
    const command = commandOf(c.input);
    const check = kind === 'command' && CHECK.test(command);
    const { end, said } = outcome(command, kind, c.result);
    commands.push({ seq: c.seq, command: flat(command), by: c.by ? 'agent' : 'chat', check, end, said, stale: false });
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
