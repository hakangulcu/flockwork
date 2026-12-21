// The trail of an order: one message of the user to a chat and all that came of it, as a tree. Built each time from what is
// stored already: the chats' transcripts, the messages between them and their agents. No model call and nothing kept.
// Pure: it reads through a TrailSource, of the store in the engine (engine/trail.ts) and of the sample events in the demo.
// - An order lasts until its turn ends, and goes on with the turns that its own asks and agents wake later. What a chat did
//   for others in between is left out.
// - A message is not told which tool call sent it. It is matched to one by its text, or, for a chat that a command started,
//   by the time; where more than one fits, the step says so.
import type { Chat, FileDiff, Id, IsoTime, Message, Trail, TrailDetail, TrailKind, TrailOf, TrailRows, TrailState, TrailStep, TrailTag, TranscriptEvent, TranscriptItem } from './protocol.js';
import { describeTool, toolArgs } from './describe.js';

export interface TrailSource {
  chat(id: Id): Chat | undefined; // also one that is not in the app any more
  message(id: Id): Message | undefined;
  answerTo(id: Id): Message | undefined;
  // What a chat sent between two times, oldest first; of too many the newest, with `newest`.
  sentBy(chatId: Id, from: IsoTime | null, to: IsoTime | null, limit: number, newest?: boolean): Message[];
  rows(chatId: Id, from: number, to: number, limit: number): TranscriptEvent[]; // of its transcript
  // Where turns begin and end: the lines of type user_text and turn_end.
  marks(chatId: Id, from: number, limit: number): TranscriptEvent[];
  markBefore(chatId: Id, seq: number): TranscriptEvent | undefined; // the last one up to this line
  // The last of them at this time, as a line's number; the first line when there is none; 0: the chat had no line yet. The
  // times of other lines go back where the app took up a chat outside: what its agents did before comes behind the rest.
  seqAt(chatId: Id, at: IsoTime): number;
}

const PAGE = 1_000;
const MAX_ROWS = 20_000; // of one trail
const MAX_PARTS = 500; // chats' turns and agents
const MAX_LEAVES = 400; // steps of one chat or agent
const MAX_DEPTH = 12;
const MAX_SENT = 500;
const LATER_ROWS = 3_000; // behind the next order: what agents of this one still did
const LATER_MARKS = 300; // and the answers that came to it
const DETAIL_ROWS = 4_000;
const DETAIL_TEXT = 4_000; // of one output
const NEAR_MS = 2_000;
const BACK = 60; // lines that tell whether a turn was over

const STARTS = new Set(['Agent', 'Task', 'invoke_subagent']);
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);
const READS = /^Read$|^(?:view|read)_(?!url)/;
const SEARCHES = /^(?:Grep|Glob|LS)$|^(?:grep|find|list|search|glob|codebase)_(?!web)/;
const PAGES = /^Web(?:Fetch|Search)$|^(?:read_url|search_web)/;
const ONLY_LOOKS = /^(?:get|list|read|search|find|query|fetch|describe)(?:_|$)/i; // tools of other servers
const QUIET = /^(?:ToolSearch|Todo\w*|Task[A-Z]\w*|AskUserQuestion|ask_question|SubagentHandback|SendMessage|send_message|E(?:nter|xit)PlanMode|Skill|BashOutput|KillShell|command_status|task_boundary|notify_user|\w*__update_plan)$/;
const APP_TOOL = /__(ask|ask_many|tell|open_chat|new_task|interrupt|need_user|list_chats)$/;
const LOOK_COMMANDS = new Set(['cat', 'cd', 'cut', 'date', 'diff', 'du', 'echo', 'file', 'find', 'grep', 'head', 'jq', 'less', 'ls', 'nl', 'pwd', 'rg', 'sed', 'sort', 'stat', 'tail', 'test', 'tr', 'tree', 'true', 'uniq', 'wc', 'which']);
const LOOK_GIT = /^git(?: -C \S+)? (?:status|log|diff|show|blame|grep|ls-files|rev-parse|branch(?: -[avr]+| --\S+)*$|remote -v|fetch)/;
const GOES_THERE = /^(?:cd\s+(?:"[^"]*"|\S+?)\s*(?:;|&&|\n)\s*)+/; // where a command runs: the step in full says it
const COMMITS = /\bgit\b[^|;&\n]*\s(?:commit|merge|push|rebase|cherry-pick|revert|am)(?![-\w])|\bgh pr (?:create|merge)\b/;
const RUNS_CLI = /(?:^|[\s/;&|("'])(?:claude|agy)(?:\s|$)/;
const REFUSED = /\buser (?:refused|doesn't want|does not want|rejected|declined|denied)|\bpermission\b.{0,80}\b(?:denied|refused|not granted)|\bdenied by\b|^Refused\b|^Not sent\b/i;
const CUT = /^(?:Interrupted|".*" interrupted this turn|You ended it|The turn was)/;
const DECIDED = /^(?:Moved from|Started (?:a )?fresh|You )/;
const TROUBLE = /interrupted|could not|limit|\bcut\b|quit|crash|refused|stopped|no sign|ended before/i;
const TICKET = /\[Answer to your ask, ticket ([\w-]+)\]/;
const ABOUT_ASK = /\[Reply to your message\]|^\[From the app\]|^Your ask to "/;
const LEFT_OUT = /^Earlier messages from this outside chat were left out/;
const BUSY: Partial<Record<Chat['state'], TrailState>> = { starting: 'working', working: 'working', needs_permission: 'waiting', asked_you: 'waiting', waiting_for_chat: 'waiting', account_limit: 'waiting' };

export type CallKind = 'file' | 'command' | 'commit' | 'read' | 'search' | 'page' | 'look' | 'agent' | 'message' | 'quiet' | 'tool';

const commandOf = (input: unknown): string => {
  const i = toolArgs(input);
  const c = i.command ?? i.CommandLine;
  return typeof c === 'string' ? c.trim() : '';
};

function onlyLooks(command: string): boolean {
  if (/>(?!\s*(?:&\d|\/dev\/null))|\$\(|`|\s-(?:delete|exec|i)\b/.test(command)) return false;
  const parts = command.split(/&&|\|\||[;|\n]/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => LOOK_COMMANDS.has(p.split(/\s/)[0]!) || LOOK_GIT.test(p));
}

// What a call wants, in one line: a command as it is.
const wants = (name: string, input: unknown): string => commandOf(input) || describeTool(name, input);

// What a tool call is for a trail: a change, a command, or one of the many that only read and are counted.
export function callKind(name: string, input: unknown): CallKind {
  if (STARTS.has(name)) return 'agent';
  if (EDITS.has(name)) return 'file';
  if (name === 'Bash' || name === 'run_command') {
    const command = commandOf(input);
    return onlyLooks(command) ? 'look' : COMMITS.test(command) ? 'commit' : 'command';
  }
  if (APP_TOOL.test(name)) return 'message';
  if (QUIET.test(name)) return 'quiet';
  if (PAGES.test(name)) return 'page';
  if (READS.test(name)) return 'read';
  if (SEARCHES.test(name)) return 'search';
  return name.includes('__') && ONLY_LOOKS.test(name.split('__').at(-1)!) ? 'look' : 'tool';
}

export const isReading = (kind: CallKind): boolean => ['read', 'search', 'page', 'look'].includes(kind);

// The file, page or pattern that a reading call names.
export function readOf(name: string, input: unknown): string {
  const i = toolArgs(input);
  for (const k of ['file_path', 'AbsolutePath', 'url', 'Url', 'command', 'CommandLine', 'pattern', 'query', 'Query', 'Pattern', 'path', 'DirectoryPath']) if (typeof i[k] === 'string' && i[k]) return i[k];
  return name;
}

export function editedFile(input: unknown, diffs: readonly FileDiff[] = []): string {
  const i = toolArgs(input);
  const path = i.file_path ?? i.TargetFile ?? i.notebook_path ?? diffs[0]?.path;
  return typeof path === 'string' && path ? path : 'a file';
}

const ms = (at: IsoTime): number => Date.parse(at);
const line = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 300);
const gist = (m: Message): string => line(m.summary || m.text);
const isRun = (m: Message): boolean => m.id.startsWith('run-');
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
  return item.type === 'note' ? CUT.test(item.text) : !['shell', 'shell_end', 'permission_closed', 'subagent'].includes(item.type);
}
function lastOwn(rows: readonly TranscriptEvent[]): TranscriptEvent | undefined {
  const inner = new Set<string>();
  return rows.filter((e) => ownLine(e, inner)).reduce<TranscriptEvent | undefined>((last, e) => (last && last.at > e.at ? last : e), undefined);
}

// An order that starts a trail: the line it stands in, or, when the app has none, its message.
interface Root {
  chatId: Id;
  row: TranscriptEvent | null;
  message: Message | null; // the order came from a chat, and what that chat did it for is not known
}

// The lines of one chat for one order.
interface Walk {
  rows: TranscriptEvent[];
  ranges: [number, number][];
  times: [IsoTime, IsoTime][];
  tokens: { input: number; output: number } | null;
  open: boolean; // its last turn has no end
  reached: boolean; // nothing came behind it: the chat may be at it still
}

interface Call {
  seq: number;
  callId: string;
  at: IsoTime;
  name: string;
  input: unknown;
  kind: CallKind;
  owner: string; // the step it belongs to
  end: { at: IsoTime; ok: boolean; text: string; diffs: FileDiff[] } | null;
  last: number; // the line of its result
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
  status: 'started' | 'done' | 'failed' | null;
  input: Record<string, unknown>;
  name: string;
  kind: string;
  result: { ok: boolean; at: IsoTime } | null;
  steps: number;
  begun: boolean; // its start is among the lines: one that only ends here worked for an earlier order
}

class Builder {
  readonly steps = new Map<string, TrailStep>();
  readonly notes = new Set<string>();
  private left = MAX_ROWS;
  private parts = 0;
  private readonly seen: { chatId: Id; ranges: [number, number][] }[] = [];

  constructor(private readonly src: TrailSource) {}

  /* ---------- which order ---------- */

  // The first line of the order that this line belongs to: up to where its turn began. The user's word counts before that
  // of a chat which came in the same turn.
  private orderAt(chatId: Id, seq: number): TranscriptEvent | null {
    let found: TranscriptEvent | null = null;
    for (let at = seq, n = 0; n < LATER_MARKS; n++) {
      const mark = this.src.markBefore(chatId, at);
      if (!mark) break;
      at = mark.seq - 1;
      if (mark.item.type === 'turn_end') {
        // A turn that only the app or an agent woke goes on with the one before it.
        if (found && !(found.item.type === 'user_text' && found.item.from === 'app')) return found;
        found = null;
        continue;
      }
      if (mark.item.type !== 'user_text') continue;
      if (found && this.over(this.src.rows(chatId, found.seq - BACK, found.seq - 1, BACK), found)) return found;
      if (!found || mark.item.from === 'user' || (found.item.type === 'user_text' && found.item.from !== 'user')) found = mark;
    }
    // Of a long turn outside the app only the last lines were read: then the order itself is missing.
    return found ?? this.src.rows(chatId, 1, seq, 1)[0] ?? null;
  }

  // Was the turn over behind these lines, before the next one? Outside the app no line says it: then its last word does. A
  // turn that was cut there ends where the chat goes on in the app.
  private over(rows: readonly TranscriptEvent[], next?: TranscriptEvent): boolean {
    const last = lastOwn(rows);
    const until = next && this.src.chat(next.chatId)?.outsideUntil;
    if (last && until && last.at < until && next.at >= until) return true;
    return !!last && ['assistant_text', 'turn_end', 'note', 'error'].includes(last.item.type);
  }

  // The ask or tell that this line brought.
  private messageOf(row: TranscriptEvent): Message | undefined {
    const { item } = row;
    if (item.type !== 'user_text') return undefined;
    const run = this.src.message(`run-${row.chatId}-${row.seq}`);
    if (run || item.from === 'user' || item.from === 'app') return run;
    return this.src.sentBy(item.from, null, row.at, 100, true).findLast((m) => m.to === row.chatId && (m.kind === 'ask' || m.kind === 'tell') && holds(item.text, m.text));
  }

  // Goes up from a line to the order of the user it was done for. `on`: the step of the message it went up through first.
  private up(chatId: Id, seq: number): { root: Root; on: string | null } {
    let on: string | null = null;
    let below: Message | null = null;
    const been = new Set<Id>();
    for (let n = 0; n < 2 * MAX_DEPTH; n++) {
      const row = seq > 0 ? this.orderAt(chatId, seq) : null;
      if (!row) return { root: { chatId: below?.to ?? chatId, row: null, message: below }, on };
      const ticket = row.item.type === 'user_text' && TICKET.exec(row.item.text)?.[1];
      const ask = ticket && this.src.sentBy(chatId, null, row.at, MAX_SENT, true).find((m) => m.id.startsWith(ticket));
      if (ask && !been.has(ask.id)) {
        been.add(ask.id);
        seq = this.src.seqAt(chatId, ask.at);
        continue;
      }
      const m = this.messageOf(row);
      if (!m || been.has(m.id)) return { root: { chatId, row, message: null }, on };
      been.add(m.id);
      on ??= `m:${m.id}`;
      below = m;
      chatId = m.from;
      seq = this.src.seqAt(m.from, m.at);
    }
    return { root: { chatId: below?.to ?? chatId, row: null, message: below }, on };
  }

  build(of: TrailOf): Trail {
    let root: Root;
    let on: string | null = null;
    let asked: Message | null = null;
    if ('messageId' in of) {
      let m = this.src.message(of.messageId);
      if (m?.kind === 'answer' && m.replyTo) m = this.src.message(m.replyTo) ?? m;
      if (!m) throw new Error('That message is not in the app any more.');
      if (m.from === 'user' || m.from === 'app') {
        const row = m.from === 'user' ? this.lineOf(m, null) : null;
        if (row || m.from === 'app') ({ root, on } = this.up(m.to, row?.seq ?? this.src.seqAt(m.to, m.at)));
        else root = { chatId: m.to, row: null, message: m }; // not read yet
      } else {
        root = this.up(m.from, this.src.seqAt(m.from, m.at)).root;
        on = `m:${m.id}`;
        asked = m;
      }
    } else {
      if (!this.src.chat(of.chatId)) throw new Error('That chat is not in the app any more.');
      ({ root, on } = this.up(of.chatId, of.seq ?? Infinity));
      const m = on ? this.src.message(on.slice(2)) : undefined;
      asked = m ?? null;
    }
    this.root(root);
    // What came between the two is not known: then the part that was asked for stands alone.
    if (on && !this.steps.has(on) && asked && (asked.kind === 'ask' || asked.kind === 'tell')) {
      this.steps.clear();
      this.seen.length = 0;
      this.left = MAX_ROWS;
      this.parts = 0;
      this.root({ chatId: asked.to, row: null, message: asked });
    }
    const steps = this.sorted();
    const first = steps[0]!;
    return { steps, at: on && this.steps.has(on) ? on : first.id, live: steps.some((s) => ['queued', 'working', 'waiting'].includes(s.state)), notes: [...this.notes] };
  }

  private root({ chatId, row, message }: Root): void {
    if (message && message.from !== 'user') {
      const by = this.src.chat(message.from)?.name;
      this.notes.add(`What ${by ? `"${by}"` : 'the chat that asked'} did this for is not known: the app has no lines of it from then.`);
      return this.asked(message, null, 0);
    }
    const item = row?.item.type === 'user_text' ? row.item : null;
    const step: TrailStep = {
      id: `o:${chatId}:${row?.seq ?? message?.id ?? 0}`,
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
    if (row) this.part(step, row, null, null, 0);
    else if (!message) step.notes = ['The app has no order in this chat yet.'];
  }

  /* ---------- the lines of one chat for one order ---------- */

  // The line in which a chat got this message, the last one before its answer: a chat that leaves a question gets it again.
  private lineOf(m: Message, before: IsoTime | null): TranscriptEvent | null {
    if (isRun(m)) {
      const seq = Number(m.id.slice(m.id.lastIndexOf('-') + 1));
      return this.src.rows(m.to, seq, seq, 1)[0] ?? null;
    }
    const since = new Date(ms(m.at) - NEAR_MS).toISOString();
    const near = Math.max(1, this.src.seqAt(m.to, since));
    const hits = this.src
      .marks(m.to, near, LATER_MARKS)
      .filter((e) => e.at >= since && (!before || e.at <= before) && e.item.type === 'user_text' && (e.item.from === m.from || (!!m.byApp && e.item.from === 'app')) && holds(e.item.text, m.text));
    const hit = before ? hits.at(-1) : hits[0];
    // Between two chats in terminals the app writes it as a note.
    return hit ?? this.src.rows(m.to, near, Infinity, LATER_ROWS).find((e) => e.at >= since && e.item.type === 'note' && e.item.text.startsWith('Message from') && holds(e.item.text, m.text)) ?? null;
  }

  private follow(start: TranscriptEvent, order: Message | null, until: IsoTime | null): Walk {
    const { chatId } = start;
    const w: Walk = { rows: [], ranges: [], times: [], tokens: null, open: true, reached: false };
    const sent = this.src.sentBy(chatId, start.at, null, MAX_SENT).filter((m) => m.kind === 'ask' || m.kind === 'tell');
    const mine = () => sent.filter((m) => w.times.some(([a, b], i) => m.at >= a && (i === w.times.length - 1 || m.at <= b)));
    const before = this.src.rows(chatId, start.seq - BACK, start.seq - 1, BACK);
    const inner = new Set<string>(); // the calls of agents: they go on behind the turn
    let whole = !before.length || this.over(before); // a turn that began for another order is not counted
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
      if (e.item.type === 'turn_end') {
        w.open = false;
        if (whole && (e.item.inputTokens !== null || e.item.outputTokens !== null)) {
          w.tokens = { input: (w.tokens?.input ?? 0) + (e.item.inputTokens ?? 0), output: (w.tokens?.output ?? 0) + (e.item.outputTokens ?? 0) };
        }
        whole = true;
      } else if (ownLine(e, inner)) w.open = e.item.type !== 'note';
    };

    let next = 0; // where another order begins
    walk: for (let at = start.seq; ; ) {
      const page = this.src.rows(chatId, at, Infinity, PAGE);
      for (const e of page) {
        const { item } = e;
        if (item.type === 'user_text' && e.seq > start.seq && (!w.open || this.over(w.rows.slice(-BACK), e)) && !this.goesOn(item, mine(), order)) {
          next = e.seq;
          break walk;
        }
        if (until && e.at > until && !(item.type === 'turn_end' && ms(e.at) - ms(until) < NEAR_MS)) {
          next = e.seq;
          w.open = false;
          break walk;
        }
        if (this.left <= 0) {
          this.notes.add(`Only the first ${MAX_ROWS.toLocaleString('en')} lines are read. Open the chat to see the rest.`);
          break walk;
        }
        if (!w.open && item.type.startsWith('shell')) continue; // the user's own, between two orders
        take(e);
      }
      if (page.length < PAGE) {
        w.reached = true;
        break;
      }
      at = page.at(-1)!.seq + 1;
    }
    if (next) this.later(w, chatId, next, until, mine, take);
    return w;
  }

  // Is this what the order itself brought: the answer to one of its asks, or a word of the app?
  private goesOn(item: Extract<TranscriptItem, { type: 'user_text' }>, sent: readonly Message[], order: Message | null): boolean {
    if (item.from === 'user') return false;
    const ticket = TICKET.exec(item.text)?.[1];
    if (ticket) return sent.some((m) => m.id.startsWith(ticket));
    if (item.from === 'app') return true;
    if (ABOUT_ASK.test(item.text)) return sent.some((m) => m.to === item.from);
    return !!order && item.from === order.from && holds(item.text, order.text);
  }

  // Behind the next order: what agents of this one still did, and the turns that began with an answer to its asks.
  private later(w: Walk, chatId: Id, next: number, until: IsoTime | null, mine: () => Message[], take: (e: TranscriptEvent) => void): void {
    const agents = new Set<string>();
    const calls = new Set<string>();
    const behind = new Set<string>(); // these go on when their call has its result
    for (const { item } of w.rows) {
      if (item.type === 'tool_call' && STARTS.has(item.name)) agents.add(item.callId);
      else if (item.type === 'subagent' && item.status === 'started') {
        agents.add(item.callId);
        behind.add(item.callId);
      } else if ((item.type === 'subagent' && item.status !== 'progress') || (item.type === 'tool_result' && !behind.has(item.callId))) agents.delete(item.callId);
    }
    const { open } = w;
    if (agents.size) {
      for (const e of this.src.rows(chatId, next, Infinity, LATER_ROWS)) {
        const { item } = e;
        if (item.type === 'tool_call' && item.subagentOf && agents.has(item.subagentOf)) (STARTS.has(item.name) ? agents : calls).add(item.callId);
        else if (!((item.type === 'tool_result' || item.type === 'subagent') && (agents.has(item.callId) || calls.has(item.callId)))) continue;
        if (this.left > 0) take(e);
      }
    }
    const waits = mine().filter((m) => !isRun(m));
    if (waits.length && !until) {
      const marks = this.src.marks(chatId, next, LATER_MARKS);
      marks.forEach((e, i) => {
        if (e.item.type !== 'user_text' || !TICKET.test(e.item.text) || (i > 0 && marks[i - 1]!.item.type !== 'turn_end') || !this.goesOn(e.item, waits, null)) return;
        const end = marks.slice(i + 1).find((x) => x.item.type === 'turn_end')?.seq ?? Infinity;
        const rows = this.src.rows(chatId, e.seq, end, Math.max(0, Math.min(PAGE, this.left)));
        for (const x of rows) take(x);
        if (end === Infinity) w.reached = true;
      });
    }
    if (!w.reached) w.open = open;
  }

  /* ---------- steps ---------- */

  private put(step: TrailStep): void {
    this.steps.set(step.id, step);
  }

  // One chat at work on one order, with its agents and all it asked for.
  private part(step: TrailStep, start: TranscriptEvent, order: Message | null, answer: Message | null, depth: number): void {
    const chat = this.src.chat(step.chatId);
    const w = this.follow(start, order, answer?.at ?? null);
    this.seen.push({ chatId: step.chatId, ranges: w.ranges });
    const turn = lastOwn(w.rows);
    const inApp = !!turn && !!chat?.outsideUntil && !chat.found && !chat.openElsewhere && turn.at < chat.outsideUntil; // it goes on here, not this order
    const busy = w.reached && !answer && chat && !chat.removedAt && !inApp ? BUSY[chat.state] : undefined;
    // An error ends a turn, and its end comes behind it.
    const last = turn?.item.type === 'turn_end' && w.rows[w.rows.indexOf(turn) - 1]?.item.type === 'error' ? w.rows[w.rows.indexOf(turn) - 1] : turn;
    const end = w.rows.reduce((max, e) => (e.at > max && (e.item.type !== 'note' || CUT.test(e.item.text)) ? e.at : max), start.at); // a move or a copy may come days behind it
    step.at = start.at;
    step.rows = { chatId: step.chatId, ranges: w.ranges, ...(order ? { messageId: order.id } : {}) };
    step.state =
      busy ?? (answer ? 'done' : last?.item.type === 'error' ? 'failed' : last?.item.type === 'note' ? 'stopped' : last?.item.type === 'turn_end' || last?.item.type === 'assistant_text' ? 'done' : 'stopped');
    step.ms = busy ? null : Math.max(0, ms(answer?.at ?? end) - ms(start.at));
    if (busy && chat?.step?.text) step.now = chat.step.text;
    if (w.tokens) step.tokens = w.tokens;
    // Only a turn that the app ran has an end of its own.
    if (chat && !w.rows.some((e) => e.item.type === 'turn_end') && (chat.found || chat.openElsewhere || start.at < (chat.outsideUntil ?? chat.createdAt))) step.fromFile = true;
    if (step.state === 'failed') tag(step, 'problem');
    if (step.state === 'stopped') note(step, 'The app did not see it end.');
    const { calls, agents } = this.digest(step, w, busy !== undefined, chat);
    const sent = depth >= MAX_DEPTH ? [] : this.src.sentBy(step.chatId, start.at, null, MAX_SENT).filter((m) => w.times.some(([a, b], i) => m.at >= a && (m.at <= b || (w.reached && i === w.times.length - 1))));
    for (const m of sent) this.sent(m, step, calls, agents, depth);
    for (const c of calls) if (c.kind === 'message' && !c.told && c.end && !c.end.ok) this.leaf(c, 'refused', describeTool(c.name, c.input), { state: 'failed', tags: ['decision', 'problem'], notes: [line(c.end.text)] });
    this.leaves(calls, busy !== undefined, step.chatId); // the ones that no other step tells of
  }

  // Something the chat sent. It stands under the agent that sent it, when the calls tell.
  private sent(m: Message, step: TrailStep, calls: Call[], agents: Agent[], depth: number): void {
    if (m.kind === 'tell' && m.status === 'failed' && m.replyTo) return; // held back: the reply said it
    let owner = step.id;
    let doubt = '';
    if (isRun(m)) {
      const said = /^(?:.* )?Its agent "(.*)" ran the command\.$/.exec(m.reason ?? '')?.[1];
      const named = said ? agents.filter((a) => a.name === said) : [];
      const at = ms(m.at);
      const ran = calls.filter((c) => (c.kind === 'command' || c.kind === 'commit') && ms(c.at) <= at + NEAR_MS && (!c.end || ms(c.end.at) >= at - NEAR_MS) && (!named.length || named.some((a) => a.id === c.owner)));
      const direct = ran.filter((c) => RUNS_CLI.test(commandOf(c.input)));
      const [one, more] = direct.length ? direct : ran;
      if (one && !more) {
        owner = one.owner;
        if (direct.length) one.told = true;
      } else {
        if (named.length === 1) owner = named[0]!.id;
        doubt = 'The app does not know which command started it: it stands here by its time.';
      }
    } else {
      const tools = { ask: ['ask', 'ask_many'], tell: ['tell'], open_chat: ['open_chat'], new_task: ['new_task'], interrupt: ['interrupt'], answer: [], user: [], note: [], shell: [] }[m.kind];
      const at = ms(m.at);
      const fits = calls.filter((c) => c.kind === 'message' && tools.some((t) => c.name.endsWith(`__${t}`)) && ms(c.at) <= at + NEAR_MS && (!c.end || ms(c.end.at) >= at - NEAR_MS));
      const exact = fits.filter((c) => !c.told && holds(JSON.stringify(c.input ?? ''), JSON.stringify(m.kind === 'new_task' ? m.text : m.text.slice(0, 300)).slice(1, -1)));
      const [one] = exact.length ? exact : fits;
      if (one) {
        owner = one.owner;
        if (!one.name.endsWith('__ask_many')) one.told = true;
      }
    }
    if (!this.steps.has(owner)) owner = step.id;
    if (m.kind === 'ask' || m.kind === 'tell') return this.asked(m, owner, depth + 1, doubt);
    const kind = ({ open_chat: 'opened', new_task: 'task', interrupt: 'interrupt' } as Partial<Record<Message['kind'], TrailKind>>)[m.kind];
    if (!kind) return;
    this.put({ id: `m:${m.id}`, parentId: owner, kind, chatId: m.to === 'user' ? step.chatId : m.to, by: m.from, text: gist(m), state: 'done', at: m.at, ms: null, tags: ['decision'], ...(m.reason ? { why: m.reason } : {}), rows: { chatId: step.chatId, ranges: [], messageId: m.id } });
  }

  // A chat that was asked, told or run, and what it did for that.
  private asked(m: Message, parentId: string | null, depth: number, doubt = ''): void {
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
    if (doubt) note(step, doubt);
    if (++this.parts > MAX_PARTS) {
      this.notes.add('This order is very large: some of the chats it asked show without their steps.');
      return note(step, 'Its steps are left out here. Open the chat to see them.');
    }
    const row = m.status === 'queued' ? null : this.lineOf(m, answer?.at ?? null);
    const within = row && this.seen.some((s) => s.chatId === m.to && s.ranges.some(([a, b]) => row.seq >= a && row.seq <= b));
    if (within) note(step, 'It read this in the middle of work that stands elsewhere in this trail: its steps are there.');
    else if (row) this.part(step, row, m, answer, depth);
    else if (m.status !== 'queued' && !(failed && !answer)) {
      const [first] = this.src.rows(m.to, 1, Infinity, 1);
      const older = !first || first.at > m.at || (first.item.type === 'note' && LEFT_OUT.test(first.item.text));
      note(step, !chat ? 'That chat is not in the app any more.' : older ? 'Its steps are not in the app: they are older than what was read from its session file.' : 'The app has its answer, but did not find which of its steps were for this.');
    }
    if (failed) {
      step.state = 'failed';
      tag(step, 'problem');
      note(step, m.statusReason ?? (m.status === 'dropped' ? 'It was never read.' : 'It failed, and the app does not know why.'));
    } else if (m.kind === 'ask' && !answer && (step.state === 'done' || step.state === 'stopped')) {
      if (m.status === 'answered') note(step, 'It was answered, but the app does not have the answer any more.');
      else {
        step.state = 'stopped';
        tag(step, 'problem');
        note(step, 'Not answered.');
      }
    } else if (m.statusReason) note(step, m.statusReason);
  }

  // What stands in the lines of a chat: its agents, what each changed and ran, and what it asked the user.
  private digest(step: TrailStep, w: Walk, live: boolean, chat: Chat | undefined): { calls: Call[]; agents: Agent[] } {
    const agents: Agent[] = [];
    const byCall = new Map<string, Agent>();
    const byAgentId = new Map<string, Agent>();
    const agentOf = (callId: string, e: TranscriptEvent): Agent => {
      let a = byCall.get(callId);
      if (!a) {
        a = { ids: [callId], id: `a:${e.chatId}:${e.seq}`, by: null, seq: e.seq, last: e.seq, at: e.at, endAt: null, status: null, input: {}, name: '', kind: '', result: null, steps: 0, begun: false };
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
        a.status = item.status;
        a.begun ||= item.status === 'started';
        a.endAt = item.status === 'started' ? null : e.at;
      } else if (item.type === 'tool_result') {
        const a = byCall.get(item.callId);
        if (a) {
          a.result = { ok: item.ok, at: e.at };
          a.last = Math.max(a.last, e.seq);
        }
      }
    }
    // An agent of an agent that an earlier order started belongs to that order.
    const ours = (a: Agent, n = 0): boolean => a.begun && (a.by === null || (n < 50 && byCall.has(a.by) && ours(byCall.get(a.by)!, n + 1)));
    const mine = agents.filter((a) => ours(a));
    for (const a of mine) {
      if (++this.parts > MAX_PARTS) {
        this.notes.add('This order is very large: some of its agents are left out.');
        break;
      }
      this.put(this.agentStep(a, step, live, chat, (by) => byCall.get(by)?.id));
    }

    const calls: Call[] = [];
    const last = new Map<string, Call>();
    const others: TranscriptEvent[] = [];
    for (const e of w.rows) {
      const { item } = e;
      if (item.type === 'tool_call') {
        if (STARTS.has(item.name)) continue;
        const a = item.subagentOf ? byCall.get(item.subagentOf) : undefined;
        if (item.subagentOf && (!a || !this.steps.has(a.id))) continue; // of another order
        if (a) {
          a.steps++;
          a.last = Math.max(a.last, e.seq);
        }
        const before = last.get(item.callId);
        if (before && !before.end) continue; // the same call again
        const c: Call = { seq: e.seq, callId: item.callId, at: e.at, name: item.name, input: item.input, kind: callKind(item.name, item.input), owner: a?.id ?? step.id, end: null, last: e.seq };
        last.set(item.callId, c);
        calls.push(c);
      } else if (item.type === 'tool_result') {
        const c = last.get(item.callId);
        if (!c) continue;
        c.end = { at: e.at, ok: item.ok, text: item.text, diffs: item.diffs ?? [] };
        c.last = e.seq;
        const a = agents.find((x) => x.id === c.owner);
        if (a) a.last = Math.max(a.last, e.seq);
      } else others.push(e);
    }
    for (const a of mine) {
      const s = this.steps.get(a.id);
      if (!s) continue;
      s.rows = { chatId: step.chatId, ranges: [[a.seq, a.last]], agent: a.ids };
      if (!a.steps && s.state !== 'working') note(s, 'The app knows only its job and how it ended: its CLI did not report its steps.');
    }
    this.others(step, others, calls, live);
    return { calls, agents: mine };
  }

  private agentStep(a: Agent, step: TrailStep, live: boolean, chat: Chat | undefined, stepOf: (callId: string) => string | undefined): TrailStep {
    const shown = chat?.agents?.find((x) => a.ids.includes(x.callId));
    const word = (...from: unknown[]) => line(from.find((x): x is string => typeof x === 'string' && x.trim() !== '') ?? '');
    const background = a.status === 'started'; // its call can have its result while it works on
    const state: TrailState =
      a.status === 'done' ? 'done'
      : a.status === 'failed' ? 'failed'
      : a.result && !a.result.ok ? 'failed'
      : a.result && !background ? 'done'
      : shown?.state === 'working' || (live && !shown) ? 'working'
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
    if (state === 'stopped') note(s, 'The app did not see it end.');
    return s;
  }

  // One step of what a call, or several alike, did.
  private leaf(c: Pick<Call, 'seq' | 'at' | 'owner' | 'callId'>, kind: TrailKind, text: string, x: Partial<TrailStep>): void {
    const owner = this.steps.get(c.owner);
    if (!owner) return;
    this.put({ id: `s:${owner.chatId}:${c.seq}`, parentId: owner.id, kind, chatId: owner.chatId, by: owner.chatId, text: line(text), state: 'done', at: c.at, ms: null, rows: { chatId: owner.chatId, ranges: [[c.seq, c.seq]], ...(c.callId ? { calls: [c.callId] } : {}) }, ...x });
  }

  // What the user was asked, and what the app or the CLI said.
  private others(step: TrailStep, rows: readonly TranscriptEvent[], calls: Call[], live: boolean): void {
    const at = (e: TranscriptEvent) => ({ seq: e.seq, at: e.at, owner: step.id, callId: '' });
    const chatId = step.chatId;
    rows.forEach((e, i) => {
      const { item } = e;
      const [start] = rows;
      if (item.type === 'user_text' && item.from === 'user' && e !== start) this.leaf(at(e), 'said', item.text, { by: 'user', tags: ['decision'] });
      else if (item.type === 'question') {
        const a = rows.find((x) => x.item.type === 'question_answered' && x.item.requestId === item.requestId);
        this.leaf(at(e), 'question', item.questions.map((q) => q.question).join(' ') || 'A question the app could not show', {
          tags: ['decision'],
          state: a ? 'done' : live ? 'waiting' : 'stopped',
          ms: a ? ms(a.at) - ms(e.at) : null,
          rows: { chatId, ranges: [[e.seq, e.seq], ...(a ? [[a.seq, a.seq] as [number, number]] : [])] },
          ...(a ? {} : live ? {} : { notes: ['The app did not see an answer.'] }),
        });
      } else if (item.type === 'permission_request') {
        const input = JSON.stringify(item.input);
        const c = calls.filter((x) => !x.told && x.name === item.tool && JSON.stringify(x.input) === input).sort((a, b) => Math.abs(a.seq - e.seq) - Math.abs(b.seq - e.seq))[0];
        const onScreen = rows.slice(i).some((x) => x.item.type === 'permission_closed' && x.item.requestId === item.requestId);
        const refused = !!c?.end && !c.end.ok && REFUSED.test(c.end.text.slice(0, 500));
        if (refused) c.told = true;
        this.leaf({ ...at(e), owner: c?.owner ?? step.id }, 'permission', wants(item.tool, item.input), {
          tags: refused ? ['decision', 'problem'] : ['decision'],
          state: refused ? 'failed' : c?.end ? 'done' : live && !onScreen ? 'waiting' : 'stopped',
          rows: { chatId, ranges: [[e.seq, e.seq], ...(c ? [[c.seq, c.last] as [number, number]] : [])], ...(c ? { calls: [c.callId] } : {}) },
          ...(!c?.end && (!live || onScreen) ? { notes: [onScreen ? 'It was answered on its own screen, or its CLI took it back: the app does not know which.' : 'The app did not see an answer.'] } : {}),
        });
      } else if (item.type === 'error') this.leaf(at(e), 'error', item.text, { state: 'failed', tags: ['problem'] });
      else if (item.type === 'note' && LEFT_OUT.test(item.text)) {
        if (start?.item.type === 'user_text') note(step, 'Some of its steps are not in the app: they are older than what was read from its session file.');
      }
      else if (item.type === 'note' && !item.text.startsWith('Message from') && (DECIDED.test(item.text) || TROUBLE.test(item.text))) {
        const tags: TrailTag[] = [...(DECIDED.test(item.text) ? (['decision'] as const) : []), ...(TROUBLE.test(item.text) ? (['problem'] as const) : [])];
        this.leaf(at(e), 'note', item.text, { by: 'app', tags });
      } else if (item.type === 'shell') {
        const end = rows.find((x) => x.item.type === 'shell_end' && x.item.id === item.id);
        const code = end?.item.type === 'shell_end' ? end.item.exitCode : null;
        this.leaf(at(e), 'command', item.command, { by: 'user', state: end ? (code === 0 ? 'done' : 'failed') : live ? 'working' : 'stopped', ms: end ? ms(end.at) - ms(e.at) : null, tags: end && code !== 0 ? ['problem'] : [], rows: { chatId, ranges: [[e.seq, e.seq], ...(end ? [[end.seq, end.seq] as [number, number]] : [])] } });
      }
    });
  }

  // Calls that are alike are one step: all edits of a file, all runs of a command. Those that only read are counted.
  private leaves(calls: readonly Call[], live: boolean, chatId: Id): void {
    const groups = new Map<string, Call[]>();
    for (const c of calls) {
      if (c.kind === 'message') {
        if (!c.name.endsWith('__need_user')) continue;
        c.told = true;
        this.leaf(c, 'note', describeTool(c.name, c.input), { tags: ['decision'] });
        continue;
      }
      if (c.kind === 'quiet' || c.told) continue;
      if (c.end && !c.end.ok && REFUSED.test(c.end.text.slice(0, 500))) {
        this.leaf(c, 'refused', wants(c.name, c.input), { state: 'failed', tags: ['decision', 'problem'], notes: [line(c.end.text)], rows: { chatId, ranges: [[c.seq, c.last]], calls: [c.callId] } });
        continue;
      }
      const alike = isReading(c.kind) ? 'reads' : c.kind === 'file' ? `f ${editedFile(c.input, c.end?.diffs)}` : c.kind === 'tool' ? `t ${c.name}` : `c ${commandOf(c.input)}`;
      const key = `${c.owner} ${alike}`;
      const g = groups.get(key);
      if (g) g.push(c);
      else groups.set(key, [c]);
    }
    const many = new Map<string, number>();
    for (const g of groups.values()) {
      const first = g[0]!;
      const end = g.at(-1)!;
      const running = live && g.some((c) => !c.end);
      const took = g.some((c) => c.end) ? g.reduce((sum, c) => sum + (c.end ? Math.max(0, ms(c.end.at) - ms(c.at)) : 0), 0) : null;
      const rows: TrailRows = { chatId, ranges: [[first.seq, Math.max(...g.map((c) => c.last))]], calls: g.map((c) => c.callId) };
      if (isReading(first.kind)) {
        this.leaf(first, 'reads', counted(g), { id: `r:${first.owner}`, state: running ? 'working' : 'done', rows });
        continue;
      }
      const n = (many.get(first.owner) ?? 0) + 1;
      many.set(first.owner, n);
      if (n > MAX_LEAVES) {
        const owner = this.steps.get(first.owner);
        if (owner) owner.notes = [...(owner.notes ?? []).filter((x) => !x.startsWith('Only its first')), `Only its first ${MAX_LEAVES} steps are listed, ${n - MAX_LEAVES} more are not.`];
        continue;
      }
      const failed = g.some((c) => c.end && !c.end.ok);
      const state: TrailState = running ? 'working' : !end.end ? 'stopped' : end.end.ok ? 'done' : 'failed';
      const change = first.kind === 'commit' || (first.kind === 'file' && g.some((c) => c.end?.ok));
      const x: Partial<TrailStep> = { state, ms: running ? null : took, rows, tags: [...(change ? (['change'] as const) : []), ...(failed ? (['problem'] as const) : [])], ...(g.length > 1 ? { count: g.length } : {}) };
      if (first.kind === 'file') {
        const lines = { added: 0, removed: 0 };
        for (const c of g) for (const d of c.end?.diffs ?? []) for (const h of d.hunks) for (const l of h.lines) l.startsWith('+') ? lines.added++ : l.startsWith('-') ? lines.removed++ : 0;
        this.leaf(first, 'file', editedFile(first.input, first.end?.diffs), { ...x, ms: null, ...(lines.added || lines.removed ? { lines } : {}) });
      } else if (first.kind === 'tool') {
        const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(first.name) ?? [];
        this.leaf(first, 'tool', tool ? `${tool} (${server})` : first.name, x);
      } else this.leaf(first, first.kind === 'commit' ? 'commit' : 'command', commandOf(first.input).replace(GOES_THERE, ''), x);
    }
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

export const buildTrail = (src: TrailSource, of: TrailOf): Trail => new Builder(src).build(of);

/* ---------- one step in full ---------- */

const cut = (e: TranscriptEvent): TranscriptEvent => {
  const { item } = e;
  if (item.type !== 'tool_result' || item.text.length <= DETAIL_TEXT) return e;
  return { ...e, item: { ...item, text: `${item.text.slice(0, DETAIL_TEXT)}\n… cut here. Open the chat to read all of it.` } };
};

export function trailDetail(src: TrailSource, rows: TrailRows): TrailDetail {
  const events: TranscriptEvent[] = [];
  let hidden = 0;
  for (const [from, to] of rows.ranges) {
    const room = DETAIL_ROWS - events.length;
    const got = room > 0 ? src.rows(rows.chatId, from, to, room) : [];
    events.push(...got);
    hidden += Math.max(0, Math.max(0, to - from + 1) - got.length);
  }
  const message = rows.messageId ? src.message(rows.messageId) : undefined;
  const out: TrailDetail = { order: message ? { text: message.text, ...(message.images ? { images: message.images } : {}) } : null, events: [], answer: message ? (src.answerTo(message.id)?.text ?? null) : null, hidden };
  if (rows.calls) {
    const wanted = new Set(rows.calls);
    out.events = events.filter(({ item }) => (item.type === 'tool_call' || item.type === 'tool_result' ? wanted.has(item.callId) : ['permission_request', 'permission_closed'].includes(item.type))).map((e) => cut(own(e)));
    return out;
  }
  const agent = rows.agent && new Set(rows.agent);
  const agents = new Set<string>(); // calls that started one: each has its own step
  const calls = new Set<string>();
  let said: string[] = [];
  for (const e of events) {
    const { item } = e;
    switch (item.type) {
      case 'tool_call':
        if (agent?.has(item.callId)) {
          const i = toolArgs(item.input);
          const job = i.prompt ?? i.Prompt;
          if (typeof job === 'string') out.order = { text: job };
        } else if (STARTS.has(item.name)) agents.add(item.callId);
        else if (agent ? item.subagentOf && agent.has(item.subagentOf) : !item.subagentOf) {
          calls.add(item.callId);
          said = [];
          out.events.push(own(e));
        }
        break;
      case 'tool_result':
        if (calls.has(item.callId)) out.events.push(cut(e));
        else if (agent?.has(item.callId) && out.answer === null && !/^Async agent launched/.test(item.text)) out.answer = item.text;
        break;
      case 'subagent':
        if (agent?.has(item.callId) && item.status === 'done' && item.text) out.answer = item.text;
        break;
      case 'user_text':
        if (agent) break;
        if (!out.order) out.order = { text: item.text, ...(item.images ? { images: item.images } : {}) };
        else if (item.from === 'user' && e !== events[0]) out.events.push(e);
        said = [];
        break;
      case 'assistant_text':
        if (!agent) said.push(item.text);
        break;
      case 'thinking':
      case 'turn_end':
      case 'permission_closed':
        break;
      default:
        if (!agent) out.events.push(e);
    }
  }
  if (!agent && out.answer === null && said.length && (!message || message.from === 'user' || message.kind === 'tell')) out.answer = said.join('\n\n');
  return out;
}

// As if the chat itself had made the call: the window would put an agent's call under the call that started it.
const own = (e: TranscriptEvent): TranscriptEvent => (e.item.type === 'tool_call' && e.item.subagentOf ? { ...e, item: { ...e.item, subagentOf: null } } : e);
