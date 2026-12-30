// The trail of an order: one message of the user to a chat and all that came of it, as a tree. Built each time from what is
// stored already: the chats' transcripts, the messages between them and their agents. No model call and nothing kept.
// Pure: it reads through a TrailSource, of the store in the engine (engine/trail.ts) and of the sample events in the demo.
// Everything here is a generator that stops after each bit of work, so that the engine can do something else in between.
// - An order lasts until its turn ends, and goes on with the turns that its own asks, tells and agents wake later. What a
//   chat did for others in between is left out. A word of the app goes on with the turn before it.
// - A line names the message it brought. What sent a message is not kept: that call is found by its text, or, for a chat that
//   a command started, by the time; where more than one fits, the step says so.
// - The trail of a task is that of each order in it, one beside the other: the newest is read first, so that what does not
//   fit any more is the oldest. An order that came from outside the task begins where it came in.
// - The summary (trail-summary.ts) is counted from the lines themselves, also where the tree has no room for their steps.
// - A turn of the app has an end, which says how it ended. Only for what ran outside is that taken from its last line.
import type { Chat, FileDiff, Id, IsoTime, Message, TaskTime, Trail, TrailDetail, TrailKind, TrailOf, TrailRows, TrailState, TrailStep, TrailTag, TranscriptEvent, TranscriptItem } from './protocol.js';
import { exitCode, failLine, neverBegan, notAnswered, onlyRuns, wentOn } from './checks.js';
import { canceledCall, cutByHim, cutOf, type TurnCut } from './cuts.js';
import { bareCommand, describeTool, outsideSaid, toolArgs, WAITS_FOR_USER } from './describe.js';
import { heldBack } from './held.js';
import { changedIn, changesFile, folderIn, goesOn, howItRuns, isShell, ranIn } from './request.js';
import { isAnswer } from './result.js';
import { chatSays } from './says.js';
import { CUT_BEFORE, Facts, isDuring, isOrder, linesOf, plainPath } from './trail-summary.js';

export interface TrailSource {
  chat(id: Id): Chat | undefined; // also one that is not in the app any more
  // All chats that it has or had, and where its code is or was. times: when each was in it; missing: always. unsure: some may be missing.
  // asked: what others were asked about its work, also by a chat outside the task.
  task(id: Id): { chats: Id[]; folders: string[]; times?: ReadonlyMap<Id, readonly TaskTime[]>; asked?: Message[]; unsure?: true } | undefined;
  near(folders: readonly string[]): Id[]; // the chats that work in one of these folders
  message(id: Id): Message | undefined;
  answerTo(id: Id): Message | undefined;
  // What a chat sent between two times, oldest first; of too many the newest, with `newest`.
  sentBy(chatId: Id, from: IsoTime | null, to: IsoTime | null, limit: number, newest?: boolean): Message[];
  // Lines of its transcript, in order. They may be fewer than asked for: the next ones begin behind the last. They are
  // shared: never change one.
  rows(chatId: Id, from: number, to: number, limit: number): TranscriptEvent[]; // long texts cut short
  full(chatId: Id, from: number, to: number, limit: number): TranscriptEvent[]; // as they are
  // Where turns begin and end: the lines of type user_text and turn_end.
  marks(chatId: Id, from: number, limit: number): TranscriptEvent[];
  markBefore(chatId: Id, seq: number): TranscriptEvent | undefined; // the last one up to this line
  // The last of them at this time, as a line's number; the first line when there is none; 0: the chat had no line yet. The
  // times of other lines go back where the app took up a chat outside: what its agents did before comes behind the rest.
  seqAt(chatId: Id, at: IsoTime): number;
  lastAt(chatId: Id, at: IsoTime, from: number, to: number): number; // the last line of these up to this time; 0: none
  startOf(chatId: Id, callId: string, before: number): number; // the last line up to `before` that says that this agent began; 0: none
}

const PAGE = 100; // lines between two pauses
const MAX_ROWS = 20_000; // lines of one trail
const TASK_ROWS = 60_000; // and of a task's
const MAX_LOOKS = 40_000; // lines read only to find something in them
const MAX_PARTS = 500; // chats' turns and agents
const MAX_LEAVES = 400; // steps of one chat or agent
const MAX_STEPS = 2_500;
const MAX_DEPTH = 60;
const MAX_SENT = 500; // messages of one chat for one order
const LATER_ROWS = 3_000; // of others behind the next order, while agents of this one still work
const LATER_MARKS = 300; // and the turns that answers to it woke
const FAR_MARKS = 3_000; // the same, while an answer is known that no turn has read yet
const SAME_CHAT = 1_000; // turns of one chat, each woken by an answer, on the way up
const READ_WITHIN = 100; // turns behind a message in which a chat reads it
const CALL_ROWS = 400; // lines in front of a message that can hold the call that sent it
const NEAR_MS = 2_000;
const BACK = 100; // lines that tell whether a turn was over
const DETAIL_ROWS = 4_000;
const DETAIL_TEXT = 4_000; // of one text, unless the step is asked for whole
const DETAIL_BYTES = 700_000;
const TEXT_BYTES = 100_000; // of an order or an answer
const WHOLE_BYTES = 4_000_000; // of a step that is asked for whole
const MANY_CALLS = 100; // of one step that are kept by name

const STARTS = new Set(['Agent', 'Task', 'invoke_subagent', 'Workflow']); // a workflow stands above the agents that it starts
const READS = /^Read$|^(?:view|read)_(?!url)/;
const SEARCHES = /^(?:Grep|Glob|LS)$|^(?:grep|find|list|search|glob|codebase)_(?!web)/;
const PAGES = /^Web(?:Fetch|Search)$|^(?:read_url|search_web)/;
const ONLY_LOOKS = /^(?:get|list|read|search|find|query|fetch|describe)(?:_|$)/i; // tools of other servers
const ONE_BY_ONE = new Set(['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']); // of Claude: what changes something it does one at a time
const QUIET = /^(?:ToolSearch|Todo\w*|Task[A-Z]\w*|AskUserQuestion|ask_question|SubagentHandback|SendMessage|send_message|E(?:nter|xit)PlanMode|Skill|BashOutput|KillShell|command_status|task_boundary|notify_user|\w*__update_plan)$/;
// Agents of these kinds begin where their chat works. Of the user's own kinds the app cannot see it: they can have a worktree.
const OWN_KINDS = new Set(['general-purpose', 'claude', 'Explore', 'Plan', 'claude-code-guide', 'statusline-setup']);
const APP_TOOL = /__(ask|ask_many|tell|open_chat|new_task|interrupt|need_user|list_chats)$/;
const LOOK_COMMANDS = new Set(['cat', 'cd', 'cut', 'date', 'diff', 'du', 'echo', 'file', 'find', 'grep', 'head', 'jq', 'less', 'ls', 'nl', 'pwd', 'rg', 'sed', 'sort', 'stat', 'tail', 'test', 'tr', 'tree', 'true', 'uniq', 'wc', 'which']);
const LOOK_GIT = /^git(?: -C \S+)? (?:status|log|diff|show|blame|grep|ls-files|rev-parse|branch(?: -[avr]+| --\S+)*$|remote -v|fetch)/;
const GOES_THERE = /^(?:cd\s+(?:"[^"]*"|\S+?)\s*(?:;|&&|\n)\s*)+/; // where a command runs. The summary says the rest as it was given: a merge is decided on it
// These write all the same, with such a flag.
const WRITES: Partial<Record<string, RegExp>> = { sed: /\s-(?:[a-z]*i|-in-place)/i, sort: /\s-(?:[a-z]*o|-output)/i, tree: /\s-o/, find: /\s-(?:delete|exec|ok|fprint|fls)/, git: /\s--output[=\s]/ };
const COMMITS = /\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|-\S+))*\s+(?:commit|merge|push|rebase|cherry-pick|revert|am)(?![-\w])|\bgh pr (?:create|merge)\b/;
const COMMITS_FIRST = new RegExp(`(?:${COMMITS.source})[^;\\n]*?(?:&&|[;\\n])\\s*\\S`); // and does more behind it
// What the CLIs write into the result of a command that goes on by itself.
const GOES_ON = /\bCommand (?:was moved to the background|(?:is )?running in (?:the )?background|was manually backgrounded)|\bBackground command ID\b/i;
const RUNS_CLI = /(?:^|[\s/;&|("'])(?:claude|agy)(?:\s|$)/;
const REFUSED = /^(?:Refused|Not sent)\b/; // the app's own words in the reply of its own tools
const NO_START = /^Could not start: /;
const DIED = /^The process ended with code /;
export const NOT_ANSWERED = 'Not answered.';
const DECIDED = /^(?:Moved from|Started (?:a )?fresh|You )/;
const TROUBLE = /interrupted|could not|limit|\bcut\b|quit|crash|refused|stopped|no sign|ended before/i;
const TICKET = /\[Answer to your ask, ticket ([\w-]+)\]/;
const FAILED = /^\[Your ask, ticket ([\w-]+), failed\]/;
const OF_TICKETS = /\bTicket ([\w-]+(?:, [\w-]+)*): its answer/; // the app says that a chat gives no sign
const REPLY = /^\[(?:No r|R)eply (?:yet )?to your message/;
const APP_WORDS = /^\[(?:From|Note from) the app\]|^Your ask to "/;
const LEFT_OUT = /^Earlier messages from this outside chat were left out/;
const BUSY: Partial<Record<Chat['state'], TrailState>> = { starting: 'working', working: 'working', needs_permission: 'waiting', asked_you: 'waiting', waiting_for_chat: 'waiting', account_limit: 'waiting' };

const rests = (c: Chat): boolean => c.state === 'idle' || c.state === 'finished_unread';
// Does it wait for the user now? What it said it needs counts once it rests; since: only what it said from then on.
export const asksUser = (c: Chat, since: IsoTime = ''): boolean =>
  c.state === 'needs_permission' || c.state === 'asked_you' || !!c.screenWaits || !!c.openRequests?.length || ((!!c.found || c.openElsewhere) && c.step?.text === WAITS_FOR_USER) || (rests(c) && !!c.needs?.some((n) => n.at >= since));

export type CallKind = 'file' | 'command' | 'commit' | 'read' | 'search' | 'page' | 'look' | 'agent' | 'message' | 'quiet' | 'tool';

function onlyLooks(command: string): boolean {
  if (/>(?!\s*(?:&\d|\/dev\/null))|\$\(|`/.test(command)) return false;
  const parts = command.split(/&&|\|\||[;|\n]|(?<!>)&(?!>)/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => {
    const name = p.split(/\s/)[0]!;
    return (LOOK_COMMANDS.has(name) || LOOK_GIT.test(p)) && !WRITES[name]?.test(p);
  });
}

// Of a command that failed: did it have more to do behind a commit, merge or push? What stands in quotes does not count.
const mayHaveCommitted = (command: string): boolean => COMMITS_FIRST.test(command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""'));

// What a call wants, in one line: a command as it is.
const wants = (name: string, input: unknown): string => ranIn(name, input) || describeTool(name, input);
// The same of a request, or of a call that was refused: before the command, so that a cut end cannot hide it.
const asksFor = (name: string, input: unknown): string => [howItRuns(name, input), wants(name, input)].filter(Boolean).join(': ');

// What a tool call is for a trail: a change, a command, or one of the many that only read and are counted.
export function callKind(name: string, input: unknown): CallKind {
  if (STARTS.has(name)) return 'agent';
  if (changesFile(name)) return 'file';
  if (isShell(name)) {
    const command = ranIn(name, input);
    return onlyLooks(command) ? 'look' : COMMITS.test(command) ? 'commit' : 'command';
  }
  if (APP_TOOL.test(name)) return 'message';
  if (QUIET.test(name)) return 'quiet';
  if (PAGES.test(name)) return 'page';
  if (READS.test(name)) return 'read';
  if (SEARCHES.test(name)) return 'search';
  return name.includes('__') && ONLY_LOOKS.test(name.split('__').at(-1)!) ? 'look' : 'tool';
}

const inBackground = (c: Call): boolean => ['command', 'commit'].includes(c.kind) && !!c.end?.ok && (goesOn(c.name, c.input) || GOES_ON.test(c.end.text));

export const isReading = (kind: CallKind): boolean => ['read', 'search', 'page', 'look'].includes(kind);

// The file, page or pattern that a reading call names.
export function readOf(name: string, input: unknown): string {
  const i = toolArgs(input);
  for (const k of ['file_path', 'AbsolutePath', 'url', 'Url', 'command', 'CommandLine', 'pattern', 'query', 'Query', 'Pattern', 'path', 'DirectoryPath']) if (typeof i[k] === 'string' && i[k]) return i[k];
  return name;
}

export const editedFile = (name: string, input: unknown, diffs: readonly FileDiff[] = []): string => changedIn(name, input) ?? (diffs[0]?.path || 'a file');

const ms = (at: IsoTime): number => Date.parse(at);
const line = (text: string, max = 300): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};
// A command in one line: of a script its first one, and how many follow.
const script = (text: string): string => {
  const [first = '', ...more] = text.split('\n').filter((l) => l.trim());
  return more.length ? `${line(first, 160)} … ${more.length} more ${more.length === 1 ? 'line' : 'lines'}` : first;
};
// May this call have sent that message?
const near = (c: { ms: number; end: { ms: number } | null }, m: Message): boolean => c.ms <= ms(m.at) + NEAR_MS && (!c.end || c.end.ms >= ms(m.at) - NEAR_MS);
const gist = (m: Message): string => line(m.summary || m.text);
const isRun = (m: Message): boolean => m.id.startsWith('run-');
// The agent of the chat that ran the command, where the app knows it (engine/started.ts). What a chat gives as its own reason is no such word.
export const agentThatRan = (m: Message): string | undefined => (isRun(m) ? /^(?:.* )?Its agent "(.*)" ran the command\.$/.exec(m.reason ?? '')?.[1] : undefined);
// Does this line hold the words of that message? The app quotes some of a letter's lines, so only its start counts.
const holds = (text: string, message: string): boolean => {
  const flat = (t: string) => t.replace(/[\s>]+/g, '');
  return flat(text).includes(flat(message).slice(0, 400));
};
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// Is this a line of the chat's own turn? Not what its agents do, which can go on behind it, and not the user's own commands.
function ownLine({ item }: TranscriptEvent, inner: Set<string>): boolean {
  if (item.type === 'tool_call' && item.subagentOf) inner.add(item.callId);
  if (item.type === 'tool_call') return !item.subagentOf;
  if (item.type === 'tool_result') return !inner.has(item.callId);
  return item.type === 'note' ? !!cutOf(item.text) : !['shell', 'shell_end', 'permission_about', 'permission_closed', 'subagent'].includes(item.type);
}

// Behind the end of a turn, a note or an error is no part of it: it tells of that end, or of the chat at rest.
const behindEnd = (last: TranscriptEvent | undefined, { item }: TranscriptEvent): boolean => last?.item.type === 'turn_end' && (item.type === 'note' || item.type === 'error');

// Did the user type it into a turn that ran outside the app? No turn begins with it, and none was over before it.
const isWithin = ({ item }: TranscriptEvent): boolean => item.type === 'user_text' && !!item.within;

// Does the chat itself work here? Its agents say nothing by themselves, and only their results do not say whose they are.
const works = ({ item }: TranscriptEvent): boolean => item.type === 'assistant_text' || item.type === 'thinking' || (item.type === 'tool_call' && !item.subagentOf);

// An order that starts a trail: the line it stands in, or, when the app has none, its message.
interface Root {
  chatId: Id;
  row: TranscriptEvent | null;
  message: Message | null; // the order came from a chat, and what that chat did it for is not known
  far?: boolean; // or is known, and not shown
}

// The lines of one chat for one order.
interface Walk {
  rows: TranscriptEvent[];
  ranges: [number, number][];
  times: [IsoTime, IsoTime][];
  tokens: { input: number; output: number } | null;
  open: boolean; // its last turn has no end
  reached: boolean; // nothing came behind it: the chat may be at it still
  notes: string[]; // what of it was not read
  agents: Set<string>; // the calls that started them
  begun: Set<number>; // the lines that say that one began
  sends: Sent[];
  woken: boolean; // its last turn came behind its end, and has no end itself
  tail?: Tail; // its last lines, when it is not read to its end
}

// The last lines of an order, up to line `to`. reached: nothing came behind them.
interface Tail {
  rows: TranscriptEvent[];
  reached: boolean;
  to: number;
}

// A call that can have sent something to a chat.
type Sent = { callId: string; ms: number; end: { ms: number } | null; name: string; words: string; by: string | null };

interface Call {
  seq: number;
  callId: string;
  at: IsoTime;
  ms: number;
  name: string;
  input: unknown;
  kind: CallKind;
  owner: string | null; // the step it belongs to; null: an agent of another order made it
  end: { at: IsoTime; ms: number; ok: boolean; refused: boolean; text: string; diffs: FileDiff[] } | null;
  last: number; // the line of its result
  words?: string; // its input as text
  told?: boolean; // another step says it
}

interface Agent {
  ids: string[]; // the calls that started or woke it
  id: string; // of its step
  by: string | null;
  seq: number;
  last: number;
  at: IsoTime;
  endAt: IsoTime | null;
  status: 'started' | 'done' | 'failed' | 'stopped' | null;
  input: Record<string, unknown>;
  name: string;
  kind: string;
  result: { ok: boolean; at: IsoTime } | null;
  steps: number;
  held: string | null; // the app held it back once: it is none, and nothing failed
  begun: boolean; // its start is among the lines: one that only ends here worked for an earlier order
}

const TOOLS: Partial<Record<Message['kind'], string[]>> = { ask: ['ask', 'ask_many'], tell: ['tell'], open_chat: ['open_chat'], new_task: ['new_task'], interrupt: ['interrupt'] };
const sends = (m: Message, tool: string): boolean => !!TOOLS[m.kind]?.some((t) => tool.endsWith(`__${t}`));
// Do the words of a call hold those of the message?
const saysSame = (words: string, m: Message): boolean => holds(words, JSON.stringify(m.kind === 'new_task' ? m.text : m.text.slice(0, 300)).slice(1, -1));
export const CUT_WORDS: Record<TurnCut, string> = {
  stopped: 'It was stopped before it was done.',
  interrupted: 'It was interrupted.',
  limit: 'It was cut at a limit of its account.',
  error: 'It broke off with an error.',
  quit: 'The app quit before it was done.',
};
// Did he cut this turn himself? A note beside its end says so.
function wantedCut(rows: readonly TranscriptEvent[], end: TranscriptEvent, cut: TurnCut): boolean {
  if (cut !== 'interrupted' && cut !== 'stopped') return false;
  const by = (e: TranscriptEvent) => e.item.type === 'note' && cutByHim(e.item.text);
  const edge = (e: TranscriptEvent) => e.item.type === 'turn_end' || e.item.type === 'user_text';
  const at = rows.indexOf(end);
  const [before, behind] = [rows.slice(0, at), rows.slice(at + 1)];
  const next = behind.findIndex(edge);
  return by(end) || before.slice(before.findLastIndex(edge) + 1).some(by) || (next < 0 ? behind : behind.slice(0, next)).some(by);
}
const TOO_LONG = 'Its lines are not read to the end here: this order is too long. Open the chat to see the rest.';
const FOREVER = '9999-12-31T00:00:00.000Z';
const NOT_FOLLOWED = 'What it asked other chats for is left out here.';

type Work<T> = Generator<undefined, T>;


class Builder {
  readonly steps = new Map<string, TrailStep>();
  readonly notes = new Set<string>();
  private left = MAX_ROWS;
  private looks = MAX_LOOKS;
  private parts = 0;
  private came: { e: TranscriptEvent; owner: string; live: boolean }[] = []; // words of other chats in the middle of an order
  private readonly wokenBy = new Map<string, Message | null>();
  private readonly seen: { chatId: Id; ranges: [number, number][] }[] = [];
  private within: Set<Id> | null = null; // the chats of a task: the way up ends at them
  private readonly asking = new Set<string>(); // orders in whose lines an open request or question stands
  private facts: Facts; // for the summary

  constructor(private readonly src: TrailSource) {
    this.facts = new Facts(src);
  }

  /* ---------- reading ---------- */

  // Lines that are only looked through.
  private *look(chatId: Id, from: number, to: number, limit: number): Work<TranscriptEvent[]> {
    const out: TranscriptEvent[] = [];
    for (let at = Math.max(1, from); at <= to && out.length < limit; ) {
      if (this.looks <= 0) {
        this.notes.add('This order is very large: the app stopped looking for some of its parts. Open the chats to see them.');
        this.facts.partial = true;
        break;
      }
      const page = this.src.rows(chatId, at, to, Math.min(PAGE, limit - out.length));
      yield;
      if (!page.length) break;
      out.push(...page);
      this.looks -= page.length;
      at = page.at(-1)!.seq + 1;
    }
    return out;
  }

  private *marks(chatId: Id, from: number, limit: number): Work<TranscriptEvent[]> {
    const marks = this.looks > 0 ? this.src.marks(chatId, from, limit) : [];
    this.looks -= marks.length;
    yield;
    return marks;
  }

  // Which stretch outside the app this line is from; null: the app wrote it. A chat from before the app kept that is one, or
  // was when it was taken up.
  private outside({ chatId, seq, at }: TranscriptEvent): number | null {
    const chat = this.src.chat(chatId);
    if (!chat) return null;
    const n = chat.outside?.findIndex(([a, b]) => seq >= a && (b === null || seq <= b)) ?? (chat.found || at < chat.createdAt ? 0 : -1);
    return n < 0 ? null : n;
  }

  // The end of an agent that the chat itself started. One of a workflow, or of another agent, reports to that.
  private reports({ chatId, seq, item }: TranscriptEvent): boolean {
    if (item.type !== 'subagent' || (item.status !== 'done' && item.status !== 'failed')) return false;
    const start = this.src.startOf(chatId, item.callId, seq) || seq;
    for (let at = Math.max(1, start - BACK); at <= start; ) {
      const page = this.src.rows(chatId, at, start, BACK);
      if (!page.length) break;
      if (page.some((e) => e.item.type === 'tool_call' && e.item.callId === item.callId && !!e.item.subagentOf)) return false;
      at = page.at(-1)!.seq + 1;
    }
    return true;
  }

  // The agent whose report woke the chat, of the lines behind the end of a turn: a call. Null: none did.
  private reportIn(rows: readonly TranscriptEvent[]): string | null {
    const end = rows.findIndex(works);
    const last = (end < 0 ? rows : rows.slice(0, end)).findLast((e) => this.reports(e));
    return last?.item.type === 'subagent' ? last.item.callId : null;
  }

  // Outside the app no line ends a turn. When an agent reports behind the last word of the chat, what comes next is woken by that.
  private reportsAtRest(e: TranscriptEvent, own: TranscriptEvent | undefined): boolean {
    return e.item.type === 'subagent' && own?.item.type === 'assistant_text' && this.outside(own) !== null && this.over([own]) && this.reports(e);
  }

  // The last line of the chat's own turn. Outside, a call or a result can come in late, behind what the chat did since: those of
  // its agents, whose files are read apart. There the later time counts. A word or a cut is always the chat's own and stands in
  // its place, also with a time before that of the line above it: agy writes whole seconds, and the app knows by the millisecond
  // when a result came.
  private lastOwn(rows: readonly TranscriptEvent[]): TranscriptEvent | undefined {
    const inner = new Set<string>();
    let last: TranscriptEvent | undefined;
    const late = (e: TranscriptEvent) => (e.item.type === 'tool_call' || e.item.type === 'tool_result') && !!last && last.at > e.at && this.outside(e) !== null && this.outside(e) === this.outside(last);
    for (const e of rows) if (ownLine(e, inner) && !behindEnd(last, e) && !late(e)) last = e;
    return last;
  }

  // Was the turn over behind these lines, before the next one? The app writes the end of each turn it runs. Outside, the last
  // word tells, unless the CLI says that it went on; and a turn that was cut there ends where the chat goes on in the app.
  private over(rows: readonly TranscriptEvent[], next?: TranscriptEvent): boolean {
    if (next && isWithin(next)) return false;
    const last = this.lastOwn(rows);
    if (!last) return false;
    const { item } = last;
    if (item.type === 'turn_end') return true;
    const where = this.outside(last);
    if (next && where !== this.outside(next)) return true;
    if (where !== null) return (item.type === 'assistant_text' && !item.goesOn) || item.type === 'note' || item.type === 'error';
    // Before 35 a turn that was cut had no end.
    const stopped = next && this.src.chat(last.chatId)?.stoppedAt;
    return (item.type === 'note' && ['quit', 'stopped'].includes(cutOf(item.text)!)) || (item.type === 'error' && DIED.test(item.text)) || (!!stopped && last.at <= stopped && stopped <= next.at);
  }

  /* ---------- which order ---------- */

  // The ask or tell of this chat that a line brings news of: its answer, or that none comes. Null: of none.
  private about(row: TranscriptEvent): Message | null {
    const { chatId, seq, at, item } = row;
    if (item.type !== 'user_text' || item.from === 'user') return null;
    const key = `${chatId} ${seq}`;
    const known = this.wokenBy.get(key);
    if (known !== undefined) return known;
    const find = (): Message | null => {
      const ours = (m: Message | undefined) => (m?.from === chatId && (m.kind === 'ask' || m.kind === 'tell') ? m : null);
      const by = item.messageId ? this.src.message(item.messageId) : undefined;
      if (by?.replyTo && (by.kind === 'answer' || by.kind === 'note')) return ours(this.src.message(by.replyTo));
      if (by && by.kind !== 'note') return null;
      // Before 35, and for some words of the app, only the text tells.
      const ticket = (TICKET.exec(item.text) ?? FAILED.exec(item.text) ?? OF_TICKETS.exec(item.text))?.[1]?.split(', ')[0];
      const sent = () => this.src.sentBy(chatId, null, at, MAX_SENT, true).filter((m) => ours(m));
      if (ticket) return sent().find((m) => m.id.startsWith(ticket)) ?? null;
      if (!REPLY.test(item.text)) return null;
      const reply = this.src.sentBy(item.from, null, at, 100, true).findLast((m) => m.kind === 'answer' && m.to === chatId && holds(item.text, m.text));
      return ours(reply?.replyTo ? this.src.message(reply.replyTo) : undefined) ?? sent().findLast((m) => m.kind === 'tell' && m.to === item.from) ?? null;
    };
    const m = find();
    this.wokenBy.set(key, m);
    return m;
  }

  // Words of the app that say nothing of an ask or tell: the turn that they wake goes on with the one before.
  private onlyApp(row: TranscriptEvent): boolean {
    const { item } = row;
    return item.type === 'user_text' && item.from !== 'user' && (item.from === 'app' || APP_WORDS.test(item.text)) && !this.about(row);
  }

  // What came in together with this line: a turn can begin with the words of several.
  private opening(row: TranscriptEvent): TranscriptEvent[] {
    const out: TranscriptEvent[] = [];
    for (const e of this.src.rows(row.chatId, row.seq, row.seq + PAGE - 1, PAGE)) {
      if (e.item.type === 'user_text') out.push(e);
      else if (e.item.type !== 'note') break;
    }
    return out;
  }

  // The first line of the order that this line belongs to: up to where its turn began. Of what came in together the user's
  // word counts first, and the app's last.
  private *orderAt(chatId: Id, seq: number): Work<TranscriptEvent | null> {
    let found: TranscriptEvent | null = null;
    let to = seq; // the last line of what is looked at
    const weight = (e: TranscriptEvent) => (e.item.type === 'user_text' && e.item.from === 'user' ? 2 : this.onlyApp(e) ? 0 : 1);
    for (let at = seq, n = 0; n < LATER_MARKS; n++) {
      const mark = this.src.markBefore(chatId, at);
      yield;
      if (!mark) break;
      at = mark.seq - 1;
      if (mark.item.type === 'turn_end') {
        // Behind the end of a turn a CLI can go on by itself, with what an agent brought. Without a screen that has no end.
        const until = found ? found.seq - 1 : to;
        const between: TranscriptEvent[] = until > mark.seq ? yield* this.look(chatId, mark.seq + 1, until, BACK) : [];
        const alone = between.some(works);
        if (found && !this.onlyApp(found) && (!alone || (yield* this.saidLast(chatId, mark.seq + 1, until)))) return found;
        const by = alone ? this.reportIn(between) : null;
        const start = by ? this.src.startOf(chatId, by, mark.seq) : 0;
        if (start) at = start;
        found = null;
        to = at;
        continue;
      }
      if (found) {
        const between: TranscriptEvent[] = yield* this.look(chatId, Math.max(mark.seq, found.seq - BACK), found.seq - 1, BACK);
        if (this.over(between, found)) return found;
        if (weight(found) > weight(mark) && between.every((e) => ['user_text', 'note'].includes(e.item.type))) continue;
      }
      found = mark;
    }
    // Of a long turn outside the app only the last lines were read: then the order itself is missing.
    return found ?? this.src.rows(chatId, 1, seq, 1)[0] ?? null;
  }

  // Is the last thing that the chat itself did in these lines a word? Then what a CLI went on with by itself is over.
  private *saidLast(chatId: Id, from: number, to: number): Work<boolean> {
    return (yield* this.look(chatId, Math.max(from, to - BACK + 1), to, BACK)).findLast(works)?.item.type === 'assistant_text';
  }

  // The ask or tell that this line brought.
  private messageOf(row: TranscriptEvent): Message | undefined {
    const { item } = row;
    if (item.type !== 'user_text') return undefined;
    const run = this.src.message(`run-${row.chatId}-${row.seq}`);
    if (run || item.from === 'user' || item.from === 'app') return run;
    const by = item.messageId ? this.src.message(item.messageId) : undefined;
    if (by) return by.kind === 'ask' || by.kind === 'tell' ? by : undefined;
    return this.src.sentBy(item.from, null, row.at, 100, true).findLast((m) => m.to === row.chatId && (m.kind === 'ask' || m.kind === 'tell') && holds(item.text, m.text));
  }

  // The line of the sender from which to look for the order that this message was sent for: where it was sent, or, when an
  // agent sent it, which can go on behind the next order, where that agent began.
  private *sentAt(m: Message): Work<number> {
    const mark = this.src.seqAt(m.from, m.at);
    if (!mark) return 0;
    const [next] = yield* this.marks(m.from, mark + 1, 1);
    const until = new Date(ms(m.at) + NEAR_MS).toISOString();
    const last = this.src.lastAt(m.from, until, mark, next ? next.seq + PAGE : Infinity) || mark;
    const over = new Map<string, number>();
    let by: string | null | undefined;
    let seq = mark;
    for (let to = last; by === undefined && to > 0 && to > last - CALL_ROWS; to -= PAGE) {
      for (const { seq: here, at, item } of (yield* this.look(m.from, to - PAGE + 1, to, PAGE)).reverse()) {
        if (item.type === 'tool_result') over.set(item.callId, ms(at));
        if (item.type !== 'tool_call' || ms(at) > ms(m.at) + NEAR_MS || (over.get(item.callId) ?? Infinity) < ms(m.at) - NEAR_MS) continue;
        if (!(isRun(m) ? RUNS_CLI.test(ranIn(item.name, item.input)) : sends(m, item.name) && saysSame(JSON.stringify(item.input ?? ''), m))) continue;
        if (by !== undefined && by !== item.subagentOf) return mark; // two that fit
        if (by === undefined) seq = here;
        by = item.subagentOf;
      }
    }
    for (let n = 0; by && n < 50; n++) {
      const start = this.src.startOf(m.from, by, last);
      if (!start) break;
      seq = start;
      const call: TranscriptEvent | undefined = (yield* this.look(m.from, start - PAGE, start, PAGE + 1)).findLast((e) => e.item.type === 'tool_call' && e.item.callId === by);
      by = call?.item.type === 'tool_call' ? call.item.subagentOf : null;
    }
    return seq;
  }

  // Goes up from a line to the order of the user it was done for. `on`: the step of the message it went up through first.
  private *up(chatId: Id, seq: number): Work<{ root: Root; on: string | null }> {
    let on: string | null = null;
    let below: Message | null = null;
    const been = new Set<Id>();
    // A line that brought an answer belongs to what that answers, also when it came in the middle of something else.
    const [line] = Number.isFinite(seq) ? this.src.rows(chatId, seq, seq, 1) : [];
    const answered = line && this.about(line);
    if (answered) {
      on = `m:${answered.id}`;
      been.add(answered.id);
      seq = (yield* this.sentAt(answered)) || seq;
    }
    for (let n = 0, turns = 0; n < 2 * MAX_DEPTH && turns < SAME_CHAT; ) {
      const row: TranscriptEvent | null = seq > 0 ? yield* this.orderAt(chatId, seq) : null;
      if (!row) return { root: { chatId: below?.to ?? chatId, row: null, message: below }, on };
      const ask = this.about(row);
      const from = ask && !been.has(ask.id) ? yield* this.sentAt(ask) : 0;
      if (from && from < row.seq) {
        been.add(ask!.id);
        seq = from;
        turns++;
        continue;
      }
      const m = this.messageOf(row);
      if (!m || been.has(m.id)) return { root: { chatId, row, message: null }, on };
      been.add(m.id);
      on ??= `m:${m.id}`;
      if (this.within && m.from !== 'user' && (!this.within.has(m.from) || !this.facts.counts(m.from, ms(m.at)))) return { root: { chatId: m.to, row: null, message: m, far: true }, on };
      below = m;
      chatId = m.from;
      seq = yield* this.sentAt(m);
      n++;
    }
    this.notes.add(`This trail begins in the middle: the order is more than ${MAX_DEPTH} chats further up. "What happened" on this first step's message goes on from there.`);
    return { root: { chatId: below?.to ?? chatId, row: null, message: below, far: true }, on };
  }

  *build(of: TrailOf): Work<Trail> {
    if ('taskId' in of) return yield* this.task(of);
    let root: Root;
    let on: string | null = null;
    let asked: Message | null = null;
    if ('messageId' in of) {
      let m = this.src.message(of.messageId);
      if (m?.kind === 'answer' && m.replyTo) m = this.src.message(m.replyTo) ?? m;
      if (!m) throw new Error('That message is not in the app any more.');
      if (of.only && (m.kind === 'ask' || m.kind === 'tell')) {
        this.notes.add('This trail begins at one part of a larger one.');
        root = { chatId: m.to, row: null, message: m, far: true };
      } else if (m.from === 'user' || m.from === 'app') {
        const row = m.from === 'user' ? yield* this.lineOf(m, null) : null;
        if (row || m.from === 'app') ({ root, on } = yield* this.up(m.to, row?.seq ?? this.src.seqAt(m.to, m.at)));
        else root = { chatId: m.to, row: null, message: m }; // not read yet
      } else {
        root = (yield* this.up(m.from, yield* this.sentAt(m))).root;
        on = `m:${m.id}`;
        asked = m;
      }
    } else {
      if (!this.src.chat(of.chatId)) throw new Error('That chat is not in the app any more.');
      ({ root, on } = yield* this.up(of.chatId, of.seq ?? Infinity));
      asked = (on && this.src.message(on.slice(2))) || null;
    }
    this.looks = MAX_LOOKS; // the way up does not count
    yield* this.root(root);
    // What came between the two is not known, or is left out: then the part that was asked for stands alone.
    if (on && !this.steps.has(on) && asked && (asked.kind === 'ask' || asked.kind === 'tell')) {
      const cutShort = [...this.steps.values()].some((s) => s.more);
      this.steps.clear();
      this.seen.length = 0;
      this.came = [];
      this.facts = new Facts(this.src);
      this.left = MAX_ROWS;
      this.looks = MAX_LOOKS;
      this.parts = 0;
      if (cutShort) this.notes.add('The order this was for is too large to show with this part in it, so the part stands alone.');
      yield* this.root({ chatId: asked.to, row: null, message: asked, far: cutShort });
    }
    return yield* this.whole(on);
  }

  private *whole(at: string | null): Work<Trail> {
    yield* this.words();
    const steps = this.sorted();
    yield;
    const seen = new Map<Id, [number, number][]>();
    for (const { chatId, ranges } of this.seen) seen.set(chatId, [...(seen.get(chatId) ?? []), ...ranges]);
    if (!this.within && steps[0]) this.workOf(steps[0]);
    const summary = yield* this.facts.sum(steps, seen, (folders) => this.src.near(folders));
    return { steps, at: at && this.steps.has(at) ? at : (steps[0]?.id ?? ''), live: steps.some((s) => ['queued', 'working', 'waiting'].includes(s.state)), notes: [...this.notes], summary };
  }

  // Where the code of an order is: in the worktree of its chat's task, or where the chat works.
  // Of an order from before it came there, or between two tasks, nobody knows.
  private workOf({ chatId, at }: TrailStep): void {
    const chat = this.src.chat(chatId);
    if (!chat) return;
    const then = chat.tasks?.find((t) => isDuring(t, ms(at)));
    if (chat.tasks?.length && !then && (chat.taskId || ms(at) < ms(chat.tasks.at(-1)!.from))) return void this.facts.homes.set(chatId, null);
    if (then?.cwd) this.facts.homes.set(chatId, then.cwd);
    const taskId = then?.id ?? chat.taskId;
    const folders = (taskId && this.src.task(taskId)?.folders) || [];
    const cwd = then?.cwd ?? chat.cwd;
    this.facts.work = (folders.length ? folders : cwd ? [cwd] : []).map(plainPath);
  }

  // Every order in a task, or in one chat of it.
  private *task({ taskId, chatId, only }: { taskId: Id; chatId?: Id; only?: true }): Work<Trail> {
    const task = this.src.task(taskId);
    if (!task) throw new Error('That branch is not in the app any more.');
    this.within = new Set(only && chatId ? [chatId] : task.chats);
    this.facts.work = [...new Set(task.folders.map(plainPath))];
    this.facts.times = task.times ?? new Map();
    if (task.unsure) {
      this.notes.add('Chats that you had in a terminal may be missing here: they went on without the branch when it was finished, and the app does not have them any more.');
      this.facts.partial = true;
    }
    this.left = TASK_ROWS;
    const begins: TranscriptEvent[] = [];
    for (const id of this.within) {
      const first = this.src.rows(id, 1, 1, 1);
      // What it did before it came into this task, or after it left, is no work for this one.
      const its = (e: TranscriptEvent) => {
        const is = this.facts.counts(id, ms(e.at));
        if (!is) this.notes.add(`What "${this.src.chat(id)?.name ?? id}" did outside this branch, before or after it, is not here.`);
        return is;
      };
      begins.push(...first.filter((e) => e.item.type === 'user_text' ? its(e) : this.facts.counts(id, ms(e.at))));
      for (let from = 1; ; ) {
        const marks = this.src.marks(id, from, PAGE);
        yield;
        begins.push(...marks.filter((e) => e.item.type === 'user_text' && e.seq !== first[0]?.seq && its(e)));
        if (marks.length < PAGE) break;
        from = marks.at(-1)!.seq + 1;
      }
    }
    begins.sort((a, b) => ms(b.at) - ms(a.at) || b.seq - a.seq);
    const has = (e: TranscriptEvent) => this.seen.some((s) => s.chatId === e.chatId && s.ranges.some(([a, b]) => e.seq >= a && e.seq <= b));
    for (const e of begins) {
      if (has(e)) continue;
      if (this.left <= 0) {
        this.notes.add('Too much was done in this branch to show all of it: its oldest orders are left out here, also in the summary.');
        this.facts.partial = true;
        break;
      }
      const { root } = yield* this.up(e.chatId, e.seq);
      this.looks = MAX_LOOKS;
      if (!this.steps.has(orderId(root))) yield* this.root(root);
      if (has(e)) continue;
      // Its order does not lead to it any more, or it was read in the middle of something else.
      const message = this.messageOf(e) ?? null;
      const alone: Root = message ? { chatId: e.chatId, row: null, message, far: true } : { chatId: e.chatId, row: e, message: null };
      if (!this.steps.has(orderId(alone))) yield* this.root(alone);
    }
    const top = [...this.steps.values()];
    if (!only) {
      for (const message of task.asked ?? []) {
        if (this.steps.has(`m:${message.id}`) || this.left <= 0) continue;
        this.looks = MAX_LOOKS;
        yield* this.root({ chatId: message.to, row: null, message, far: true });
      }
    }
    const last = top.filter((s) => (chatId ? isOrder(s) && s.chatId === chatId : !s.parentId));
    return yield* this.whole(last.reduce<TrailStep | null>((a, b) => (a && a.at >= b.at ? a : b), null)?.id ?? null);
  }

  // What other chats told or asked in the middle of an order, unless it stands in this trail as a part.
  private *words(): Work<void> {
    const parts = [...this.steps.values()].filter((s) => s.kind === 'tell');
    for (const { e, owner, live } of this.came) {
      yield;
      const { item, chatId, seq, at } = e;
      const c = { seq, at, owner, callId: '' };
      if (item.type === 'note') {
        if (!parts.some((s) => s.chatId === chatId && holds(item.text, this.src.message(s.id.slice(2))?.text ?? s.text))) this.leaf(c, 'note', item.text, { by: 'app' });
      } else if (item.type === 'user_text') {
        const about = this.about(e);
        if ((about && this.steps.has(`m:${about.id}`)) || this.onlyApp(e)) continue;
        const reply = about && item.messageId ? this.src.message(item.messageId) : undefined;
        const m = about ? reply : this.messageOf(e);
        if (m && this.steps.has(`m:${m.id}`)) continue;
        const open = m?.kind === 'ask' && m.status !== 'answered' && !this.src.answerTo(m.id);
        this.leaf(c, 'said', m ? gist(m) : item.text.replace(/^\[[^\]]*\]\n/, ''), {
          by: item.from,
          state: !open ? 'done' : live ? 'working' : 'stopped',
          rows: { chatId, ranges: [[seq, seq]], ...(m ? { messageId: m.id } : {}) },
          ...(!open || live ? {} : this.open(m) ? { notes: ['Not answered yet.'] } : { tags: ['problem'], notes: [NOT_ANSWERED] }),
        });
      }
    }
  }

  private *root(root: Root): Work<void> {
    const { chatId, row, message, far } = root;
    if (message && message.from !== 'user') {
      const by = this.src.chat(message.from)?.name;
      if (!far) this.notes.add(`What ${by ? `"${by}"` : 'the chat that asked'} did this for is not known: the app did not find it in the lines it has.`);
      return yield* this.asked(message, null, 0);
    }
    const item = row?.item.type === 'user_text' ? row.item : null;
    const step: TrailStep = {
      id: orderId(root),
      parentId: null,
      kind: 'order',
      chatId,
      by: item?.from ?? 'user',
      text: line(item?.text ?? message?.text ?? ''),
      state: message?.status === 'failed' ? 'failed' : message ? 'queued' : 'stopped',
      at: row?.at ?? message?.at ?? new Date(0).toISOString(),
      ms: null,
      ...(message ? { rows: { chatId, ranges: [], messageId: message.id }, notes: message.statusReason ? [message.statusReason] : [] } : {}),
    };
    this.put(step);
    if (row && !item) note(step, 'The order itself is not in the app: it is older than what was read from its session file.');
    const before = row && this.src.rows(chatId, item ? row.seq - 1 : row.seq, row.seq, 1)[0]?.item;
    if (before?.type === 'note' && LEFT_OUT.test(before.text)) this.notes.add('Older work is not shown: the app did not read further back in the session file of this chat.');
    if (row) yield* this.part(step, row, null, null, 0);
    else if (!message) step.notes = ['The app has no order in this chat yet.'];
  }

  /* ---------- the lines of one chat for one order ---------- */

  // Is this question still open: is its chat at work, on it or on something else first?
  private open(m: Message): boolean {
    const chat = this.src.chat(m.to);
    return m.kind === 'ask' && m.status === 'delivered' && !!chat && !chat.found && !chat.removedAt && !!BUSY[chat.state];
  }

  // The line in which a chat got this message, the last one before its answer: a chat that leaves a question gets it again.
  private *lineOf(m: Message, before: IsoTime | null): Work<TranscriptEvent | null> {
    if (isRun(m)) {
      const seq = Number(m.id.slice(m.id.lastIndexOf('-') + 1));
      return this.src.rows(m.to, seq, seq, 1)[0] ?? null;
    }
    const since = new Date(ms(m.at) - NEAR_MS).toISOString();
    const near = Math.max(1, this.src.seqAt(m.to, since));
    const latest = !!before || this.open(m);
    const marks: TranscriptEvent[] = [];
    for (let from = near, n = 0; n < READ_WITHIN; n += 10) {
      const page = yield* this.marks(m.to, from, 10);
      marks.push(...page.filter((e) => e.item.type === 'user_text' && (!before || e.at <= before)));
      const last = page.at(-1);
      if (page.length < 10 || (before ? last!.at > before : !latest && page.some(({ item }) => item.type === 'user_text' && item.messageId === m.id))) break;
      from = last!.seq + 1;
    }
    const pick = (hits: TranscriptEvent[]) => (latest ? hits.at(-1) : hits[0]);
    const named = pick(marks.filter(({ item }) => item.type === 'user_text' && item.messageId === m.id));
    if (named) return named;
    // Before 35 no line named its message. Words that were sent again belong to the later message.
    const hit = pick(marks.filter(({ at, item }) => at >= since && item.type === 'user_text' && !item.messageId && (item.from === m.from || (!!m.byApp && item.from === 'app')) && holds(item.text, m.text)));
    if (hit) {
      const words = hit.item.type === 'user_text' ? hit.item.text : '';
      const again = this.src.sentBy(m.from, m.at, hit.at, 100).some((x) => x.id !== m.id && x.at > m.at && x.to === m.to && x.kind !== 'answer' && holds(words, x.text));
      return again ? null : hit;
    }
    // Between two chats in terminals it came as a note, with the time of the message.
    const chat = this.src.chat(m.to);
    if (m.kind !== 'tell' || !(chat?.found || chat?.outside || chat?.openElsewhere)) return null;
    const last = this.src.lastAt(m.to, new Date(ms(m.at) + NEAR_MS).toISOString(), near, Infinity);
    return (yield* this.look(m.to, Math.max(near, last - PAGE), last + PAGE, 2 * PAGE)).find((e) => e.at >= since && e.item.type === 'note' && e.item.text.startsWith('Message from') && holds(e.item.text, m.text)) ?? null;
  }

  // The lines in front of this one, back to the last thing that the chat itself did.
  private *front({ chatId, seq }: TranscriptEvent): Work<TranscriptEvent[]> {
    for (const n of [10, BACK]) {
      const rows = yield* this.look(chatId, seq - n, seq - 1, n);
      if (rows.some((e) => works(e) || e.item.type === 'turn_end')) return rows;
      if (n === BACK) return rows;
    }
    return [];
  }

  // Did this line come while the chat worked on something else?
  private *inTurn(row: TranscriptEvent): Work<boolean> {
    const before = yield* this.front(row);
    const inner = new Set<string>();
    const own = before.filter((e) => ownLine(e, inner)).reverse();
    for (const { item } of own) if (item.type !== 'user_text') return item.type !== 'turn_end' && !this.over(before, row);
    return false;
  }

  // How an order ends that is not read up to there: from this line on by its marks alone. Null: that is too far as well.
  private *tail(start: TranscriptEvent, order: Message | null, from: number): Work<Tail | null> {
    const { chatId } = start;
    let next = 0; // where another order begins
    let mark: TranscriptEvent | undefined; // the last end of a turn
    for (let at = from, n = 0; !next; ) {
      const marks = yield* this.marks(chatId, at, PAGE);
      for (const e of marks) {
        if (e.item.type === 'turn_end') mark = e;
        // What the chat sent since the order began is of this order.
        else if (!this.goesOn(e, (m) => m.at >= start.at, order)) {
          const rows = yield* this.look(chatId, Math.max(start.seq, e.seq - BACK), e.seq - 1, BACK);
          const last = this.lastOwn(rows);
          if (!this.over(rows, e) && !(last?.item.type === 'assistant_text' && this.ending(last, rows).over)) continue;
          next = e.seq;
          break;
        }
      }
      n += marks.length;
      if (this.looks <= 0 || n >= FAR_MARKS) return null;
      if (marks.length < PAGE) break;
      at = marks.at(-1)!.seq + 1;
    }
    const to = next ? next - 1 : this.src.lastAt(chatId, FOREVER, start.seq, Infinity);
    const rows = yield* this.look(chatId, Math.max(start.seq, to - BACK + 1), to, BACK);
    return { rows: !this.lastOwn(rows) && mark ? [mark] : rows, reached: !next, to };
  }

  // An order that was cut before the chat did anything for it goes to it once more, together with the next one. Gives the
  // line of that one, and its end.
  private *again(w: Walk, { chatId, item }: TranscriptEvent, answered: boolean): Work<(Tail & { line: TranscriptEvent }) | null> {
    const end = w.rows.findLast((e) => e.item.type === 'turn_end')?.item;
    if (end?.type !== 'turn_end' || (end.cut !== 'limit' && end.cut !== 'error') || w.rows.some(works)) return null;
    // While it waits for that turn it is 'queued'.
    const m = item.type === 'user_text' && item.messageId ? this.src.message(item.messageId) : undefined;
    if (m?.status !== 'delivered' && m?.status !== 'answered') return null;
    let line: TranscriptEvent | null = null;
    for (let at = w.ranges.at(-1)![1] + 1, n = 0; n < 10; n++) {
      const page = yield* this.look(chatId, at, Infinity, PAGE);
      for (const e of page) {
        if (e.item.type === 'user_text') line = e;
        else if (line && works(e)) {
          const tail = answered ? null : yield* this.tail(line, this.messageOf(line) ?? null, line.seq + 1);
          return { ...(tail ?? { rows: [], reached: false, to: 0 }), line };
        }
      }
      if (page.length < PAGE) break;
      at = page.at(-1)!.seq + 1;
    }
    return null;
  }

  // none: only how it ended.
  private *follow(start: TranscriptEvent, order: Message | null, until: IsoTime | null, none = false): Work<Walk> {
    const { chatId } = start;
    const w: Walk = { rows: [], ranges: [], times: [], tokens: null, open: true, reached: false, notes: [], agents: new Set(), begun: new Set(), sends: [], woken: false };
    // Was this sent for this order: by a call of it, or else in its time?
    const mine = (m: Message): boolean => {
      const calls = w.sends.filter((c) => near(c, m) && sends(m, c.name) && saysSame(c.words, m));
      return calls.length ? calls.some((c) => !c.by || w.agents.has(c.by)) : w.times.some(([a, b]) => m.at >= a && m.at <= b);
    };
    const before = yield* this.front(start);
    const inner = new Set<string>(); // the calls of agents: they go on behind the turn
    let whole = !before.length || this.over(before, start); // a turn that began for another order is not counted
    const take = (e: TranscriptEvent) => {
      const range = w.ranges.at(-1);
      if (range?.[1] === e.seq - 1) {
        range[1] = e.seq;
        if (e.at > w.times.at(-1)![1]) w.times.at(-1)![1] = e.at;
      } else {
        w.ranges.push([e.seq, e.seq]);
        w.times.push([e.at, e.at]);
      }
      w.rows.push(e);
      this.left--;
      this.senders(w, e);
      if (e.item.type === 'turn_end') {
        w.open = false;
        if (whole && (e.item.inputTokens !== null || e.item.outputTokens !== null)) {
          w.tokens = { input: (w.tokens?.input ?? 0) + (e.item.inputTokens ?? 0), output: (w.tokens?.output ?? 0) + (e.item.outputTokens ?? 0) };
        }
        whole = true;
      } else if (ownLine(e, inner) && !(!w.open && (e.item.type === 'note' || e.item.type === 'error'))) w.open = true;
    };

    let next = 0; // where another order begins
    let ended = 0; // the first line behind the end of a turn, until the next one begins with somebody's word
    let alone = false; // the CLI goes on by itself there
    let own: TranscriptEvent | undefined; // the last thing that the chat itself did
    walk: for (let at = start.seq; ; ) {
      const page = this.src.rows(chatId, at, Infinity, PAGE);
      yield;
      if (!page.length) {
        w.reached = true;
        break;
      }
      for (const e of page) {
        const { item } = e;
        if (item.type === 'user_text' && e.seq > start.seq && (!w.open || (alone && w.rows.slice(-BACK).findLast(works)?.item.type === 'assistant_text') || this.over(w.rows.slice(-BACK), e)) && !this.goesOn(e, mine, order)) {
          next = e.seq;
          break walk;
        }
        if (!ended && this.reportsAtRest(e, own)) ended = e.seq;
        if (works(e) || item.type === 'user_text') own = e;
        if (ended && (!w.open || this.outside(e) !== null) && works(e)) {
          const by = this.reportIn(w.rows.slice(-BACK).filter((x) => x.seq >= ended));
          if (by && this.ownerOf(w, chatId, by, e.seq) === 'other') {
            next = ended;
            break walk;
          }
          if (w.open) ended = 0;
          else alone = true;
        }
        if (item.type === 'turn_end' || item.type === 'user_text') {
          ended = item.type === 'turn_end' ? e.seq + 1 : 0;
          alone = false;
        }
        // The user ran it himself, with the chat at rest: it says as much of the checks and the files as what a chat ran.
        if (!w.open && item.type.startsWith('shell') && !none && this.left > 0) {
          take(e);
          continue;
        }
        if (until && e.at > until && !(item.type === 'turn_end' && ms(e.at) - ms(until) < NEAR_MS)) {
          next = e.seq;
          w.open = false;
          break walk;
        }
        if (none || this.left <= 0) {
          if (w.rows.length) w.notes.push(TOO_LONG);
          if (!until) w.tail = (yield* this.tail(start, order, Math.max(e.seq, start.seq + 1))) ?? undefined;
          break walk;
        }
        if (!w.open && item.type === 'error' && NO_START.test(item.text)) continue; // it was to start for the next order
        take(e);
      }
      at = page.at(-1)!.seq + 1;
    }
    if (next) {
      const { open } = w;
      const later = yield* this.later(w, start, next, mine);
      const have = new Set(w.rows.map((e) => e.seq));
      const turns = later.turns.filter((e) => !have.has(e.seq));
      const more = new Map([...later.agents, ...turns].filter((e) => !have.has(e.seq)).map((e) => [e.seq, e]));
      for (const e of [...more.values()].sort((a, b) => a.seq - b.seq)) {
        if (this.left > 0) take(e);
        else if (!w.notes.includes(TOO_LONG)) w.notes.push(TOO_LONG);
      }
      if (!turns.length) w.open = open;
      w.woken = w.reached;
    }
    return w;
  }

  // Keeps the agents that a line starts, and the calls that can have sent something.
  private senders(w: Walk, { seq, at, item }: TranscriptEvent): void {
    if (item.type === 'subagent' && item.status === 'started') {
      w.agents.add(item.callId);
      w.begun.add(seq);
    } else if (item.type === 'tool_call' && STARTS.has(item.name)) w.agents.add(item.callId);
    else if (item.type === 'tool_call' && APP_TOOL.test(item.name)) w.sends.push({ callId: item.callId, ms: ms(at), end: null, name: item.name, words: JSON.stringify(item.input ?? ''), by: item.subagentOf });
    else if (item.type === 'tool_result') {
      const c = w.sends.findLast((x) => x.callId === item.callId);
      if (c) c.end = { ms: ms(at) };
    }
  }

  // Did this order start the agent whose report came before this line, or another one? A later order can call it again: then
  // the report is for that. Null: the lines do not say.
  private ownerOf(w: Walk, chatId: Id, agent: string, before: number): 'ours' | 'other' | null {
    const start = this.src.startOf(chatId, agent, before);
    return start ? (w.begun.has(start) ? 'ours' : 'other') : w.agents.has(agent) ? 'ours' : null;
  }

  // Does the turn that begins here go on with this order: with an answer to what it sent, the order once more, or a word of
  // the app? A new word of the user that came in together with it makes it another one.
  private goesOn(row: TranscriptEvent, mine: (m: Message) => boolean, order: Message | null, app = true): boolean {
    if (isWithin(row)) return true;
    const words = this.opening(row);
    if (words.some(({ item }) => item.type === 'user_text' && item.from === 'user')) return false;
    if (words.every((e) => this.onlyApp(e))) return app;
    return words.some((e) => {
      const about = this.about(e);
      if (about) return mine(about);
      const { item } = e;
      return !!order && item.type === 'user_text' && item.from === order.from && (item.messageId ? item.messageId === order.id : holds(item.text, order.text));
    });
  }

  // Behind the next order: what agents of this one still did, and the turns that answers and agents of it woke.
  private *later(w: Walk, { chatId, at: began }: TranscriptEvent, next: number, mine: (m: Message) => boolean): Work<{ agents: TranscriptEvent[]; turns: TranscriptEvent[] }> {
    const out = { agents: [] as TranscriptEvent[], turns: [] as TranscriptEvent[] };
    const agents = new Set<string>();
    const calls = new Set<string>();
    const behind = new Set<string>(); // these go on when their call has its result
    const follow = ({ item }: TranscriptEvent) => {
      if (item.type === 'tool_call' && STARTS.has(item.name)) agents.add(item.callId);
      else if (item.type === 'subagent' && item.status === 'started') {
        agents.add(item.callId);
        behind.add(item.callId);
      } else if ((item.type === 'subagent' && item.status !== 'progress') || (item.type === 'tool_result' && !behind.has(item.callId))) agents.delete(item.callId);
    };
    for (const e of w.rows) follow(e);
    const reports = agents.size > 0;
    let read = 0;
    for (let at = next; agents.size && read < LATER_ROWS; ) {
      const page = yield* this.look(chatId, at, Infinity, PAGE);
      if (!page.length) break;
      at = page.at(-1)!.seq + 1;
      for (const e of page) {
        const { item } = e;
        const its = item.type === 'tool_call' ? !!item.subagentOf && agents.has(item.subagentOf) : (item.type === 'tool_result' || item.type === 'subagent') && (agents.has(item.callId) || calls.has(item.callId));
        if (!its) {
          read++;
          continue;
        }
        if (item.type === 'tool_call') calls.add(item.callId);
        out.agents.push(e);
        this.senders(w, e);
        follow(e);
      }
    }
    if (agents.size && read >= LATER_ROWS) w.notes.push('An agent of it goes on far behind the next order: its later steps are not here. Open the chat to see them.');

    // The answers that it can still read, by the ask or tell.
    const due = new Map<Id, IsoTime>();
    const sent = new Set<Id>();
    let from = began;
    const count = () => {
      const to = Math.max(...w.times.map(([, b]) => ms(b)), ...w.sends.map((c) => c.end?.ms ?? c.ms));
      const until = new Date(to).toISOString();
      for (const m of this.src.sentBy(chatId, from, until, MAX_SENT)) {
        if (sent.has(m.id) || (m.kind !== 'ask' && m.kind !== 'tell') || isRun(m) || !mine(m)) continue;
        sent.add(m.id);
        const at = this.src.answerTo(m.id)?.at;
        if (at) due.set(m.id, at);
      }
      if (until > from) from = until;
    };
    count();
    yield;
    if (!sent.size && !reports) return out;
    // Turn by turn from the first of them on; from the next order on when an agent's report or bad news can come too.
    let at = next;
    if (!reports && [...sent].every((id) => due.has(id))) {
      const first = [...due.values()].reduce((a, b) => (a < b ? a : b));
      let mark = this.src.markBefore(chatId, this.src.seqAt(chatId, first));
      for (let n = 0; mark && mark.seq > next && mark.item.type !== 'turn_end' && n < BACK; n++) mark = this.src.markBefore(chatId, mark.seq - 1);
      if (mark?.item.type === 'turn_end' && mark.seq >= next) at = mark.seq + 1;
      yield;
    }
    let ours = false; // was the turn before one of this order?
    let took = 0;
    const take = function* (this: Builder, from: number, to: number): Work<void> {
      const rows = yield* this.look(chatId, from, to, Math.max(0, Math.min(LATER_ROWS, this.left - took)));
      took += rows.length;
      out.turns.push(...rows);
      if (to !== Infinity && rows.at(-1)?.seq !== to) w.notes.push('A later turn of it is not read to its end here. Open the chat to see the rest.');
      // What it sent there can wake it once more. Its messages count by the time of these lines.
      if (rows.length) w.times.push([rows[0]!.at, rows.reduce((max, e) => (e.at > max ? e.at : max), rows[0]!.at)]);
      count();
    }.bind(this);
    const times = w.times.length;
    let n = 0;
    for (let marks: TranscriptEvent[] = [], i = 0; ; ) {
      if (i >= marks.length) {
        const last = marks.at(-1);
        if (n >= FAR_MARKS || (n >= LATER_MARKS && ![...due.values()].some((x) => x >= last!.at))) break;
        marks = yield* this.marks(chatId, last ? last.seq + 1 : at, PAGE);
        n += marks.length;
        i = 0;
      }
      const mark = marks[i];
      const gap: TranscriptEvent[] = !mark || mark.seq > at ? yield* this.look(chatId, at, mark ? mark.seq - 1 : Infinity, BACK) : [];
      if (gap.some(works)) {
        // The CLI went on by itself, with the report of an agent of this order or with what came before.
        const by = this.reportIn(gap);
        const whose = by && this.ownerOf(w, chatId, by, gap.at(-1)!.seq);
        if (whose) ours = whose === 'ours';
        if (!mark || mark.item.type === 'turn_end' || (yield* this.saidLast(chatId, at, mark.seq - 1))) {
          if (ours) yield* take(at, !mark ? Infinity : mark.item.type === 'turn_end' ? mark.seq : mark.seq - 1);
          if (!mark) {
            w.reached = ours;
            break;
          }
          at = mark.item.type === 'turn_end' ? mark.seq + 1 : mark.seq;
          if (mark.item.type === 'turn_end') i++;
          continue;
        }
      } else if (!mark) break;
      else if (mark.item.type === 'turn_end') {
        at = mark.seq + 1;
        i++;
        continue;
      } else {
        ours = this.goesOn(mark, mine, null, ours);
        for (const e of this.opening(mark)) due.delete(this.about(e)?.id ?? '');
      }
      // To the end of this turn.
      let end: TranscriptEvent | undefined;
      while (!end) {
        end = marks.slice(i).find((x) => x.item.type === 'turn_end');
        if (end || n >= FAR_MARKS) break;
        const more: TranscriptEvent[] = yield* this.marks(chatId, marks.at(-1)!.seq + 1, PAGE);
        if (!more.length) break;
        marks = more;
        n += more.length;
        i = 0;
      }
      if (ours) yield* take(at, end?.seq ?? Infinity);
      if (!end) {
        w.reached = ours;
        break;
      }
      at = end.seq + 1;
      i = marks.indexOf(end) + 1;
    }
    w.times.length = times; // the lines themselves say it when they are taken
    if (n >= FAR_MARKS) w.notes.push('Later turns of it may be missing here: they lie too far behind. Open the chat to see them.');
    if (reports && this.outside(w.rows[0]!) !== null) yield* this.wokenOutside(w, chatId, next, out.turns);
    return out;
  }

  // Behind the next order of a chat outside the app: what reports of agents of this one woke it to do, and the agents that it
  // started then, whose reports wake it once more.
  private *wokenOutside(w: Walk, chatId: Id, next: number, turns: TranscriptEvent[]): Work<void> {
    const working = new Set<string>(); // agents of this order that report to the chat
    const nested = new Set<string>(); // those of others report to them
    const ended = new Set<string>();
    const calls = new Set<string>(); // of those that began here, or were called again
    const follow = ({ item }: TranscriptEvent) => {
      if (item.type === 'tool_call' && item.subagentOf) nested.add(item.callId);
      if (item.type === 'subagent' && item.status === 'started' && !nested.has(item.callId)) working.add(item.callId);
      else if (item.type === 'subagent' && item.status !== 'progress') {
        working.delete(item.callId);
        ended.add(item.callId);
      }
    };
    for (const e of w.rows) follow(e);
    let ours = false;
    let by: string | null = null; // the agent whose report came last, while the chat was at rest
    let own: TranscriptEvent | undefined;
    let read = 0;
    for (let at = next; read < LATER_ROWS && (ours || by || working.size); ) {
      const page = yield* this.look(chatId, at, Infinity, PAGE);
      if (!page.length) {
        w.reached = ours;
        return;
      }
      at = page.at(-1)!.seq + 1;
      for (const e of page) {
        const { item } = e;
        if (this.reportsAtRest(e, own) && item.type === 'subagent') by = item.callId;
        if (item.type === 'user_text') ours = false;
        else if (by && works(e)) ours = this.ownerOf(w, chatId, by, e.seq) === 'ours';
        if (works(e) || item.type === 'user_text') {
          own = e;
          by = null;
        }
        const begins = item.type === 'subagent' && item.status === 'started';
        if (begins && !ours && ended.has(item.callId)) calls.delete(item.callId); // by another order
        const its = item.type === 'tool_call' ? !!item.subagentOf && calls.has(item.subagentOf) : 'callId' in item && calls.has(item.callId);
        if (ours || its) {
          turns.push(e);
          this.senders(w, e);
          if (begins || (item.type === 'tool_call' && (its || STARTS.has(item.name)))) calls.add(item.callId);
          follow(e);
        } else {
          read++;
          if (item.type === 'subagent' && item.status !== 'started') follow(e);
        }
      }
    }
    if (read >= LATER_ROWS) w.notes.push('Later turns of it may be missing here: they lie too far behind. Open the chat to see them.');
  }

  /* ---------- steps ---------- */

  private put(step: TrailStep): void {
    this.steps.set(step.id, step);
  }

  // One chat at work on one order, with its agents and all it asked for.
  private *part(step: TrailStep, start: TranscriptEvent, order: Message | null, answer: Message | null, depth: number, none = false): Work<void> {
    const chat = this.src.chat(step.chatId);
    const w = yield* this.follow(start, order, answer?.at ?? null, none);
    this.seen.push({ chatId: step.chatId, ranges: w.ranges });
    const own = w.rows.findLast(works);
    if (own) this.facts.did(step.chatId, ms(own.at));
    for (const e of w.rows) if ((e.item.type === 'user_text' && !e.item.within) || e.item.type === 'turn_end') this.facts.turn(step.chatId, e.seq);
    const again = yield* this.again(w, start, !!answer);
    const { rows, reached } = again ?? w.tail ?? w; // that tell how it ended
    const last = this.lastOwn(rows);
    const outside = this.outside(start) !== null;
    const moved = !!last && this.outside(last) !== null && !chat?.found && !chat?.openElsewhere; // the chat goes on here, not this order
    const how = last && this.ending(last, rows);
    // Outside, a chat whose turn is over counts as working while any agent does, also one of another order.
    const others = !!how?.over && this.outside(last!) !== null && !!chat?.agents?.some((a) => a.state === 'working') && !chat.agents.some((a) => a.state === 'working' && w.agents.has(a.callId));
    const here = reached && chat && !chat.removedAt && !moved && !others ? chat : undefined;
    const asks = !!here && (!!BUSY[here.state] || (rests(here) && !how?.cut)) && asksUser(here, start.at);
    const busy = here && (!answer || w.woken) ? (asks && BUSY[here.state] ? 'waiting' : BUSY[here.state]) : undefined; // one that rests has ended, and its answer is there
    // A move or a copy may come days behind it, and so may an error of a CLI at rest, or a command of the user.
    let ended = false;
    const end = rows.reduce((max, e) => {
      if (e.item.type === 'turn_end' || works(e)) ended = e.item.type === 'turn_end';
      return e.at > max && (e.item.type !== 'note' || cutOf(e.item.text)) && !(ended && (e.item.type === 'error' || e.item.type.startsWith('shell'))) ? e.at : max;
    }, start.at);
    step.at = start.at;
    const read = w.ranges.at(-1)?.[1] ?? start.seq - 1;
    step.rows = { chatId: step.chatId, ranges: w.tail && w.tail.to > read ? [...w.ranges, [read + 1, w.tail.to]] : w.ranges, ...(order ? { messageId: order.id } : {}) };
    step.state = busy ?? (how?.cut ? (how.cut === 'error' ? 'failed' : 'stopped') : answer || how?.over ? 'done' : 'stopped');
    step.ms = busy ? null : Math.max(0, ms(answer?.at ?? end) - ms(start.at));
    if (busy && chat?.step?.text && (!asks || chat.step.text === WAITS_FOR_USER)) step.now = chat.step.text; // else it is what it would do
    if (w.tokens) step.tokens = w.tokens;
    if (outside) step.fromFile = true;
    for (const n of w.notes) note(step, n);
    if (w.notes.length) step.more = this.facts.partial = true;
    if (step.state === 'failed') tag(step, 'problem');
    if (!busy && how?.cut) {
      note(step, CUT_WORDS[how.cut]);
      if (!wantedCut(rows, last!, how.cut)) {
        tag(step, 'problem');
        this.facts.wasCut(step.id);
      }
    } else if (step.state === 'stopped') note(step, 'The app did not see it end.');
    if (again) {
      const { seq, at, item } = again.line;
      const next = this.messageOf(again.line);
      const text = next ? gist(next) : item.type === 'user_text' ? item.text : '';
      note(step, `It was cut before the chat did anything for it. The chat went on with it together with the next message: "${line(text, 80)}". What it did stands there.`);
      this.leaf({ seq, at, owner: step.id, callId: '' }, 'said', text, { by: item.type === 'user_text' ? item.from : 'app', rows: { chatId: step.chatId, ranges: [[seq, seq]], ...(item.type === 'user_text' && item.messageId ? { messageId: item.messageId } : {}) } });
    }
    const cutLine = again ? undefined : w.rows.findLast((e) => e !== last && e.item.type === 'turn_end' && !!e.item.cut && e.item.cut !== 'limit');
    const before = cutLine?.item;
    if (before?.type === 'turn_end' && (busy || !how?.cut)) {
      note(step, `${CUT_BEFORE} ${CUT_WORDS[before.cut!]}`);
      if (!wantedCut(w.rows, cutLine!, before.cut!)) tag(step, 'problem');
    }
    // The request or the question that stands in its lines tells it, else this.
    const tell = () => {
      if (!asks || this.asking.has(step.id)) return;
      const said = chatSays(here);
      tag(step, 'decision');
      this.facts.decide({ kind: 'waiting', text: here.openRequests?.[0]?.question ?? (said?.kind === 'asks' ? said.text : 'It asks you something.'), chatId: step.chatId, at: here.step?.since || end, step: step.id });
    };
    if (!w.rows.length) return tell();
    const live = busy !== undefined && !w.tail; // what has no end in lines that are not all read can have one behind them
    const { calls, agents } = yield* this.digest(step, w, live, chat);
    tell();
    yield* this.messages(step, start, w, calls, agents, depth);
    const mine = calls.filter((c) => c.owner);
    for (const c of mine) {
      if (c.kind !== 'message' || !c.end || (c.told && !c.end.ok)) continue;
      const like = `t ${step.chatId} ${c.name} ${String(toolArgs(c.input).chat)}`;
      this.facts.try({ key: `${like} ${JSON.stringify(c.input)}`, like, other: 'A later one arrived', ms: c.end.ms, ok: c.end.ok, kind: 'tool', text: describeTool(c.name, c.input), why: line(c.end.text), chatId: step.chatId, step: stepId(step.chatId, c.seq) });
      if (c.end.ok) continue;
      const refused = REFUSED.test(c.end.text);
      this.leaf(c, refused ? 'refused' : 'tool', describeTool(c.name, c.input), { state: 'failed', tags: refused ? ['decision', 'problem'] : ['problem'], notes: [line(c.end.text)] });
    }
    yield;
    this.leaves(mine, live, asks); // the ones that no other step tells of
    yield;
  }

  // How a turn ended whose last line this is.
  private ending(last: TranscriptEvent, rows: readonly TranscriptEvent[]): { over: boolean; cut: TurnCut | null } {
    const { item } = last;
    if (item.type === 'turn_end') {
      if (item.cut) return { over: true, cut: item.cut };
      // Before 35 only the line in front of it said so.
      const before = rows[rows.lastIndexOf(last) - 1]?.item;
      return { over: true, cut: before?.type === 'error' ? 'error' : before?.type === 'note' ? cutOf(before.text) : null };
    }
    if (item.type === 'error') return { over: true, cut: 'error' };
    if (item.type === 'note') return { over: true, cut: cutOf(item.text) };
    // What a CLI without a screen goes on with by itself has no end. Its last word is one.
    const alone = item.type === 'assistant_text' && rows.findLast((e) => e.item.type === 'turn_end' || e.item.type === 'user_text')?.item.type === 'turn_end';
    return { over: alone || (this.outside(last) !== null && this.over([last])), cut: null };
  }

  // What the chat sent for this order. Each message belongs to the call that sent it, when there is one: an agent can send
  // one while its chat is at the next order.
  private *messages(step: TrailStep, start: TranscriptEvent, w: Walk, calls: Call[], agents: Agent[], depth: number): Work<void> {
    const last = w.times.reduce((max, [, b]) => (b > max ? b : max), start.at);
    const sent = this.src.sentBy(step.chatId, start.at, w.reached ? null : last, MAX_SENT + 1);
    // In the millisecond in which one order ended and the next began, only the call tells.
    const before = this.src.rows(step.chatId, start.seq - 1, start.seq - 1, 1)[0];
    const behind = w.reached ? [] : this.src.rows(step.chatId, w.ranges.at(-1)![1] + 1, Infinity, PAGE);
    const theirs = (m: Message) => (m.at === start.at && !!before && before.at >= m.at) || behind.some(({ at, item }) => at === m.at && item.type === 'tool_call' && sends(m, item.name) && saysSame(JSON.stringify(item.input ?? ''), m));
    const senders = calls.filter((c) => c.kind === 'message');
    const commands = calls.filter((c) => c.kind === 'command' || c.kind === 'commit');
    let mine = 0;
    for (const m of sent) {
      yield;
      const exact = isRun(m) ? commands.filter((c) => near(c, m) && RUNS_CLI.test(ranIn(c.name, c.input))) : senders.filter((c) => !c.told && near(c, m) && sends(m, c.name) && saysSame((c.words ??= JSON.stringify(c.input ?? '')), m));
      const own = exact.filter((c) => c.owner);
      const inTime = w.times.some(([a, b], i) => m.at >= a && (m.at <= b || (w.reached && i === w.times.length - 1)));
      if (!own.length && (exact.length || !inTime || theirs(m))) continue;
      if (++mine > MAX_SENT) {
        note(step, `Only the first ${MAX_SENT} messages it sent are here. Open the chat to see the others.`);
        this.facts.partial = true;
        break;
      }
      if (depth >= MAX_DEPTH) {
        step.more = this.facts.partial = true;
        note(step, NOT_FOLLOWED);
        break;
      }
      const why = own.length === exact.length ? '' : 'An agent of another order ran a command at the same time: the app does not know which of them started it.';
      yield* this.sent(m, step, own, isRun(m) ? commands : senders, agents, depth, why);
    }
  }

  // Something the chat sent. It stands under the agent that sent it, when the calls tell.
  private *sent(m: Message, step: TrailStep, exact: Call[], calls: Call[], agents: Agent[], depth: number, doubt: string): Work<void> {
    if (m.kind === 'tell' && m.status === 'failed' && m.replyTo) return; // held back: the reply said it
    let owner = step.id;
    let ran: Call | null = null; // the command that started it: one row with it
    if (isRun(m)) {
      const said = agentThatRan(m);
      const named = said ? agents.filter((a) => a.name === said) : [];
      const by = (list: Call[]) => (named.length ? list.filter((c) => named.some((a) => a.id === c.owner)) : list);
      const direct = by(exact);
      const [one, more] = direct.length ? direct : by(calls.filter((c) => c.owner && near(c, m)));
      if (one && !more) {
        owner = one.owner!;
        // What did more than start it keeps its row, and so does what only ran at the same time.
        if (!direct.length) doubt ||= 'The app does not know which command started it: it stands here by its time.';
        else if (onlyRuns(ranIn(one.name, one.input), (words) => RUNS_CLI.test(words.join(' ')))) ran = one;
      } else {
        if (named.length === 1) owner = named[0]!.id;
        doubt ||= 'The app does not know which command started it: it stands here by its time.';
      }
    } else {
      const one = exact[0] ?? calls.find((c) => c.owner && near(c, m) && sends(m, c.name));
      if (one) {
        owner = one.owner!;
        if (!one.name.endsWith('__ask_many')) one.told = true;
      }
    }
    if (!this.steps.has(owner)) owner = step.id;
    if (ran) {
      ran.told = true;
      this.facts.shownAs(stepId(step.chatId, ran.seq), `m:${m.id}`);
      this.count(ran, this.steps.get(owner)!, false, true);
    }
    if (m.kind === 'ask' || m.kind === 'tell') {
      yield* this.asked(m, owner, depth + 1, doubt);
      const s = this.steps.get(`m:${m.id}`);
      if (s && ran?.end && !ran.end.ok) {
        note(s, `The command that ran it failed: ${failLine(ran.end.text) || 'it printed nothing'}`);
        tag(s, 'problem');
      }
      return;
    }
    const kind = ({ open_chat: 'opened', new_task: 'task', interrupt: 'interrupt' } as Partial<Record<Message['kind'], TrailKind>>)[m.kind];
    if (!kind) return;
    this.put({ id: `m:${m.id}`, parentId: owner, kind, chatId: m.to === 'user' ? step.chatId : m.to, by: m.from, text: gist(m), state: 'done', at: m.at, ms: null, tags: ['decision'], ...(m.reason ? { why: m.reason } : {}), ...(m.readOutside ? { notes: [outsideSaid(m.readOutside)] } : {}), rows: { chatId: step.chatId, ranges: [], messageId: m.id } });
  }

  // A chat that was asked, told or run, and what it did for that.
  private *asked(m: Message, parentId: string | null, depth: number, doubt = ''): Work<void> {
    const id = `m:${m.id}`;
    if (this.steps.has(id)) return;
    const answer = this.src.answerTo(m.id) ?? null;
    const failed = m.status === 'failed' || m.status === 'dropped';
    const chat = this.src.chat(m.to);
    const step: TrailStep = {
      id,
      parentId,
      kind: isRun(m) ? 'started' : (m.kind as 'ask' | 'tell'),
      chatId: m.to,
      by: m.from,
      text: gist(m),
      state: failed ? 'failed' : answer || m.status === 'answered' ? 'done' : m.status === 'queued' ? 'queued' : m.kind === 'tell' ? 'done' : 'stopped',
      at: m.at,
      ms: answer ? Math.max(0, ms(answer.at) - ms(m.at)) : null,
      rows: { chatId: m.to, ranges: [], messageId: m.id },
    };
    this.put(step);
    if (m.reason) isRun(m) ? note(step, m.reason) : (step.why = m.reason);
    if (m.readOutside) note(step, outsideSaid(m.readOutside));
    if (doubt) note(step, doubt);
    if (doubt || (isRun(m) && m.reason?.startsWith('Probably '))) step.guess = true;
    const none = ++this.parts > MAX_PARTS || this.left <= 0;
    if (none) {
      step.more = this.facts.partial = true;
      this.notes.add('This order is very large: some of the chats it asked show without their steps.');
      note(step, 'Its steps are left out here.');
    }
    if (!none || (!answer && !failed)) {
      const row = m.status === 'queued' ? null : yield* this.lineOf(m, answer?.at ?? null);
      const within = row && this.seen.some((s) => s.chatId === m.to && s.ranges.some(([a, b]) => row.seq >= a && row.seq <= b));
      if (within) note(step, 'It read this in the middle of work that stands elsewhere in this trail: its steps are there.');
      else if (row && !isRun(m) && (yield* this.inTurn(row))) {
        // What it did then was for its own order first.
        note(step, 'It read this in the middle of other work: what it did stands in the trail of that.');
        step.rows!.ranges = [[row.seq, row.seq]];
        if (this.outside(row) !== null) step.fromFile = true;
      } else if (row) yield* this.part(step, row, m, answer, depth, none);
      else if (none && this.looks <= 0) {
        if (step.state === 'done') step.state = 'stopped';
        note(step, 'The app did not see it end.');
      } else if (m.status !== 'queued' && !(failed && !answer)) {
        const [first] = this.src.rows(m.to, 1, Infinity, 1);
        const older = !first || first.at > m.at || (first.item.type === 'note' && LEFT_OUT.test(first.item.text));
        note(step, !chat ? 'That chat is not in the app any more.' : older ? 'Its steps are not in the app: they are older than what was read from its session file.' : answer ? 'The app has its answer, but did not find which of its steps were for this.' : 'The app did not find which of its steps were for this.');
      }
    }
    if (failed) {
      step.state = 'failed';
      tag(step, 'problem');
      note(step, m.statusReason ?? (m.status === 'dropped' ? 'It was never read.' : 'It failed, and the app does not know why.'));
    } else if (m.kind === 'ask' && !answer && (step.state === 'done' || step.state === 'stopped')) {
      if (m.status === 'answered') note(step, 'It was answered, but the app does not have the answer any more.');
      else if (this.open(m)) {
        step.state = 'waiting';
        step.ms = null;
        note(step, 'Not answered yet.');
      } else {
        step.state = 'stopped';
        tag(step, 'problem');
        note(step, NOT_ANSWERED);
      }
    } else if (m.statusReason) note(step, m.statusReason);
  }

  // What stands in the lines of a chat: its agents, what each changed and ran, and what it asked the user.
  private *digest(step: TrailStep, w: Walk, live: boolean, chat: Chat | undefined): Work<{ calls: Call[]; agents: Agent[] }> {
    const agents: Agent[] = [];
    const byCall = new Map<string, Agent>();
    const byAgentId = new Map<string, Agent>();
    const agentOf = (callId: string, e: TranscriptEvent): Agent => {
      let a = byCall.get(callId);
      if (!a) {
        a = { ids: [callId], id: `a:${e.chatId}:${e.seq}`, by: null, seq: e.seq, last: e.seq, at: e.at, endAt: null, status: null, input: {}, name: '', kind: '', result: null, steps: 0, held: null, begun: false };
        byCall.set(callId, a);
        agents.push(a);
      }
      return a;
    };
    for (const e of w.rows) {
      const { item } = e;
      if (item.type === 'tool_call' && STARTS.has(item.name)) {
        const a = agentOf(item.callId, e);
        a.input = toolArgs(item.input);
        if (item.name === 'Workflow') a.kind = 'workflow';
        a.by = item.subagentOf;
        a.begun = true;
      } else if (item.type === 'subagent') {
        const known = item.agentId ? byAgentId.get(item.agentId) : undefined;
        if (known && !byCall.has(item.callId)) {
          known.ids.push(item.callId);
          byCall.set(item.callId, known);
        }
        const a = agentOf(item.callId, e);
        if (item.agentId) byAgentId.set(item.agentId, a);
        a.name ||= item.description;
        a.kind ||= item.kind ?? '';
        a.last = e.seq;
        if (item.status === 'progress') continue;
        a.status = item.stopped ? 'stopped' : item.status;
        a.begun ||= item.status === 'started';
        a.endAt = item.status === 'started' ? null : e.at;
      } else if (item.type === 'tool_result') {
        const a = byCall.get(item.callId);
        if (a) {
          a.result = { ok: item.ok, at: e.at };
          a.held = heldBack(item);
          a.last = Math.max(a.last, e.seq);
        }
      }
    }
    // An agent of an agent that an earlier order started belongs to that order.
    const ours = (a: Agent, n = 0): boolean => a.begun && (a.by === null || (n < 50 && byCall.has(a.by) && ours(byCall.get(a.by)!, n + 1)));
    const mine = agents.filter((a) => ours(a) && !a.held);
    for (const a of agents) if (a.held && ours(a)) this.leaf({ seq: a.seq, at: a.at, owner: step.id, callId: a.ids[0]! }, 'note', `Held back once: ${String(a.input.description ?? 'a subagent')}. ${a.held}.`, { by: 'app' });
    for (const [i, a] of mine.entries()) {
      if (++this.parts > MAX_PARTS) {
        this.notes.add('This order is very large: some of its agents are left out.');
        note(step, `${plural(mine.length - i, 'agent', 'agents')} of it are left out here. Open the chat to see them.`);
        step.more = this.facts.partial = true;
        break;
      }
      this.put(this.agentStep(a, step, live, chat, (by) => byCall.get(by)?.id, mine.filter((x) => x.by && a.ids.includes(x.by))));
      const { isolation, cwd, subagent_type: type, TypeName } = a.input;
      const kind = a.kind || type || TypeName;
      this.facts.agent(a.id, isolation || cwd ? 'away' : !kind || OWN_KINDS.has(String(kind)) ? 'home' : 'unknown');
    }

    yield;

    const calls: Call[] = [];
    const last = new Map<string, Call>();
    const byStep = new Map(mine.map((a) => [a.id, a]));
    const others: TranscriptEvent[] = [];
    for (const e of w.rows) {
      const { item } = e;
      if (item.type === 'tool_call') {
        if (STARTS.has(item.name)) continue;
        const a = item.subagentOf ? byCall.get(item.subagentOf) : undefined;
        const owner = !item.subagentOf ? step.id : a && this.steps.has(a.id) ? a.id : null;
        if (a) {
          a.steps++;
          a.last = Math.max(a.last, e.seq);
        }
        const before = last.get(item.callId);
        if (before && !before.end) continue; // the same call again
        const c: Call = { seq: e.seq, callId: item.callId, at: e.at, ms: ms(e.at), name: item.name, input: item.input, kind: callKind(item.name, item.input), owner, end: null, last: e.seq };
        last.set(item.callId, c);
        calls.push(c);
      } else if (item.type === 'tool_result') {
        const c = last.get(item.callId);
        if (!c || canceledCall(item)) continue; // that one has no end of its own
        c.end = { at: e.at, ms: ms(e.at), ok: item.ok, refused: !!item.refused, text: item.text, diffs: item.diffs ?? [] };
        c.last = e.seq;
        const a = c.owner && byStep.get(c.owner);
        if (a) a.last = Math.max(a.last, e.seq);
      } else others.push(e);
    }
    for (const a of mine) {
      const s = this.steps.get(a.id);
      if (!s) continue;
      s.rows = { chatId: step.chatId, ranges: [[a.seq, a.last]], agent: a.ids };
      if (!a.steps && s.state !== 'working' && a.kind !== 'workflow') note(s, 'The app knows only its job and how it ended: its CLI did not report its steps.');
    }
    yield;
    this.others(step, others, calls.filter((c) => c.owner), live);
    yield;
    return { calls, agents: mine };
  }

  private agentStep(a: Agent, step: TrailStep, live: boolean, chat: Chat | undefined, stepOf: (callId: string) => string | undefined, under: readonly Agent[]): TrailStep {
    // A workflow is not on the card. It works as long as one of its agents does.
    const shown = chat?.agents?.find((x) => a.ids.includes(x.callId)) ?? (a.kind === 'workflow' ? chat?.agents?.find((x) => x.state === 'working' && under.some((u) => u.ids.includes(x.callId))) : undefined);
    const word = (...from: unknown[]) => line(from.find((x): x is string => typeof x === 'string' && x.trim() !== '') ?? '');
    const background = a.status === 'started'; // its call can have its result while it works on
    const state: TrailState =
      a.status === 'done' ? 'done'
      : a.status === 'failed' || a.status === 'stopped' ? a.status
      : a.result && !a.result.ok ? 'failed'
      : a.result && !background ? 'done'
      : shown?.state === 'working' || (live && !chat?.agents && !a.result) ? 'working'
      : 'stopped';
    const endAt = a.endAt ?? (state === 'working' || state === 'stopped' ? null : (a.result?.at ?? null));
    const s: TrailStep = {
      id: a.id,
      parentId: (a.by && stepOf(a.by)) || step.id,
      kind: 'agent',
      chatId: step.chatId,
      by: step.chatId,
      name: word(a.input.description, a.input.Role, a.name, a.kind, 'Agent').slice(0, 80),
      agentKind: word(a.kind, a.input.subagent_type, a.input.TypeName),
      text: word(a.input.prompt, a.input.Prompt, a.name),
      state,
      at: a.at,
      ms: endAt ? Math.max(0, ms(endAt) - ms(a.at)) : null,
      ...(step.fromFile ? { fromFile: true } : {}),
    };
    a.name = s.name!;
    if (state === 'working' && shown?.step) s.now = shown.step;
    if (state === 'failed') tag(s, 'problem');
    if (state === 'stopped') note(s, a.status === 'stopped' ? CUT_WORDS.stopped : 'The app did not see it end.');
    return s;
  }

  // One step of what a call, or several alike, did.
  private leaf(c: Pick<Call, 'seq' | 'at' | 'owner' | 'callId'>, kind: TrailKind, text: string, x: Partial<TrailStep>): void {
    const owner = this.steps.get(c.owner ?? '');
    if (!owner) return;
    if (this.steps.size >= MAX_STEPS) {
      this.notes.add(`Only ${MAX_STEPS.toLocaleString('en')} steps of this order are listed.`);
      note(owner, 'Some of its steps are not listed here. Open the chat to see them.');
      owner.more = true;
      return;
    }
    this.put({ id: stepId(owner.chatId, c.seq), parentId: owner.id, kind, chatId: owner.chatId, by: owner.chatId, text: line(text, 200), state: 'done', at: c.at, ms: null, rows: { chatId: owner.chatId, ranges: [[c.seq, c.seq]], ...(c.callId ? { calls: [c.callId] } : {}) }, ...x });
  }

  // What the user was asked, and what the app or the CLI said.
  private others(step: TrailStep, rows: readonly TranscriptEvent[], calls: Call[], live: boolean): void {
    const at = (e: TranscriptEvent) => ({ seq: e.seq, at: e.at, owner: step.id, callId: '' });
    const chatId = step.chatId;
    const [start] = rows;
    const answers = new Map<string, TranscriptEvent>(); // what ended a request, by its id
    for (const e of rows) if (e.item.type === 'question_answered' || e.item.type === 'permission_closed') answers.set(e.item.requestId, e);
      else if (e.item.type === 'shell_end') answers.set(e.item.id, e);
    const tools = new Set(rows.flatMap(({ item }) => (item.type === 'permission_request' ? [item.tool] : [])));
    const same = new Map<string, Call[]>();
    for (const c of calls) if (tools.has(c.name)) {
      const key = `${c.name} ${JSON.stringify(c.input)}`;
      same.set(key, [...(same.get(key) ?? []), c]);
    }
    for (const e of rows) {
      const { item } = e;
      if (item.type === 'user_text' && item.from === 'user' && e !== start) this.leaf(at(e), 'said', item.text, { by: 'user', tags: ['decision'] });
      else if (e !== start && ((item.type === 'user_text' && item.from !== 'app') || (item.type === 'note' && item.text.startsWith('Message from')))) this.came.push({ e, owner: step.id, live });
      else if (item.type === 'question') {
        const a = answers.get(item.requestId);
        const text = item.questions.map((q) => q.question).join(' ') || 'A question the app could not show';
        if (!a && live) this.asking.add(step.id);
        this.facts.decide({ kind: !a && live ? 'waiting' : 'question', text, ...(a?.item.type === 'question_answered' ? { answer: a.item.text } : {}), chatId, at: e.at, step: stepId(chatId, e.seq) });
        this.leaf(at(e), 'question', text, {
          tags: ['decision'],
          state: a ? 'done' : live ? 'waiting' : 'stopped',
          ms: a ? ms(a.at) - ms(e.at) : null,
          rows: { chatId, ranges: [[e.seq, e.seq], ...(a ? [[a.seq, a.seq] as [number, number]] : [])] },
          ...(a ? {} : live ? {} : { notes: ['The app did not see an answer.'] }),
        });
      } else if (item.type === 'permission_request') {
        const c = (same.get(`${item.tool} ${JSON.stringify(item.input)}`) ?? []).filter((x) => !x.told).sort((a, b) => Math.abs(a.seq - e.seq) - Math.abs(b.seq - e.seq))[0];
        const closed = answers.get(item.requestId)?.item;
        const allow = closed?.type === 'permission_closed' ? closed.allow : undefined;
        const refused = allow === false;
        // Only the answer tells: what a command prints says nothing of it. Before 35 it was not kept; but what ran was allowed.
        const known = allow !== undefined || !!c?.end?.ok;
        // It did not run, or nobody saw that it did: this step tells of it, and no command and no check does.
        const never = c && (c.end ? neverBegan(c.end.text) : !live);
        if (c && (refused || (!known && never))) c.told = true;
        const silent = !refused && !known && !!c?.end && notAnswered(c.end.text);
        const waits = !refused && !known && live && !closed && !c?.end;
        if (waits) this.asking.add(step.id);
        if (c && waits) c.told = true;
        const night = closed?.type === 'permission_closed' && closed.by === 'night'; // no word of the user
        if (!night) this.facts.decide({ kind: refused ? 'refused' : known ? 'allowed' : waits ? 'waiting' : silent ? 'unanswered' : 'unknown', text: line(asksFor(item.tool, item.input)), chatId, at: e.at, step: stepId(chatId, e.seq) });
        this.leaf({ ...at(e), owner: c?.owner ?? step.id }, 'permission', asksFor(item.tool, item.input), {
          tags: refused ? ['decision', 'problem'] : ['decision'],
          state: refused ? 'failed' : known || night ? 'done' : waits ? 'waiting' : 'stopped',
          rows: { chatId, ranges: [[e.seq, e.seq], ...(c ? [[c.seq, c.last] as [number, number]] : [])], ...(c ? { calls: [c.callId] } : {}) },
          ...(!known && (!live || closed || c?.end) ? { notes: [night ? 'Night mode let it go on.' : silent ? NOT_ANSWERED : closed ? 'It was answered on its own screen, or its CLI took it back: the app does not know which.' : 'The app does not know the answer.'] } : {}),
        });
      } else if (item.type === 'error') this.leaf(at(e), 'error', item.text, { state: 'failed', tags: ['problem'] });
      else if (item.type === 'note' && LEFT_OUT.test(item.text)) {
        this.facts.partial = true;
        if (start?.item.type === 'user_text') note(step, 'Some of its steps are not in the app: they are older than what was read from its session file.');
      }
      else if (item.type === 'note' && (DECIDED.test(item.text) || TROUBLE.test(item.text))) {
        const tags: TrailTag[] = [...(DECIDED.test(item.text) ? (['decision'] as const) : []), ...(TROUBLE.test(item.text) && !cutByHim(item.text) ? (['problem'] as const) : [])];
        this.leaf(at(e), 'note', item.text, { by: 'app', tags });
      } else if (item.type === 'shell') {
        const end = answers.get(item.id);
        const code = end?.item.type === 'shell_end' ? end.item.exitCode : null;
        const runs = !end && this.src.chat(chatId)?.shell?.id === item.id;
        // behind: ended by somebody, it says nothing of how it would have gone.
        this.facts.command({ chatId, by: 'user', agent: null, seq: e.seq, at: e.at, text: item.command, said: script(item.command), live: runs, step: stepId(chatId, e.seq), end: end?.item.type === 'shell_end' ? { ms: ms(end.at), ok: code === 0, text: end.item.text, behind: end.item.exitCode === null } : null });
        this.leaf(at(e), 'command', script(item.command), { by: 'user', state: end ? (code === 0 ? 'done' : 'failed') : runs ? 'working' : 'stopped', ms: end ? ms(end.at) - ms(e.at) : null, tags: end && code !== 0 ? ['problem'] : [], rows: { chatId, ranges: [[e.seq, e.seq], ...(end ? [[end.seq, end.seq] as [number, number]] : [])] } });
      }
    }
  }

  // Calls that are alike are one step: all edits of a file, all runs of a command. Those that only read are counted.
  // One that was cut is no run of them: it stands apart, also when it would only have looked.
  // asks: the chat waits for the user. Then one without a result is a step of its own that says no more than that: whether it
  // runs, or is what he is asked about, the app does not know.
  private leaves(calls: readonly Call[], live: boolean, asks: boolean): void {
    const groups = new Map<string, Call[]>();
    for (const c of calls) {
      if (c.kind === 'message') {
        if (!c.name.endsWith('__need_user')) continue;
        c.told = true;
        this.leaf(c, 'note', describeTool(c.name, c.input), { tags: ['decision'] });
        continue;
      }
      if (c.kind === 'quiet' || c.told) continue;
      const chatId = this.steps.get(c.owner!)!.chatId;
      if (c.end?.refused) {
        this.facts.decide({ kind: 'refused', text: line(asksFor(c.name, c.input)), chatId, at: c.at, step: stepId(chatId, c.seq) });
        this.leaf(c, 'refused', asksFor(c.name, c.input), { by: 'user', state: 'failed', tags: ['decision', 'problem'], rows: { chatId, ranges: [[c.seq, c.last]], calls: [c.callId] } });
        continue;
      }
      if (c.end && notAnswered(c.end.text)) {
        this.facts.decide({ kind: 'unanswered', text: line(asksFor(c.name, c.input)), chatId, at: c.at, step: stepId(chatId, c.seq) });
        this.leaf(c, 'permission', asksFor(c.name, c.input), { state: 'stopped', tags: ['decision'], notes: [NOT_ANSWERED], rows: { chatId, ranges: [[c.seq, c.last]], calls: [c.callId] } });
        continue;
      }
      const cut = !c.end && !live;
      if (!c.end && (asks || (cut && isReading(c.kind)))) {
        if (cut && c.kind === 'look' && isShell(c.name)) this.count(c, this.steps.get(c.owner!)!, live);
        const kind = c.kind === 'file' || c.kind === 'commit' ? c.kind : isShell(c.name) ? 'command' : 'tool';
        this.leaf(c, kind, kind === 'file' ? editedFile(c.name, c.input) : kind === 'tool' ? describeTool(c.name, c.input) : script(bareCommand(ranIn(c.name, c.input))), { state: cut ? 'stopped' : 'waiting' });
        continue;
      }
      const alike = isReading(c.kind) ? 'reads' : c.kind === 'file' ? `f ${editedFile(c.name, c.input, c.end?.diffs)}` : c.kind === 'tool' ? `t ${c.name}` : `c ${ranIn(c.name, c.input)}`;
      const key = `${c.owner} ${cut ? 'cut ' : ''}${alike}`;
      const g = groups.get(key);
      if (g) g.push(c);
      else groups.set(key, [c]);
    }
    const many = new Map<string, number>();
    for (const g of groups.values()) {
      const first = g[0]!;
      const end = g.at(-1)!;
      const running = live && g.some((c) => !c.end);
      const took = g.some((c) => c.end) ? g.reduce((sum, c) => sum + (c.end ? Math.max(0, c.end.ms - c.ms) : 0), 0) : null;
      const all = this.steps.get(first.owner!)!;
      const bad = new Set<Call>(); // failed, also where only their output says it
      for (const c of g) if (c !== first) this.facts.shownAs(stepId(all.chatId, c.seq), stepId(all.chatId, first.seq));
      if (!isReading(first.kind) || first.kind === 'look') for (const c of g) if ((c.kind === 'look' ? isShell(c.name) : !isReading(c.kind)) && this.count(c, all, live)) bad.add(c);
      if (isReading(first.kind)) {
        const { chatId, ranges, agent } = all.rows!;
        this.leaf(first, 'reads', counted(g), { id: `r:${first.owner}`, state: running ? 'working' : 'done', rows: { chatId, ranges, ...(agent ? { agent } : {}), reads: true } });
        continue;
      }
      const n = (many.get(all.id) ?? 0) + 1;
      many.set(all.id, n);
      if (n > MAX_LEAVES) {
        all.notes = [...(all.notes ?? []).filter((x) => !x.startsWith('Only its first')), `Only its first ${MAX_LEAVES} steps are listed, ${n - MAX_LEAVES} more are not. Open the chat to see them.`];
        continue;
      }
      const kept = g.slice(-MANY_CALLS);
      const rows: TrailRows = { chatId: all.chatId, ranges: [[kept[0]!.seq, kept.reduce((max, c) => Math.max(max, c.last), 0)]], calls: kept.map((c) => c.callId) };
      const state: TrailState = running ? 'working' : !end.end ? 'stopped' : bad.has(end) ? 'failed' : 'done';
      const partly = first.kind === 'commit' && !g.some((c) => c.end?.ok) && g.some((c) => c.end) && mayHaveCommitted(ranIn(first.name, first.input));
      const change = partly || (['commit', 'file'].includes(first.kind) && g.some((c) => c.end?.ok));
      const x: Partial<TrailStep> = { state, ms: running ? null : took, rows, tags: [...(change ? (['change'] as const) : []), ...(bad.size ? (['problem'] as const) : [])], ...(g.length > 1 ? { count: g.length } : {}), ...(g.some(inBackground) ? { background: true as const } : {}) };
      const notes = [...(kept.length < g.length ? [`Only the last ${MANY_CALLS} are shown here.`] : []), ...(end.end?.ok && bad.has(end) ? ['Its output says that it failed. The command around it ended without an error.'] : []), ...(partly ? ['It failed, but a part of it may be done: a commit, merge or push came before its end.'] : [])];
      if (notes.length) x.notes = notes;
      if (first.kind === 'file') {
        const lines = linesOf(g.flatMap((c) => c.end?.diffs ?? []));
        this.leaf(first, 'file', editedFile(first.name, first.input, first.end?.diffs), { ...x, ms: null, ...(lines.added || lines.removed ? { lines } : {}) });
      } else if (first.kind === 'tool') {
        const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(first.name) ?? [];
        this.leaf(first, 'tool', tool ? `${tool} (${server})` : first.name, x);
      } else {
        const text = bareCommand(ranIn(first.name, first.input));
        this.leaf(first, first.kind === 'commit' ? 'commit' : 'command', first.kind === 'commit' ? text : script(text), x);
      }
    }
  }

  /* ---------- the summary ---------- */

  // Keeps what one call says for it. True: it failed.
  private count(c: Call, owner: TrailStep, live: boolean, own = false): boolean {
    const { chatId } = owner;
    const step = stepId(chatId, c.seq);
    const line = owner.kind !== 'agent' && ONE_BY_ONE.has(c.name) ? { line: { seq: c.seq, answer: c.end && c.last } } : {};
    if (isShell(c.name)) {
      const command = ranIn(c.name, c.input);
      const cwd = folderIn(c.name, c.input);
      return this.facts.command({
        chatId, by: chatId, agent: owner.kind === 'agent' ? owner.id : null, seq: c.seq, at: c.at, text: command, said: script(command.replace(GOES_THERE, '')), live, step, ...line, own: own || c.kind === 'look',
        ...(cwd ? { cwd } : {}),
        // A command of agy that does not say how it ended is not known to have worked.
        end: c.end && { ms: c.end.ms, ok: c.end.ok && !exitCode(c.end.text), text: c.end.text, behind: goesOn(c.name, c.input) || wentOn(c.end.text) || (c.name === 'run_command' && c.end.ok && exitCode(c.end.text) === null) },
      }).bad;
    }
    if (/^E(?:nter|xit)Worktree$/.test(c.name)) this.facts.moves(chatId, owner.kind === 'agent' ? owner.id : null, c.seq);
    if (!c.end) return false;
    const { ok, text } = c.end;
    const path = c.kind === 'file' ? editedFile(c.name, c.input, c.end.diffs) : '';
    const like = path ? `f ${plainPath(path)}` : `t ${chatId} ${c.name}`;
    // What an edit was for, another one of the same file does not say.
    this.facts.try({ key: `${like} ${JSON.stringify(c.input)}`, like, other: path ? 'The file was changed later' : 'It worked later with another input', ms: c.end.ms, ok, kind: path ? 'file' : 'tool', text: path || wants(c.name, c.input), why: failLine(text), chatId, step });
    if (path && ok) this.facts.edit(chatId, path, c.end.ms, c.end.diffs, step, line.line);
    return !ok;
  }

  // Each step behind the one it belongs to, in the order they began; what was only read comes last.
  private sorted(): TrailStep[] {
    const under = new Map<string | null, TrailStep[]>();
    for (const s of this.steps.values()) {
      const list = under.get(s.parentId);
      if (list) list.push(s);
      else under.set(s.parentId, [s]);
    }
    const out: TrailStep[] = [];
    const add = (parent: string | null) => {
      const list = under.get(parent) ?? [];
      list.sort((a, b) => Number(a.kind === 'reads') - Number(b.kind === 'reads') || ms(a.at) - ms(b.at));
      for (const s of list) {
        out.push(s);
        add(s.id);
      }
    };
    add(null);
    return out;
  }
}

const stepId = (chatId: Id, seq: number): string => `s:${chatId}:${seq}`;
const orderId = ({ chatId, row, message }: Root): string => (message && message.from !== 'user' ? `m:${message.id}` : `o:${chatId}:${row?.seq ?? message?.id ?? 0}`);

function note(step: TrailStep, text: string): void {
  if (!step.notes?.includes(text)) step.notes = [...(step.notes ?? []), text];
}
function tag(step: TrailStep, t: TrailTag): void {
  if (!step.tags?.includes(t)) step.tags = [...(step.tags ?? []), t];
}

// "12 files read, 3 searches".
function counted(calls: readonly Call[]): string {
  const of = (kind: CallKind) => calls.filter((c) => c.kind === kind);
  const files = new Set(of('read').map((c) => readOf(c.name, c.input))).size;
  const pages = new Set(of('page').map((c) => readOf(c.name, c.input))).size;
  const [searches, looks] = [of('search').length, of('look').length];
  return [files && plural(files, 'file read', 'files read'), pages && plural(pages, 'page', 'pages'), searches && plural(searches, 'search', 'searches'), looks && plural(looks, 'other look', 'other looks')].filter(Boolean).join(', ');
}

export const buildTrail = (src: TrailSource, of: TrailOf): Work<Trail> => new Builder(src).build(of);

// Only who worked on it, with the summary of all.
export function* briefly(work: Work<Trail>): Work<Trail> {
  const trail = yield* work;
  return { ...trail, steps: trail.steps.filter((s) => isOrder(s) || s.kind === 'agent') };
}

// All of it at once.
export function finish<T>(work: Generator<undefined, T>): T {
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

/* ---------- one step in full ---------- */

// Long texts are cut to `max`; true: one was.
function shorten(value: unknown, max: number, cut: () => void): unknown {
  if (typeof value === 'string') {
    if (value.length <= max) return value;
    cut();
    return `${value.slice(0, max)}\n… cut here`;
  }
  if (Array.isArray(value)) return value.map((x) => shorten(x, max, cut));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, shorten(x, max, cut)]));
  return value;
}
const DIFF_LINES = 400; // of one call
function shortDiffs(diffs: readonly FileDiff[], lines: number, cut: () => void): FileDiff[] {
  return diffs.map((d) => {
    const hunks = d.hunks.flatMap((h) => {
      const kept = h.lines.slice(0, Math.max(0, lines));
      if (kept.length < h.lines.length) cut();
      lines -= kept.length;
      return kept.length ? [{ ...h, lines: kept }] : [];
    });
    return hunks.length < d.hunks.length || hunks.some((h, i) => h.lines.length < d.hunks[i]!.lines.length) ? { ...d, hunks, truncated: true } : d;
  });
}

export function* trailDetail(src: TrailSource, rows: TrailRows, whole = false): Work<TrailDetail> {
  const message = rows.messageId ? src.message(rows.messageId) : undefined;
  const out: TrailDetail = { order: message ? { text: message.text, ...(message.images ? { images: message.images } : {}) } : null, events: [], answer: message ? (src.answerTo(message.id)?.text ?? null) : null, hidden: 0, cut: false };
  const short = () => void (out.cut = true);
  let room = whole ? WHOLE_BYTES : DETAIL_BYTES;
  const add = (e: TranscriptEvent) => {
    let { item } = e;
    // As if the chat itself had made the call: the window would put an agent's call under the call that started it.
    if (item.type === 'tool_call') item = { ...item, subagentOf: null, input: shorten(item.input, whole ? Infinity : DETAIL_TEXT, short) };
    else if (item.type === 'tool_result') item = { ...item, text: rows.reads ? '' : (shorten(item.text, whole ? Infinity : DETAIL_TEXT, short) as string), ...(item.diffs ? { diffs: whole ? item.diffs : shortDiffs(item.diffs, DIFF_LINES, short) } : {}) };
    room -= JSON.stringify(item).length + 100;
    if (room >= 0) out.events.push({ ...e, item });
    else short();
  };
  const wanted = rows.calls && new Set(rows.calls);
  const agent = rows.agent && new Set(rows.agent);
  const agents = new Set<string>(); // calls that started one: each has its own step
  const calls = new Set<string>();
  let said: string[] = [];
  let first = true;
  const one = (e: TranscriptEvent) => {
    const { item } = e;
    if (wanted) {
      if (item.type === 'tool_call' || item.type === 'tool_result' ? wanted.has(item.callId) : ['permission_request', 'permission_closed'].includes(item.type)) add(e);
      return;
    }
    switch (item.type) {
      case 'tool_call':
        if (agent?.has(item.callId)) {
          const i = toolArgs(item.input);
          const job = i.prompt ?? i.Prompt;
          if (typeof job === 'string') out.order = { text: job };
        } else if (STARTS.has(item.name)) agents.add(item.callId);
        else if (agent ? item.subagentOf && agent.has(item.subagentOf) : !item.subagentOf) {
          said = [];
          if (rows.reads && !isReading(callKind(item.name, item.input))) break;
          calls.add(item.callId);
          add(e);
        }
        break;
      case 'tool_result':
        if (calls.has(item.callId)) add(e);
        else if (agent?.has(item.callId) && out.answer === null && isAnswer(item.text)) out.answer = item.text;
        break;
      case 'subagent':
        if (agent?.has(item.callId) && item.status === 'done' && item.text && isAnswer(item.text)) out.answer = item.text;
        break;
      case 'user_text':
        if (agent) break;
        if (!out.order) out.order = { text: item.text, ...(item.images ? { images: item.images } : {}) };
        else if (item.from === 'user' && !first && !rows.reads) add(e);
        said = [];
        break;
      case 'assistant_text':
        if (!agent) said.push(item.text);
        break;
      case 'thinking':
      case 'turn_end':
      case 'permission_about':
      case 'permission_closed':
        break;
      default:
        if (!agent && !rows.reads) add(e);
    }
    first = false;
  };
  let read = 0;
  for (const [from, to] of rows.ranges) {
    let at = from;
    while (at <= to && read < DETAIL_ROWS && room >= 0) {
      const page = src.full(rows.chatId, at, to, Math.min(PAGE, DETAIL_ROWS - read));
      yield;
      if (!page.length) break;
      for (const e of page) {
        one(e);
        if (room < 0) break;
        at = e.seq + 1;
        read++;
      }
    }
    if (read >= DETAIL_ROWS || room < 0) out.hidden += Math.max(0, to - at + 1);
  }
  // Its last words stand at the end of what was left out.
  if (out.hidden && !wanted && !agent) {
    said = [];
    const [from, to] = rows.ranges.at(-1)!;
    for (let at = Math.max(from, to - 2 * PAGE); at <= to; ) {
      const page = src.full(rows.chatId, at, to, PAGE);
      yield;
      if (!page.length) break;
      for (const { item } of page) {
        if (item.type === 'assistant_text') said.push(item.text);
        else if (item.type === 'user_text' || (item.type === 'tool_call' && !item.subagentOf)) said = [];
      }
      at = page.at(-1)!.seq + 1;
    }
  }
  if (!agent && !wanted && out.answer === null && said.length && (!message || message.from === 'user' || message.kind === 'tell')) out.answer = said.join('\n\n');
  if (wanted) out.order = out.answer = null;
  if (out.order) out.order.text = shorten(out.order.text, TEXT_BYTES, short) as string;
  out.answer = shorten(out.answer, TEXT_BYTES, short) as string | null;
  return out;
}
