// What Codex keeps of a thread on disk: <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl, the same for a chat and
// for each of its agents, whose file names the thread that started it. Read from the documented shapes and the source of
// 0.179; the app has not met a file of a real chat yet. Each line is { timestamp, type, payload }:
// - event_msg: turns begin and end, and what the user sees: in older files as events of their own (agent_message), in newer
//   ones as whole items (item_completed), spelled another way than the server's.
// - response_item: what went to the model and came back. The app reads calls and their results there: a call stands there
//   before it runs, everywhere else only once it is over.
// Not in the file: that a call waits for the user's yes. A call without a result runs or waits: nobody can say which.

import fs from 'node:fs';
import path from 'node:path';
import { describeTool } from '../../shared/describe.js';
import { behindNotes } from '../../shared/own-words.js';
import type { Account, TranscriptItem } from '../../shared/protocol.js';
import { appendSeenKeys, capText, expandHome, lineHash, sanitizeValue } from './common.js';
import { TEXT_MAX, agentName, thoughtsOf, toolCalls, toolResults, wordsOf } from './codex-items.js';
import type { FollowCursor, ImportedTranscript, ImportedTranscriptEntry } from './types.js';
import { CODEX_FILE_LINES, NOT_JSON, TurnLines, failedOn, type TurnState, type UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

const TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_MAX_ITEMS = 500;
const TOOL_TEXT_MAX = 4_000;
const HEAD_BYTES = 256 * 1024; // the first line holds the instructions of the whole session
const PARALLEL = 16;

export const codexHome = (account: Pick<Account, 'configDir'>, realHome: string): string => (account.configDir ? path.resolve(expandHome(account.configDir, realHome)) : path.join(realHome, '.codex'));

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const camel = (s: string): string => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

// An item as the files spell it, as the server does: "CommandExecution" with exit_code is "commandExecution" with exitCode.
export function itemOf(raw: Json): Json {
  const item: Json = {};
  for (const [key, value] of Object.entries(raw)) item[camel(key)] = value;
  item.type = str(raw.type).replace(/^[A-Z]/, (c) => c.toLowerCase());
  if (typeof item.status === 'string') item.status = camel(item.status);
  if (Array.isArray(item.command)) item.command = commandOf(item.command);
  if (item.type === 'agentMessage') item.text = Array.isArray(item.content) ? wordsOf(item.content) : item.text;
  if (item.type === 'reasoning') Object.assign(item, { summary: item.summaryText, content: item.rawContent });
  if (item.type === 'collabAgentToolCall') item.tool = camel(str(item.tool));
  if (item.type === 'fileChange') item.changes = changesOf(item.changes);
  return item;
}

function changesOf(changes: unknown): Json[] {
  return Object.entries((changes ?? {}) as Record<string, Json>).map(([file, c]) => ({ path: file, kind: { type: c.type }, diff: str(c.unified_diff ?? c.content) }));
}

// ["/bin/zsh", "-lc", "npm test"] -> "npm test"
function commandOf(argv: unknown): string {
  if (typeof argv === 'string') return argv;
  const words = Array.isArray(argv) ? argv.map(String) : [];
  return words.length === 3 && /^-\w*c$/.test(words[1]!) ? words[2]! : words.join(' ');
}

const COMMANDS = new Set(['exec_command', 'shell', 'shell_command', 'local_shell', 'container.exec']);
const SILENT = new Set(['write_stdin', 'update_plan', 'wait', 'wait_agent', 'list_agents']); // steps that say nothing by themselves

// The call that the model made, as the transcript shows it. show: it stands there at once; a change of files only with its diff.
function callOf(p: Json, cwd: string): { name: string; input: Json; show: boolean } | null {
  if (p.type === 'local_shell_call') return { name: 'Bash', input: { command: commandOf(p.action?.command) }, show: true };
  if (p.type !== 'function_call' && p.type !== 'custom_tool_call') return null;
  const name = str(p.name);
  if (name === 'apply_patch') return { name: 'Edit', input: { file_path: path.resolve(cwd, /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(str(p.input ?? p.arguments))?.[1] ?? '') }, show: false };
  let args: Json = {};
  try {
    args = JSON.parse(str(p.arguments ?? p.input)) as Json;
  } catch {
    args = p.input ? { input: str(p.input) } : {}; // a tool that takes text
  }
  if (COMMANDS.has(name)) return { name: 'Bash', input: { command: commandOf(args.cmd ?? args.command) }, show: true };
  if (name === 'spawn_agent') return { name: 'Agent', input: { description: agentName(args.task_name) || str(args.message ?? args.prompt).trim().split('\n')[0]!.slice(0, 80), prompt: str(args.message ?? args.prompt), ...(args.agent_type ? { subagent_type: args.agent_type } : {}) }, show: true };
  if (name === 'view_image') return { name: 'Read', input: { file_path: str(args.path) }, show: true };
  const server = str(p.namespace);
  return { name: server ? `${server.replace(/__$/, '')}__${name}` : name, input: args, show: !SILENT.has(name) };
}

// What a tool gave the model back: a text, or parts of one.
function outputOf(output: unknown): { text: string; ok: boolean; exitCode: number } {
  const body = output && typeof output === 'object' && !Array.isArray(output) ? ((output as Json).content ?? '') : output;
  let text = typeof body === 'string' ? body : wordsOf(body);
  let code = /^(?:Exit code|Process exited with code):? (\d+)/m.exec(text.slice(0, 500))?.[1];
  if (text.startsWith('{')) {
    try {
      const old = JSON.parse(text) as Json; // before 0.50: { output, metadata: { exit_code } }
      if (typeof old.output === 'string') text = old.output;
      if (typeof old.metadata?.exit_code === 'number') code = String(old.metadata.exit_code);
    } catch {
      // a tool's own text
    }
  }
  const exitCode = Number(code ?? 0);
  return { text, ok: (output as Json)?.success !== false && !exitCode, exitCode };
}

export interface CodexParseState {
  lastAt: string;
  inTurn: boolean;
  step: { text: string; since: string } | null;
  calls: NonNullable<FollowCursor['codexCalls']>;
  seenKeys: string[];
  lines?: TurnState;
}

// An agent that a line says was started.
export interface CodexSpawn {
  at: string;
  id: string; // its thread
  callId: string;
  name: string;
}

export interface CodexParseResult {
  entries: ImportedTranscriptEntry[];
  unreadable: { at: string; n: number; line: UnreadableLine }[];
  userPrompts: string[];
  model: string | null;
  lastTurnAt: string | null;
  contextTokens: number | null;
  compacted: boolean;
  spawns: CodexSpawn[];
  state: CodexParseState;
}

export const BLANK = (lastAt: string): CodexParseState => ({ lastAt, inTurn: false, step: null, calls: [], seenKeys: [] });

// agent: the lines are of an agent: only its steps count, and its turns are the agent's work.
export function parseCodexLines(lines: readonly string[], initial: CodexParseState, mode: 'append' | 'replace', cwd: string, agent?: { callId: string; name: string }): CodexParseResult {
  const seen = new Set(initial.seenKeys);
  const keys = lines.map((raw) => `h:${lineHash(raw)}`);
  const from = mode === 'replace' ? keys.findLastIndex((k) => seen.has(k)) : -1; // read before: they only bring the state up to date
  const added: string[] = [];
  const kept = mode === 'append';
  const turn = new TurnLines(CODEX_FILE_LINES, kept && initial.lines ? { ...initial.lines, odd: [...initial.lines.odd] } : undefined);
  let { lastAt } = initial;
  let inTurn = kept && initial.inTurn;
  let calls = kept ? initial.calls.map((c) => ({ ...c })) : [];
  let last = ''; // the model's last words
  let thinksSince = kept ? (initial.step?.since ?? lastAt) : lastAt;
  const r: Omit<CodexParseResult, 'state'> = { entries: [], unreadable: [], userPrompts: [], model: null, lastTurnAt: null, contextTokens: null, compacted: false, spawns: [] };

  for (const [n, raw] of lines.entries()) {
    if (!raw.trim()) continue;
    const key = keys[n]!;
    const fresh = n > from && !(mode === 'replace' && seen.has(key));
    if (!seen.has(key)) {
      seen.add(key);
      added.push(key);
    }
    let l: Json | null = null;
    try {
      l = JSON.parse(raw) as Json | null;
    } catch {
      // half a line, or none of Codex's
    }
    if (!l || typeof l !== 'object') {
      if (fresh) r.unreadable.push({ at: lastAt, n, line: NOT_JSON });
      continue;
    }
    if (typeof l.timestamp === 'string' && !Number.isNaN(Date.parse(l.timestamp))) lastAt = new Date(l.timestamp).toISOString();
    const at = lastAt;
    const p = (l.payload ?? {}) as Json;
    const type = l.type === 'event_msg' ? p.type : l.type;
    const put = (item: TranscriptItem): void => {
      if (item.type !== 'tool_call' && item.type !== 'tool_result' && item.type !== 'subagent' && agent) return;
      if (fresh) r.entries.push({ at, key, item });
    };
    const call = (callId: string, name: string, input: unknown): void => put({ type: 'tool_call', callId, name, input: sanitizeValue(input, TOOL_TEXT_MAX), subagentOf: agent?.callId ?? null });
    const says = (text: string, phase: unknown): void => {
      if (!text.trim()) return;
      turn.said();
      last = text;
      put({ type: 'assistant_text', text: capText(text, TEXT_MAX), ...(phase === 'commentary' ? { goesOn: true as const } : {}) });
    };
    const asks = (prompt: string): void => {
      const { text } = behindNotes(prompt);
      if (!text.trim()) return;
      if (fresh) r.userPrompts.push(text);
      put({ type: 'user_text', text: capText(text, TEXT_MAX), from: 'user' });
    };
    const spawned = (id: unknown, callId: string, name: string): void => {
      if (typeof id === 'string' && id) r.spawns.push({ at, id, callId, name });
    };
    // A whole item: the call may stand in the transcript already, from its response_item.
    const over = (item: Json): void => {
      if (item.type === 'fileChange' && Array.isArray(item.changes) && !item.changes.length) return;
      const open = calls.find((c) => c.callId === item.id);
      if (open?.behind) return void (calls = calls.filter((c) => c !== open)); // its result said that it runs on
      const results = toolResults(item, cwd, () => null);
      if (!results.length) return;
      for (const c of toolCalls(item, cwd)) if (!open?.shown || c.callId !== open.callId) call(c.callId, c.name, c.input);
      for (const res of results) put({ ...res, text: capText(res.text, TOOL_TEXT_MAX) });
      calls = calls.filter((c) => c !== open);
      thinksSince = at;
      turn.said();
    };
    try {
      turn.got({ type });
      switch (type) {
        case 'turn_context':
          if (typeof p.model === 'string') r.model = p.model;
          break;
        case 'compacted':
        case 'context_compacted':
          r.compacted = true;
          break;
        case 'task_started':
        case 'turn_started':
          turn.begins();
          inTurn = true;
          thinksSince = at;
          last = '';
          if (agent) put({ type: 'subagent', callId: agent.callId, status: 'started', description: agent.name });
          break;
        case 'task_complete':
        case 'turn_complete':
        case 'turn_aborted': {
          inTurn = false;
          calls = calls.filter((c) => c.behind);
          const error = str(p.error?.message ?? p.error);
          const ok = type !== 'turn_aborted' && !error;
          if (ok) r.lastTurnAt = at;
          if (error) put({ type: 'error', text: capText(error, TEXT_MAX) });
          const text = capText(error || str(p.last_agent_message) || last, TEXT_MAX);
          if (agent) put({ type: 'subagent', callId: agent.callId, status: ok ? 'done' : 'failed', description: agent.name, ...(text ? { text } : {}) });
          const odd = turn.ends();
          if (fresh && ok) r.unreadable.push(...odd.map((line) => ({ at, n, line })));
          break;
        }
        case 'token_count':
          if (typeof p.info?.last_token_usage?.total_tokens === 'number') r.contextTokens = p.info.last_token_usage.total_tokens;
          break;
        case 'user_message':
          asks(str(p.message));
          break;
        case 'agent_message':
          says(str(p.message), p.phase);
          break;
        case 'agent_reasoning':
          put({ type: 'thinking', text: capText(str(p.text), TEXT_MAX) });
          break;
        case 'sub_agent_activity':
          if (p.kind === 'started') spawned(p.agent_thread_id, str(p.event_id), agentName(p.agent_path));
          break;
        case 'patch_apply_end':
          over({ type: 'fileChange', id: p.call_id, status: p.success ? 'completed' : (p.status ?? 'failed'), changes: changesOf(p.changes) });
          break;
        case 'item_completed': {
          const item = itemOf((p.item ?? {}) as Json);
          if (item.type === 'userMessage') asks(wordsOf(item.content));
          else if (item.type === 'agentMessage' || item.type === 'plan') says(str(item.text), item.phase);
          else if (item.type === 'reasoning') {
            const text = thoughtsOf(item);
            if (text) put({ type: 'thinking', text: capText(text, TEXT_MAX) });
          } else if (item.type === 'contextCompaction') r.compacted = true;
          else if (item.type === 'subAgentActivity') {
            if (item.kind === 'started') spawned(item.agentThreadId, str(item.id), agentName(item.agentPath));
          } else {
            over(item);
            if (item.tool === 'spawnAgent') for (const id of (item.receiverThreadIds ?? []) as string[]) spawned(id, item.id, '');
          }
          break;
        }
        case 'response_item': {
          const made = callOf(p, cwd);
          if (made && p.call_id) {
            calls.push({ callId: p.call_id, name: made.name, stepText: describeTool(made.name, made.input).slice(0, 200), since: at, ...(made.show ? { shown: true } : {}) });
            if (made.show) call(p.call_id, made.name, made.input);
            turn.said();
          } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
            const open = calls.find((c) => c.callId === p.call_id && !c.behind);
            if (!open) break;
            const { text, ok, exitCode } = outputOf(p.output);
            const runsOn = open.name === 'Bash' && /^Process running with session ID/m.test(text.slice(0, 500));
            if (runsOn) open.behind = true;
            else calls = calls.filter((c) => c !== open);
            if (!open.shown && !SILENT.has(open.name)) call(open.callId, open.name, {});
            if (!SILENT.has(open.name)) put({ type: 'tool_result', callId: open.callId, ok, text: runsOn ? 'It runs on in the background.' : capText(text, TOOL_TEXT_MAX), ...(exitCode && open.name === 'Bash' ? { exitCode } : {}) });
            thinksSince = at;
          }
          break;
        }
      }
    } catch (error) {
      if (fresh) r.unreadable.push({ at, n, line: failedOn(type, error) }); // the lines after it still count
    }
  }
  const runs = calls.filter((c) => !c.behind).at(-1);
  const step = !inTurn ? null : runs ? { text: runs.stepText, since: runs.since } : { text: 'Thinking', since: thinksSince };
  return { ...r, state: { lastAt, inTurn, step, calls, seenKeys: appendSeenKeys(initial.seenKeys, added), lines: turn.state } };
}

/* ---------- the files ---------- */

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE = /^rollout-.*?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[^.]*)?\.jsonl$/;

// "rollout-2026-12-22T10-00-00-<thread>.jsonl", with "_<part>" behind the thread where Codex began a new file for it.
export const threadOf = (file: string): string | null => FILE.exec(path.basename(file))?.[1] ?? null;

const subdirs = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)).sort().reverse();
  } catch {
    return [];
  }
};

// The day of a thread stands in its id (UUIDv7), and its file lies in the folder of that day, by the Mac's own clock.
function daysOf(home: string, id: string): string[] {
  const sessions = path.join(home, 'sessions');
  if (id[14] !== '7') return subdirs(sessions).flatMap(subdirs).flatMap(subdirs);
  const ms = parseInt(id.replaceAll('-', '').slice(0, 12), 16);
  return [0, 1, -1].map((days) => {
    const d = new Date(ms + days * 86_400_000);
    return path.join(sessions, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  });
}

const found = new Map<string, string>(); // home and thread -> its file

// The file of a thread, the newest where it has several. Null: there is none that can be read (Codex packs old ones).
export function codexFile(home: string, id: string): string | null {
  if (!THREAD.test(id)) return null;
  const key = `${home} ${id}`;
  const known = found.get(key);
  if (known && fs.existsSync(known)) return known;
  for (const day of daysOf(home, id)) {
    let names: string[];
    try {
      names = fs.readdirSync(day);
    } catch {
      continue;
    }
    const name = names.filter((f) => threadOf(f) === id).sort().at(-1);
    if (!name) continue;
    found.set(key, path.join(day, name));
    return path.join(day, name);
  }
  return null;
}

export interface CodexHead {
  id: string;
  cwd: string;
  parent: string | null; // the thread that started it: it is an agent
  title: string | null;
  model: string | null;
}

const heads = new Map<string, CodexHead>(); // of files that say all of it: these lines do not change

// Whose a file is, and its first words. Null: nothing of a thread stands there yet.
export async function codexHead(file: string): Promise<CodexHead | null> {
  const known = heads.get(file);
  if (known) return known;
  const handle = await fs.promises.open(file, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = text.slice(0, text.lastIndexOf('\n') + 1).split('\n');
    let meta: Json | null = null;
    try {
      meta = JSON.parse(lines[0]!)?.payload ?? null;
    } catch {
      return null;
    }
    if (typeof meta?.id !== 'string') return null;
    const { userPrompts, model } = parseCodexLines(lines.slice(1), BLANK(new Date(0).toISOString()), 'replace', '/');
    const title = userPrompts[0]?.trim().replace(/[^\S\n]+/g, ' ').replace(/\s*\n\s*/g, '\n').slice(0, 200) || null;
    const parent = meta.parent_thread_id ?? meta.source?.subagent?.thread_spawn?.parent_thread_id ?? (meta.source?.subagent ? meta.session_id : null);
    const head = { id: meta.id, cwd: str(meta.cwd), parent: typeof parent === 'string' ? parent : null, title, model };
    if (title && model) heads.set(file, head);
    return head;
  } finally {
    await handle.close();
  }
}

// The threads of an account that a person talks to, newest first.
export async function codexThreads(home: string): Promise<(CodexHead & { file: string; mtime: Date })[]> {
  const files = subdirs(path.join(home, 'sessions')).flatMap(subdirs).flatMap(subdirs).flatMap((day) => fs.readdirSync(day).filter((f) => FILE.test(f)).sort().reverse().map((f) => path.join(day, f)));
  const all = new Map<string, CodexHead & { file: string; mtime: Date }>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const file = files[next++]!;
      const [head, st] = await Promise.all([codexHead(file), fs.promises.stat(file).catch(() => null)]);
      if (!head || !st || head.parent || !head.title) continue;
      const other = all.get(head.id);
      if (!other || other.mtime < st.mtime) all.set(head.id, { ...head, file, mtime: st.mtime });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return [...all.values()].sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
}

// Reads the recent tail of a thread for import. Strictly read only.
export async function readCodexTranscript(home: string, id: string): Promise<ImportedTranscript | null> {
  const file = codexFile(home, id);
  const handle = file && (await fs.promises.open(file, 'r').catch(() => null));
  if (!file || !handle) return null;
  try {
    const { size, dev, ino, mtime, mtimeMs } = await handle.stat();
    const start = Math.max(0, size - TRANSCRIPT_MAX_BYTES);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start);
    const end = buffer.subarray(0, bytesRead).lastIndexOf(0x0a) + 1; // a line that is not whole yet is left for the follower
    const lines = buffer.subarray(0, end).toString('utf8').split('\n').slice(start ? 1 : 0, -1);
    const parsed = parseCodexLines(lines, BLANK(mtime.toISOString()), 'replace', (await codexHead(file))?.cwd ?? '/');
    const { calls, ...state } = parsed.state;
    return {
      entries: parsed.entries.slice(-TRANSCRIPT_MAX_ITEMS),
      truncated: start > 0 || parsed.entries.length > TRANSCRIPT_MAX_ITEMS,
      userPrompts: parsed.userPrompts,
      model: parsed.model,
      contextTokens: parsed.contextTokens,
      cursor: { file, dev, ino, offset: start + end, ...state, codexCalls: calls, lastActivityMs: mtimeMs },
    };
  } finally {
    await handle.close();
  }
}
