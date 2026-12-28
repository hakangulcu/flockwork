// What agy writes into the log of a session: the same for a chat and for each subagent, which has a session of its own.
import fs from 'node:fs';
import path from 'node:path';
import { describeTool } from '../../shared/describe.js';
import { INTERRUPTED_THERE } from '../../shared/cuts.js';
import { exitCode } from '../../shared/checks.js';
import { behindNotes } from '../../shared/own-words.js';
import type { TranscriptItem } from '../../shared/protocol.js';
import { appendSeenKeys, capOutput, capText, lineHash, sanitizeValue } from './common.js';
import { lineDiff } from './diff.js';
import { serverIn } from './gemini-config.js';
import type { FollowCursor, ImportedTranscript, ImportedTranscriptEntry, Used } from './types.js';
import { AGY_LOG_LINES, NOT_JSON, TurnLines, failedOn, type TurnState, type UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

const TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_MAX_ITEMS = 500;
const TOOL_TEXT_MAX = 4_000;
const TEXT_MAX = 16_000;
const PARALLEL_DIRS = 16;

export interface Call {
  callId: string;
  name: string;
  args: Json;
}

export const logOf = (brain: string, session: string): string => path.join(brain, session, '.system_generated/logs/transcript_full.jsonl');

// The calls of one PLANNER_RESPONSE. `server`: the app's MCP server; `theirs`: the user's, as far as they are known.
export function callsIn(l: Json, session: string, server: string, theirs: readonly string[] = []): Call[] {
  const calls = (Array.isArray(l.tool_calls) ? l.tool_calls : []) as Json[];
  return calls.map((c, i) => ({ callId: `${session}-${l.step_index}-${i}`, name: toolName(c, server, theirs), args: (c.args ?? {}) as Json }));
}

// What the model used for one PLANNER_RESPONSE.
export function usedIn(l: Json, session: string): Used | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (n(l.output_tokens) === null || n(l.input_tokens) === null || n(l.step_index) === null) return null;
  return { id: `${session}-${l.step_index}`, at: typeof l.created_at === 'string' ? l.created_at : new Date().toISOString(), input: l.input_tokens, output: l.output_tokens, cached: n(l.cache_read_tokens) };
}

// The tools of MCP servers read alike in every chat: mcp__<server>__<tool>. agy's log has mcp_<server>_<tool> for those that the model
// has by themselves: that stays where two servers can be meant, and for one that has the name of the app's.
function toolName(call: Json, appServer: string, theirs: readonly string[]): string {
  const own = serverIn(appServer);
  const server = (name: unknown) => (name === own ? appServer : name);
  if (call.name === 'call_mcp_tool') return `mcp__${server(call.args?.ServerName)}__${call.args?.ToolName}`;
  const name = String(call.name);
  const has = (s: string) => name.startsWith(`mcp_${s}_`);
  const its = has(own) ? [own] : theirs.filter(has);
  return its.length === 1 && its[0] !== appServer ? `mcp__${server(its[0])}__${name.slice(its[0]!.length + 5)}` : name;
}

// Did the user say No to a call, in agy's own words (1.6.4)? The command stands in the line too and can have the same words, so
// the other ends count first: nobody answered for 60 s, a rule, a hook.
const DENIED = /^\s*(?:Encountered error in step execution: )?permission check failed for [^]*: user denied permission\b/;
const NOT_BY_HIM = /timed out waiting for user response|is denied by your permission settings|denied by pre-tool hook/;
const deniedByUser = (l: Json, said: string): boolean => l.status === 'ERROR' && DENIED.test(said) && !NOT_BY_HIM.test(said);

// When the step of a line ended, as its text says. Of several calls the next line tells only when that one began.
const completedAt = (l: Json, began: string): string | null => {
  const at = Date.parse(/^Completed At: (\S+)/m.exec(String(l.content ?? '').slice(0, 200))?.[1] ?? '');
  return at >= Date.parse(began) ? new Date(at).toISOString() : null;
};

// The result of a call. The log does not say which call it is of: results come in the order of the calls.
export function resultOf(call: Call, l: Json): TranscriptItem & { type: 'tool_result' } {
  const text = String(l.content ?? '').replace(/^(?:(?:Created|Completed) At:?[^\n]*\n)+/, '');
  const code = l.exit_code ?? exitCode(text);
  const ok = !['ERROR', 'INVALID', 'CANCELED'].includes(l.status) && !code;
  const said = l.status === 'ERROR' || l.status === 'INVALID' ? String(l.error || text) : text;
  const { Path: file, Edits: edits, Target: target, Replacement: replacement, Content: content } = call.args;
  const changes = Array.isArray(edits) ? edits : typeof target === 'string' ? [{ Target: target, Replacement: replacement }] : [];
  const diffs = !ok || typeof file !== 'string' ? [] : typeof content === 'string' ? (call.args.Overwrite ? [] : [lineDiff(file, null, content)]) : changes.map((c: Json) => lineDiff(file, String(c.Target ?? ''), String(c.Replacement ?? '')));
  return { type: 'tool_result', callId: call.callId, ok, text: said || (l.status === 'RUNNING' ? 'It runs on in the background.' : ''), ...(deniedByUser(l, said) ? { refused: true as const } : {}), ...(diffs.length ? { diffs } : {}), ...(typeof code === 'number' && code ? { exitCode: code } : {}) };
}

// Subagent sessions recorded under <brain>/<parent>/.system_generated/subagents/<id>.json: not standalone chats.
export async function geminiSubagentIds(brain: string): Promise<Set<string>> {
  const dirs = (await fs.promises.readdir(brain, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
  const ids = new Set<string>();
  let next = 0;
  const worker = async () => {
    while (next < dirs.length) {
      const d = dirs[next++]!;
      const files = await fs.promises.readdir(path.join(brain, d.name, '.system_generated/subagents')).catch(() => [] as string[]);
      for (const f of files) if (f.endsWith('.json')) ids.add(f.slice(0, -5));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_DIRS, dirs.length) }, worker));
  return ids;
}

export interface GeminiParseState {
  lastAt: string;
  inTurn: boolean;
  step: { text: string; since: string } | null;
  calls: NonNullable<FollowCursor['geminiCalls']>;
  tasks: NonNullable<FollowCursor['tasks']>;
  seenKeys: string[];
  lines?: TurnState;
  failed?: FollowCursor['failed'];
}

export interface GeminiParseResult {
  entries: ImportedTranscriptEntry[];
  unreadable: { at: string; n: number; line: UnreadableLine }[]; // at: the time of the lines around it; n: which of the lines
  userPrompts: string[];
  model: string | null;
  lastTurnAt: string | null;
  state: GeminiParseState;
}

// Parses complete Gemini transcript_full.jsonl lines incrementally, sharing formatting between import and live tailing.
// agy writes a line when its step is done, with the time the step began in it: a step ends when the next one begins, the
// last one at `writtenAt`, the time of the file.
// A turn is over with a word of the model that calls nothing, unless a command or a subagent of it runs on behind it: agy
// goes on by itself when that one's message comes (SYSTEM_MESSAGE). A call that the user cancels, also one that asks for his
// permission, ends the turn: agy writes nothing more until the next prompt. So does his No to one. While another call of the same step
// is open, that one tells. A question that agy gives up by itself ends nothing: the model goes on. After an error agy tries again by itself at first, and no
// line says that it gave up: `failed` holds the error until the model says something, or the next prompt comes.
export function parseGeminiLines(
  lines: readonly string[],
  sessionId: string,
  initial: GeminiParseState,
  mode: 'append' | 'replace',
  server = 'orchestrator',
  writtenAt: string | null = null,
): GeminiParseResult {
  const parsed: { l: Json | null; key: string; n: number }[] = []; // null: not JSON
  for (const [n, raw] of lines.entries()) {
    const trimmed = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const l = parseJson(trimmed);
    if (!l && !trimmed.trim()) continue;
    parsed.push({ l, key: `h:${lineHash(trimmed)}`, n });
  }

  const seenSet = new Set(initial.seenKeys);
  let lastMatchIdx = -1;
  if (mode === 'replace') {
    for (let i = 0; i < parsed.length; i++) {
      if (seenSet.has(parsed[i]!.key)) lastMatchIdx = i;
    }
  }

  let lastAt = initial.lastAt;
  let inTurn = mode === 'replace' ? false : initial.inTurn;
  let step: { text: string; since: string } | null = mode === 'replace' ? null : initial.step ? { ...initial.step } : null;
  const pending: NonNullable<FollowCursor['geminiCalls']> =
    mode === 'replace' ? [] : initial.calls.map((c) => ({ ...c }));
  let tasks = mode === 'replace' ? [] : [...initial.tasks];
  const rawArgsInBatch = new Map<string, Json>();
  const doneAt = (i: number, at: string): string => {
    const next = parsed[i + 1] ? Date.parse(String(parsed[i + 1]!.l?.created_at)) : Date.parse(String(writtenAt));
    return next > Date.parse(at) ? new Date(next).toISOString() : at;
  };

  let failed = mode === 'replace' ? null : (initial.failed ?? null);
  let failedKey: string | null = null; // of its line, when that is one of these

  const unreadable: GeminiParseResult['unreadable'] = [];
  const turn = new TurnLines(AGY_LOG_LINES, mode === 'replace' ? undefined : initial.lines && { ...initial.lines, odd: [...initial.lines.odd] });
  const entries: ImportedTranscriptEntry[] = [];
  const userPrompts: string[] = [];
  const addedKeys: string[] = [];
  let model: string | null = null;
  let lastTurnAt: string | null = null;

  for (let i = 0; i < parsed.length; i++) {
    const { l, key, n } = parsed[i]!;
    let fresh = false;
    try {
      const emit = mode === 'append' ? true : i > lastMatchIdx && !seenSet.has(key);
      fresh = emit;
      if (!seenSet.has(key)) {
        seenSet.add(key);
        addedKeys.push(key);
      }
      if (!l) {
        if (emit) unreadable.push({ at: lastAt, n, line: NOT_JSON });
        continue;
      }
      if (l.type === 'USER_INPUT' && failed) {
        if (mode === 'append' || failedKey) entries.push({ at: failed.at, key: failedKey ?? key, item: { type: 'error', text: failed.text } });
        failed = null;
        turn.begins(); // that is why it has no reply
      }
      // Nothing in the log says that a turn is over whose last word the app could not read: the next prompt does.
      if (l.type === 'USER_INPUT') for (const line of turn.ends()) if (emit) unreadable.push({ at: lastAt, n, line });
      turn.got(l);

      if (typeof l.created_at === 'string' && !Number.isNaN(Date.parse(l.created_at))) lastAt = new Date(l.created_at).toISOString();
      const at = lastAt;
      const seenModel = typeof l.model === 'string' ? l.model : typeof l.model_id === 'string' ? l.model_id : null;
      if (seenModel) model = seenModel;

      if (l.type === 'USER_INPUT') {
        const raw = String(l.content ?? '');
        const words = behindNotes((/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(raw)?.[1] ?? raw).trim()).text;
        if (!words) continue;
        inTurn = true;
        pending.length = 0;
        tasks = [];
        step = { text: 'Thinking', since: at };
        if (emit) {
          userPrompts.push(words);
          entries.push({ at, key, item: { type: 'user_text', text: capText(words, TEXT_MAX), from: 'user' } });
        }
      } else if (l.type === 'PLANNER_RESPONSE') {
        failed = l.status === 'ERROR' ? { at, text: capText(String(l.error || 'The turn ended with an error.'), TEXT_MAX) } : null;
        failedKey = failed && emit ? key : null;
        if (failed) {
          inTurn = true;
          step ??= { text: 'Thinking', since: at };
          continue;
        }
        if (l.status === 'CANCELED') {
          if (emit) entries.push({ at: doneAt(i, at), key, item: { type: 'note', text: INTERRUPTED_THERE } });
          turn.begins();
          inTurn = false;
          pending.length = 0;
          step = null;
          continue;
        }
        if (!inTurn) pending.length = 0; // of a turn that was canceled
        const calls = callsIn(l, sessionId, server);
        const used = usedIn(l, sessionId);
        const first = entries.length;
        if (emit && typeof l.thinking === 'string' && l.thinking.trim()) {
          entries.push({ at, key, item: { type: 'thinking', text: capText(l.thinking, TEXT_MAX) } });
        }
        if (emit && typeof l.content === 'string' && l.content.trim()) {
          entries.push({ at, key, item: { type: 'assistant_text', text: capText(l.content, TEXT_MAX), ...(calls.length || pending.length ? { goesOn: true as const } : {}) } });
        }
        if (calls.length || l.content) turn.said();
        const since = doneAt(i, at); // the call starts once the model has made it
        for (const call of calls) {
          const stepText = describeTool(call.name, call.args).slice(0, 200);
          rawArgsInBatch.set(call.callId, call.args);
          pending.push({
            callId: call.callId,
            name: call.name,
            stepText,
            since,
            args: sanitizeValue(call.args, TEXT_MAX) as Record<string, unknown>,
          });
          if (emit) {
            entries.push({
              at: since,
              key,
              item: { type: 'tool_call', callId: call.callId, name: call.name, input: sanitizeValue(call.args, TOOL_TEXT_MAX), subagentOf: null },
            });
          }
        }
        if (used) for (const e of entries.slice(first)) e.use = used;
        if (calls.length > 0 || pending.length > 0) {
          inTurn = true;
          const last = pending.at(-1)!;
          step = { text: last.stepText, since: last.since };
        } else {
          inTurn = false;
          step = null;
          lastTurnAt = at;
        }
      } else if (l.type === 'GENERIC') {
        const call = pending.shift();
        if (!call) continue;
        const args = rawArgsInBatch.get(call.callId) ?? call.args;
        rawArgsInBatch.delete(call.callId);
        const ended = doneAt(i, at);
        const behind =
          call.name === 'invoke_subagent' ? /"conversationId"\s*:\s*"([\w-]+)"/.exec(String(l.content ?? ''))?.[1] : l.status === 'RUNNING' ? /task id: ([\w/-]+)/.exec(String(l.content ?? ''))?.[1] : undefined;
        if (behind) tasks.push({ id: behind, text: call.stepText, since: call.since });
        const res = resultOf({ callId: call.callId, name: call.name, args }, l);
        const over = l.status === 'CANCELED' || (!!res.refused && (!inTurn || !pending.length));
        if (emit) {
          // One time for both, and none before that of the call: a line that is older than the one before it ends no turn.
          const said = over && completedAt(l, at);
          const then = !said ? ended : said > call.since ? said : call.since;
          entries.push({ at: then, key, item: { ...res, text: capOutput(res.text, TOOL_TEXT_MAX) } });
          if (over && inTurn) entries.push({ at: then, key, item: { type: 'note', text: INTERRUPTED_THERE } });
        }
        if (over) {
          inTurn = false;
          step = null;
          continue;
        }
        inTurn = true;
        step = pending.length ? { text: pending[0]!.stepText, since: pending[0]!.since } : { text: 'Thinking', since: ended };
      } else if (l.type === 'SYSTEM_MESSAGE') {
        const said = String(l.content ?? '');
        const canceled = / sender=system .*content=Subagent "([\w-]+)" has been explicitly canceled/.exec(said)?.[1];
        const from = canceled ?? / sender=([\w/-]+) /.exec(said)?.[1];
        if (!tasks.some((t) => t.id === from)) continue;
        tasks = tasks.filter((t) => t.id !== from);
        if (canceled) continue;
        failed = null;
        if (!inTurn) pending.length = 0;
        inTurn = true; // the model reads it now
        step = { text: 'Thinking', since: at };
      }
    } catch (error) {
      // The lines after it still count.
      if (fresh) unreadable.push({ at: lastAt, n, line: failedOn(l?.type, error) });
    }
  }

  return {
    entries,
    unreadable,
    userPrompts,
    model,
    lastTurnAt,
    state: {
      lastAt,
      inTurn,
      step,
      calls: pending,
      tasks,
      seenKeys: appendSeenKeys(initial.seenKeys, addedKeys),
      lines: turn.state,
      ...(failed ? { failed } : {}),
    },
  };
}

// Reads the recent tail of one agy session's transcript_full.jsonl for import. Strictly read only.
export async function readGeminiTranscript(brain: string, sessionId: string, server = 'orchestrator'): Promise<ImportedTranscript | null> {
  if (!sessionId || /[/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..') return null;
  const file = logOf(brain, sessionId);
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, 'r');
  } catch {
    return null;
  }
  try {
    const { size, dev, ino, mtime, mtimeMs } = await handle.stat();
    const baseCursor = (offset: number, state: GeminiParseState): FollowCursor => ({
      file,
      dev,
      ino,
      offset,
      seenKeys: state.seenKeys,
      lastAt: state.lastAt,
      inTurn: state.inTurn,
      step: state.step,
      geminiCalls: state.calls,
      tasks: state.tasks,
      ...(state.failed ? { failed: state.failed } : {}),
      lastActivityMs: mtimeMs,
    });
    if (size === 0) {
      const empty: GeminiParseState = { lastAt: mtime.toISOString(), inTurn: false, step: null, calls: [], tasks: [], seenKeys: [] };
      return { entries: [], truncated: false, userPrompts: [], cursor: baseCursor(0, empty) };
    }
    let truncated = size > TRANSCRIPT_MAX_BYTES;
    const startPos = truncated ? size - TRANSCRIPT_MAX_BYTES : 0;
    const len = Math.min(size, TRANSCRIPT_MAX_BYTES);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, startPos);
    const slice = buf.subarray(0, bytesRead);
    const end = slice.lastIndexOf(0x0a) + 1;
    // Leave any trailing incomplete line unread so live following picks it up cleanly once terminated.
    const lines = end > 0 ? slice.subarray(0, end).toString('utf8').split('\n') : [];
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (truncated && lines.length) lines.shift(); // first line may be cut mid-way

    const parsed = parseGeminiLines(
      lines,
      sessionId,
      { lastAt: mtime.toISOString(), inTurn: false, step: null, calls: [], tasks: [], seenKeys: [] },
      'replace',
      server,
      mtime.toISOString(),
    );
    const entries = parsed.entries;
    if (entries.length > TRANSCRIPT_MAX_ITEMS) {
      truncated = true;
      entries.splice(0, entries.length - TRANSCRIPT_MAX_ITEMS);
    }
    return {
      entries,
      truncated,
      userPrompts: parsed.userPrompts,
      model: parsed.model,
      cursor: baseCursor(startPos + end, parsed.state),
    };
  } finally {
    await handle.close();
  }
}

const HEAD_BYTES = 64 * 1024;

// What a session is called when agy is not asked: its first message, which is what agy's own list starts from. Null: it has none yet.
export async function firstGeminiPrompt(brain: string, sessionId: string): Promise<string | null> {
  const handle = await fs.promises.open(logOf(brain, sessionId), 'r').catch(() => null);
  if (!handle) return null;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    const { userPrompts } = parseGeminiLines(lines, sessionId, { lastAt: new Date(0).toISOString(), inTurn: false, step: null, calls: [], tasks: [], seenKeys: [] }, 'replace');
    return userPrompts[0]?.trim().replace(/[^\S\n]+/g, ' ').replace(/\s*\n\s*/g, '\n').slice(0, 200) ?? null;
  } finally {
    await handle.close();
  }
}

function parseJson(line: string): Json | null {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
