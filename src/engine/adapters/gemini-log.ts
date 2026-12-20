// What agy writes into the log of a session: the same for a chat and for each subagent, which has a session of its own.
import fs from 'node:fs';
import path from 'node:path';
import type { TranscriptItem } from '../../shared/protocol.js';
import { lineDiff } from './diff.js';
import { serverIn } from './gemini-config.js';
import type { ImportedTranscript, ImportedTranscriptEntry } from './types.js';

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

// The calls of one PLANNER_RESPONSE. `server`: the app's MCP server.
export function callsIn(l: Json, session: string, server: string): Call[] {
  const calls = (Array.isArray(l.tool_calls) ? l.tool_calls : []) as Json[];
  return calls.map((c, i) => ({ callId: `${session}-${l.step_index}-${i}`, name: toolName(c, server), args: (c.args ?? {}) as Json }));
}

// The app's own tools read alike in every chat: mcp__<server>__<tool>.
function toolName(call: Json, appServer: string): string {
  const own = serverIn(appServer);
  const server = (name: unknown) => (name === own ? appServer : name);
  if (call.name === 'call_mcp_tool') return `mcp__${server(call.args?.ServerName)}__${call.args?.ToolName}`;
  return String(call.name).startsWith(`mcp_${own}_`) ? `mcp__${appServer}__${String(call.name).slice(own.length + 5)}` : String(call.name);
}

// The result of a call. The log does not say which call it is of: results come in the order of the calls.
export function resultOf(call: Call, l: Json): TranscriptItem & { type: 'tool_result' } {
  const text = String(l.content ?? '').replace(/^(?:(?:Created|Completed) At:?[^\n]*\n)+/, '');
  const ok = l.status !== 'ERROR' && l.status !== 'CANCELED' && !l.exit_code;
  const said = l.status === 'ERROR' ? String(l.error ?? text) : text;
  const { Path: file, Edits: edits, Target: target, Replacement: replacement, Content: content } = call.args;
  const changes = Array.isArray(edits) ? edits : typeof target === 'string' ? [{ Target: target, Replacement: replacement }] : [];
  const diffs = !ok || typeof file !== 'string' ? [] : typeof content === 'string' ? (call.args.Overwrite ? [] : [lineDiff(file, null, content)]) : changes.map((c: Json) => lineDiff(file, String(c.Target ?? ''), String(c.Replacement ?? '')));
  return { type: 'tool_result', callId: call.callId, ok, text: said || (l.status === 'RUNNING' ? 'It runs on in the background.' : ''), ...(diffs.length ? { diffs } : {}) };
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

// Reads the recent tail of one agy session's transcript_full.jsonl for import. Strictly read only.
export async function readGeminiTranscript(brain: string, sessionId: string, server = 'orchestrator'): Promise<ImportedTranscript | null> {
  if (!sessionId || /[/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..') return null;
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(logOf(brain, sessionId), 'r');
  } catch {
    return null;
  }
  try {
    const { size, mtime } = await handle.stat();
    if (size === 0) return { entries: [], truncated: false, userPrompts: [] };
    let truncated = size > TRANSCRIPT_MAX_BYTES;
    const len = Math.min(size, TRANSCRIPT_MAX_BYTES);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, truncated ? size - TRANSCRIPT_MAX_BYTES : 0);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    if (truncated) lines.shift(); // first line may be cut mid-way

    const entries: ImportedTranscriptEntry[] = [];
    const userPrompts: string[] = [];
    const pending: Call[] = [];
    let lastAt = mtime.toISOString();

    for (const line of lines) {
      const l = parseJson(line);
      if (!l) continue;
      if (typeof l.created_at === 'string' && !Number.isNaN(Date.parse(l.created_at))) lastAt = new Date(l.created_at).toISOString();
      const at = lastAt;

      if (l.type === 'USER_INPUT') {
        const raw = String(l.content ?? '');
        const words = (/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(raw)?.[1] ?? raw).trim();
        if (!words) continue;
        userPrompts.push(words);
        entries.push({ at, item: { type: 'user_text', text: cap(words, TEXT_MAX), from: 'user' } });
      } else if (l.type === 'PLANNER_RESPONSE') {
        if (l.status === 'ERROR') continue;
        if (typeof l.thinking === 'string' && l.thinking.trim()) {
          entries.push({ at, item: { type: 'thinking', text: cap(l.thinking, TEXT_MAX) } });
        }
        if (typeof l.content === 'string' && l.content.trim()) {
          entries.push({ at, item: { type: 'assistant_text', text: cap(l.content, TEXT_MAX) } });
        }
        for (const call of callsIn(l, sessionId, server)) {
          pending.push(call);
          entries.push({ at, item: { type: 'tool_call', callId: call.callId, name: call.name, input: sanitizeValue(call.args), subagentOf: null } });
        }
      } else if (l.type === 'GENERIC') {
        const call = pending.shift();
        if (!call) continue;
        const res = resultOf(call, l);
        entries.push({ at, item: { ...res, text: cap(res.text, TOOL_TEXT_MAX) } });
      }
    }

    if (entries.length > TRANSCRIPT_MAX_ITEMS) {
      truncated = true;
      entries.splice(0, entries.length - TRANSCRIPT_MAX_ITEMS);
    }
    return { entries, truncated, userPrompts };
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

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (truncated)`;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length <= TOOL_TEXT_MAX ? value : `${value.slice(0, TOOL_TEXT_MAX)}…`;
  if (depth >= 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeValue(v, depth + 1));
  const out: Json = {};
  for (const [k, v] of Object.entries(value as Json)) out[k] = sanitizeValue(v, depth + 1);
  return out;
}
