// The full-size chat view's rows, built from a chat's transcript. Pure: no React, no I/O.
// A tool call and its result are one row; a subagent's tool calls sit under its call; runs of reads and
// searches collapse into one row with a count.
import type { ChatAgent, FileDiff, Id, ImageRef, TranscriptEvent, TranscriptItem, UserQuestion } from '../shared/protocol';
import { neverBegan } from '../shared/checks';
import { canceledCall, cutOf } from '../shared/cuts';
import { toolArgs } from '../shared/describe';
import { heldBack } from '../shared/held';
import { commandIn, fileIn } from '../shared/request';
import { isAnswer } from '../shared/result';
import { callKind } from '../shared/trail';
import { preview } from './markdown';
import { asSettings } from './settingsName';
import type { Said } from './state/live';

export interface ToolCall {
  key: string; // unique in the chat: agy's call ids start again in each process
  callId: string;
  name: string;
  input: unknown;
  at: string;
  endAt: string | null;
  status: 'running' | 'ok' | 'failed' | 'stopped' | 'held'; // stopped: its turn ended (or was cut) before a result came. held: the app held it back once (shared/held.ts)
  asked?: 'open' | 'closed' | 'yes' | 'no'; // the user's answer, where the app saw the CLI ask him for it. closed: elsewhere, or nobody waits for it any more
  result: string | null;
  images: ImageRef[];
  diffs: FileDiff[];
  by: string | null; // the call of the subagent that made it
  subagent: { description: string; done: boolean } | null;
  children: ToolItem[]; // a subagent's own tool calls
}

export type ToolItem = { kind: 'tool'; key: string; tool: ToolCall } | { kind: 'group'; key: string; tools: ToolCall[] };

export type Row =
  | ToolItem
  | { kind: 'user'; key: string; at: string; text: string; from: Id | 'user'; images: ImageRef[] }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'thinking'; key: string; text: string }
  | { kind: 'permission'; key: string; requestId: string; tool: string; input: unknown }
  | { kind: 'question'; key: string; requestId: string; questions: UserQuestion[]; raw: string | null }
  | { kind: 'answered'; key: string; text: string }
  | { kind: 'error'; key: string; text: string }
  | { kind: 'note'; key: string; text: string } // from the app, e.g. that the turn was cut when the app quit
  // The user's own shell command; end: null while it runs (or the app was killed under it).
  | { kind: 'shell'; key: string; id: string; command: string; end: Extract<TranscriptItem, { type: 'shell_end' }> | null }
  | { kind: 'said'; key: string; command: string; text: string } // what a "/" command of the app did
  | { kind: 'gap'; key: string; before: number; after: number } // lines that the window does not hold yet, between these two (0: the chat's beginning)
  | { kind: 'turn'; key: string; at: string; costUsd: number | null; outputTokens: number | null };

// Did a call that has ended do its work? never: it did not begin. cut: it began and was cut. unsure: it has no result, and the app does
// not know whether it began. An agent that shows has begun.
export function went(t: ToolCall): 'ran' | 'never' | 'cut' | 'unsure' {
  if (t.status !== 'failed' && t.status !== 'stopped') return 'ran';
  if (t.asked === 'no' || (t.status === 'stopped' && t.asked === 'open')) return 'never';
  if (t.status === 'failed') return t.asked !== 'yes' && neverBegan(t.result ?? '') ? 'never' : 'ran';
  return t.asked === 'yes' || t.subagent || t.children.length ? 'cut' : 'unsure';
}
// The same of one without a result.
export const unfinished = (t: ToolCall): string => ({ never: 'Did not run', cut: 'Stopped before it finished', unsure: 'Did not finish', ran: '' })[went(t)];

// Tools that only look: Claude's Read, Grep, Glob, LS, and agy's view_file, grep_search, find_by_name, list_dir and the like.
const LOOKS = /^(Read|Grep|Glob|LS)$|^(view|read|grep|find|list|search|glob|codebase)(_|$)/i;
const READS = /^Read$|^(view|read)(_|$)/i;
export const onlyLooks = (name: string) => LOOKS.test(name);
const looks = (t: ToolCall) => onlyLooks(t.name) && !t.subagent && !t.diffs.length && !t.images.length && !t.children.length;

// live: the chat runs now (in a turn or waiting for one); in a chat that does not run, no call is running.
// said: lines of the window itself, each behind the item it names.
// working: the calls that started the agents still at work, which a turn's end does not stop.
// lead: these are the lines of a chat as the window holds them, some may be missing, and these older ones are known. Without it
// they are picked lines.
// asks: the call that waits for his answer where the chat is open outside the app: no line says so.
export function buildRows(events: readonly TranscriptEvent[], live = true, said: readonly Said[] = [], working: ReadonlySet<string> = new Set(), lead?: readonly TranscriptEvent[], asks?: string): Row[] {
  const rows: (Row | { kind: 'tool'; key: string; tool: ToolCall })[] = [];
  const calls = new Map<string, ToolCall>(); // the latest call with each id
  const running = new Set<ToolCall>(); // those of them without a result, oldest first
  const before = new Set<ToolCall>(); // calls made before the last turn end or user message
  // A turn end, or the app's note that a turn was cut, ends every call still without a result.
  const stopAll = () => {
    for (const t of running) {
      if (t.by && working.has(t.by)) continue;
      t.status = 'stopped';
      running.delete(t);
    }
  };
  // A request names no call: it is of the newest one with the same input that has not asked yet, or of the next such one, as a CLI can
  // ask before its call is written down.
  type Request = Extract<TranscriptItem, { type: 'permission_request' }>;
  const early = new Set<Request>();
  const asked = new Map<string, ToolCall | Request>();
  const isFor = (t: ToolCall, r: Request) => !t.asked && t.name === r.tool && JSON.stringify(t.input) === JSON.stringify(r.input);
  const shells = new Map<string, Extract<Row, { kind: 'shell' }>>();
  let saidSo = 0;
  const say = (before: number) => {
    for (; saidSo < said.length && said[saidSo]!.after < before; saidSo++) rows.push({ kind: 'said', key: `said:${saidSo}:${said[saidSo]!.after}`, ...said[saidSo]! });
  };
  const done = (tool: ToolCall, at: string, item: Extract<TranscriptItem, { type: 'tool_result' }>) => {
    ends(tool, at, item);
    running.delete(tool);
  };
  // The agent whose work shows here and whose call is not held: its row stands where its work begins, at this line.
  const lent = (callId: string, at: number): ToolCall | undefined => {
    const e = lead?.findLast(({ item }) => item.type === 'tool_call' && item.callId === callId);
    if (e?.item.type !== 'tool_call') return undefined;
    const tool = callOf(e, e.item);
    calls.set(callId, tool);
    running.add(tool);
    for (const { seq, at: then, item } of lead!) {
      if (seq > e.seq && item.type === 'tool_result' && item.callId === callId) done(tool, then, item);
      if (item.type === 'subagent' && item.callId === callId) agentIs(tool, item);
    }
    const parent = tool.by ? (calls.get(tool.by) ?? lent(tool.by, at)) : undefined;
    if (parent) parent.children.push({ kind: 'tool', key: tool.key, tool });
    else rows.push({ kind: 'tool', key: `${e.chatId}/lent:${at}`, tool });
    return tool;
  };
  const unsure = new Set<ToolCall>(); // their results are among the lines that are missing
  let was = 0;
  for (const e of events) {
    const { chatId, seq, at, item } = e;
    say(seq);
    if (lead && seq !== was + 1) {
      // Only an agent goes on past them; the result of another call, or a new call with the same id, may be among them.
      for (const [id, t] of calls) {
        if (t.subagent || t.children.length) before.add(t);
        else {
          if (t.status === 'running') unsure.add(t);
          calls.delete(id);
          running.delete(t);
        }
      }
      rows.push({ kind: 'gap', key: `${chatId}/gap:${seq}`, before: seq, after: was });
    }
    was = seq;
    // Keys carry the chat: fold state kept by key never spills into another chat.
    const key = `${chatId}/s:${seq}`;
    if (item.type === 'user_text' || item.type === 'turn_end') for (const t of calls.values()) before.add(t);
    switch (item.type) {
      case 'user_text':
        rows.push({ kind: 'user', key, at, text: item.text, from: item.from, images: item.images ?? [] });
        break;
      case 'assistant_text':
        rows.push({ kind: 'text', key, text: item.text });
        break;
      case 'thinking':
        rows.push({ kind: 'thinking', key, text: item.text });
        break;
      case 'tool_call': {
        // The same id again in the same turn repeats the call (the first one stands); after a turn end or a
        // user message it is a new call (a new agy process numbers its calls from the start again).
        const known = calls.get(item.callId);
        if (known && !before.has(known)) break;
        const tool = callOf(e, item);
        calls.set(item.callId, tool);
        running.add(tool);
        for (const r of early) {
          if (!isFor(tool, r)) continue;
          early.delete(r);
          asked.set(r.requestId, tool);
          tool.asked = 'open';
        }
        const parent = item.subagentOf ? (calls.get(item.subagentOf) ?? lent(item.subagentOf, seq)) : undefined;
        if (parent) parent.children.push({ kind: 'tool', key: tool.key, tool });
        else rows.push({ kind: 'tool', key: tool.key, tool });
        break;
      }
      case 'tool_result': {
        const tool = calls.get(item.callId);
        if (tool) done(tool, at, item);
        break;
      }
      case 'subagent': {
        const tool = calls.get(item.callId);
        if (tool) agentIs(tool, item);
        break;
      }
      case 'permission_request': {
        rows.push({ kind: 'permission', key, requestId: item.requestId, tool: item.tool, input: item.input });
        const tool = [...running].findLast((t) => isFor(t, item));
        if (tool) tool.asked = 'open';
        else early.add(item);
        asked.set(item.requestId, tool ?? item);
        break;
      }
      case 'permission_closed': {
        const of = asked.get(item.requestId);
        if (!of) break;
        if ('type' in of) early.delete(of); // its call was never written down
        // The turn's end has closed the request, not an answer.
        else if (of.status !== 'stopped') of.asked = item.allow === undefined ? 'closed' : item.allow ? 'yes' : 'no';
        break;
      }
      case 'question':
        rows.push({ kind: 'question', key, requestId: item.requestId, questions: item.questions, raw: item.raw ?? null });
        break;
      case 'question_answered':
        rows.push({ kind: 'answered', key, text: item.text });
        break;
      case 'shell': {
        const row = { kind: 'shell' as const, key, id: item.id, command: item.command, end: null };
        shells.set(item.id, row);
        rows.push(row);
        break;
      }
      case 'shell_end': {
        const row = shells.get(item.id);
        if (row) row.end = item;
        break;
      }
      case 'error': {
        // The CLI sends an API error as a text of the chat first, and then as the turn's error: one line is enough.
        const last = rows.at(-1);
        if (last?.kind === 'text' && last.text.trim() === item.text.trim()) rows.pop();
        rows.push({ kind: 'error', key, text: asSettings(item.text) });
        break;
      }
      case 'note':
        if (cutOf(item.text)) stopAll();
        rows.push({ kind: 'note', key, text: asSettings(item.text) });
        break;
      case 'turn_end':
        stopAll();
        rows.push({ kind: 'turn', key, at, costUsd: item.costUsd, outputTokens: item.outputTokens });
        break;
    }
  }
  say(Infinity);
  // A turn that ended (or a chat that stopped) leaves no call running.
  if (!live) stopAll();
  const waits = asks === undefined ? undefined : calls.get(asks);
  if (waits?.status === 'running') waits.asked = 'open';
  for (const tool of calls.values()) tool.children = group(tool.children);
  // A call whose result is not here stands with the missing lines, not as one that was stopped.
  return group((unsure.size ? rows.filter((r) => r.kind !== 'tool' || !unsure.has(r.tool) || r.tool.endAt || r.tool.children.length) : rows) as Row[]);
}

const callOf = ({ chatId, seq, at }: TranscriptEvent, { callId, name, input, subagentOf }: Extract<TranscriptItem, { type: 'tool_call' }>): ToolCall => ({
  key: `${chatId}/t:${seq}`,
  callId,
  name,
  input,
  at,
  endAt: null,
  status: 'running',
  result: null,
  images: [],
  diffs: [],
  by: subagentOf,
  subagent: null,
  children: [],
});
const ends = (tool: ToolCall, at: string, item: Extract<TranscriptItem, { type: 'tool_result' }>) =>
  void Object.assign(tool, { status: item.ok ? 'ok' : callKind(tool.name, tool.input) === 'agent' && heldBack(item) ? 'held' : canceledCall(item) ? 'stopped' : 'failed', endAt: at, result: item.text, images: item.images ?? [], diffs: item.diffs ?? [] });
const agentIs = (tool: ToolCall, item: Extract<TranscriptItem, { type: 'subagent' }>) =>
  void (tool.subagent = { description: item.description || tool.subagent?.description || '', done: item.status === 'done' || item.status === 'failed' });

// One agent's own rows: the job it was given, its calls as they come (with those of the agents it started under theirs),
// and its answer.
const HANDS_OVER = 'SubagentHandback';

export function agentRows(events: readonly TranscriptEvent[], agent: ChatAgent, working: ReadonlySet<string>): { job: string; rows: Row[]; answer: string } {
  const mine = new Set([agent.callId]); // the calls of it and of the agents under it
  const own: TranscriptEvent[] = [];
  let job = '';
  let answer = '';
  let gave = ''; // in its own call. Its end then only tells that the answer was given, among words for the model
  for (const e of events) {
    const { item } = e;
    if (item.type === 'tool_call' && item.name === HANDS_OVER && item.subagentOf === agent.callId) gave = String((item.input as { message?: unknown } | null)?.message ?? '');
    if (item.type === 'tool_call' && item.callId === agent.callId) {
      const input = (item.input ?? {}) as Record<string, unknown>;
      job = String(input.prompt ?? input.Prompt ?? '');
    } else if (item.type === 'tool_call' && item.subagentOf && mine.has(item.subagentOf)) {
      mine.add(item.callId);
      own.push(item.subagentOf === agent.callId ? { ...e, item: { ...item, subagentOf: null } } : e);
    } else if (item.type === 'subagent' && item.callId === agent.callId) answer = item.status === 'done' ? (item.text ?? '') : '';
    else if ((item.type === 'subagent' || item.type === 'tool_result') && mine.has(item.callId)) {
      if (item.callId !== agent.callId) own.push(e);
      else if (item.type === 'tool_result' && !answer && isAnswer(item.text)) answer = item.text;
    }
  }
  answer = gave || (isAnswer(answer) ? answer : '');
  // The call that hands over the answer says it once more.
  const handsOver = ({ tool }: { tool: ToolCall }) => ['message', 'Message'].some((k) => answer && (tool.input as Record<string, unknown> | null)?.[k] === answer);
  const rows = buildRows(own, agent.state === 'working', [], working).filter((r) => r.kind !== 'tool' || !handsOver(r));
  return { job, rows, answer: agent.state === 'working' ? '' : answer };
}

// What each agent gave back at its end, by the call that started it.
export function agentAnswers(events: readonly TranscriptEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  const calls = new Set<string>();
  for (const { item } of events) {
    if (item.type === 'subagent') {
      calls.add(item.callId);
      if (item.status === 'done' && item.text && isAnswer(item.text)) out.set(item.callId, item.text);
    } else if (item.type === 'tool_result' && item.ok && calls.has(item.callId) && !out.has(item.callId) && isAnswer(item.text)) out.set(item.callId, item.text);
  }
  return out;
}

// Collapses runs of two or more looking tool calls into one group row.
function group<T extends Row>(rows: T[]): T[] {
  const out: T[] = [];
  let run: ToolCall[] = [];
  const flush = () => {
    if (run.length === 1) out.push({ kind: 'tool', key: run[0]!.key, tool: run[0]! } as T);
    else if (run.length > 1) out.push({ kind: 'group', key: 'g:' + run[0]!.key, tools: run } as T);
    run = [];
  };
  for (const row of rows) {
    if (row.kind === 'tool' && looks(row.tool)) {
      run.push(row.tool);
      continue;
    }
    flush();
    out.push(row);
  }
  flush();
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function groupLabel(tools: ToolCall[]): string {
  const reads = tools.filter((t) => READS.test(t.name)).length;
  const searches = tools.length - reads;
  const parts = [reads ? `Read ${plural(reads, 'file', 'files')}` : '', searches ? `searched ${plural(searches, 'time', 'times')}` : ''].filter(Boolean);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The tool's name as shown: MCP tools as "tool (server)".
export function toolName(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[2]} (${m[1]})` : name;
}

// The list that Claude's TodoWrite sets.
export function todosOf(name: string, input: unknown): { text: string; status: string }[] | null {
  const todos = name === 'TodoWrite' && (input as { todos?: unknown } | null)?.todos;
  return Array.isArray(todos) ? todos.map((t) => ({ text: String(t?.content ?? ''), status: String(t?.status ?? 'pending') })) : null;
}

const KEYS = ['command', 'CommandLine', 'file_path', 'filePath', 'notebook_path', 'TargetFile', 'AbsolutePath', 'path', 'pattern', 'Pattern', 'Query', 'query', 'url', 'Url', 'description', 'prompt', 'to', 'name'];

// The call's main argument: the command, the file, the pattern, the subagent's job.
export function mainArg(name: string, input: unknown, home = ''): string {
  if (!input || typeof input !== 'object') return typeof input === 'string' ? input : '';
  const i = toolArgs(input);
  // The app's own tools: the other chat, and what it is asked in one line.
  const other = /__(ask|tell)$/.test(name) ? i.chat : name.endsWith('__open_chat') ? i.name : undefined;
  if (typeof other === 'string') return [other, typeof i.summary === 'string' ? preview(i.summary) : ''].filter(Boolean).join(': ');
  if (name.endsWith('__ask_many') && Array.isArray(i.asks)) return i.asks.map((a) => mainArg('mcp__orchestrator__ask', a)).join('; ');
  let value = commandIn(name, input) ?? fileIn(name, input) ?? KEYS.map((k) => i[k]).find((v): v is string => typeof v === 'string' && v.trim() !== '');
  if (value === undefined) value = Object.values(i).find((v): v is string => typeof v === 'string' && v.trim() !== '');
  if (value === undefined) return '';
  if (name === 'Grep' && typeof i.path === 'string' && typeof i.pattern === 'string') value = `${i.pattern} in ${i.path}`;
  const line = value.split('\n')[0]!.trim();
  return home && line.startsWith(home + '/') ? '~' + line.slice(home.length) : line;
}

export function duration(from: string, to: string | null): string {
  if (!to) return '';
  const ms = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function diffStats(diff: FileDiff): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of diff.hunks) for (const l of h.lines) l.startsWith('+') ? added++ : l.startsWith('-') ? removed++ : 0;
  return { added, removed };
}

// Long text folds to its first lines until the user asks for all of it.
export function fold(text: string, lines: number): { shown: string; hidden: number } {
  const all = text.split('\n');
  if (all.length <= lines + 2) return { shown: text, hidden: 0 };
  return { shown: all.slice(0, lines).join('\n'), hidden: all.length - lines };
}

// Which rows of a long list to draw: the ones in view plus `overscan` pixels on each side,
// with the space of the rows above and below kept by two spacers.
export function windowRange(
  heights: readonly number[],
  scrollTop: number,
  viewport: number,
  overscan: number,
): { start: number; end: number; before: number; after: number } {
  let y = 0;
  let start = 0;
  while (start < heights.length && y + heights[start]! < scrollTop - overscan) y += heights[start++]!;
  const before = y;
  let end = start;
  while (end < heights.length && y < scrollTop + viewport + overscan) y += heights[end++]!;
  let after = 0;
  for (let i = end; i < heights.length; i++) after += heights[i]!;
  return { start, end, before, after };
}
