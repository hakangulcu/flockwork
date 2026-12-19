// What agy writes into the log of a session: the same for a chat and for each subagent, which has a session of its own.
import path from 'node:path';
import type { TranscriptItem } from '../../shared/protocol.js';
import { lineDiff } from './diff.js';
import { serverIn } from './gemini-config.js';

type Json = Record<string, any>;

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
