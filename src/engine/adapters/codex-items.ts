// What Codex says of one step of a turn (an "item"), as the app's transcript shows it. The server and the session files
// write the same items, the files in another spelling (codex-log.ts turns it into this one). The names of the tools are the
// ones that Claude has for the same work, as the window knows them.

import path from 'node:path';
import type { FileDiff, ImageRef, TranscriptItem } from '../../shared/protocol.js';
import { capText, imageNote, sanitizeValue } from './common.js';
import { fromUnified, lineDiff } from './diff.js';

type Json = Record<string, any>;
type ToolResult = Extract<TranscriptItem, { type: 'tool_result' }>;

export const TEXT_MAX = 20_000;

export interface ToolCall {
  callId: string;
  name: string;
  input: Json;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const firstLine = (text: string): string => text.trim().split('\n')[0]!.slice(0, 80);

// The calls of one item: a change of several files is one for each file. Empty: no tool, or nothing is known of it yet.
export function toolCalls(item: Json, cwd: string): ToolCall[] {
  const one = (name: string, input: Json): ToolCall[] => [{ callId: item.id, name, input }];
  switch (item.type) {
    case 'commandExecution': {
      const at = str(item.cwd);
      return one('Bash', { command: str(item.command), ...(at && at !== cwd ? { cwd: at } : {}) });
    }
    case 'fileChange':
      return list(item.changes).map((c, i) => ({ callId: changeId(item.id, i), name: c.kind?.type === 'add' ? 'Write' : 'Edit', input: { file_path: path.resolve(cwd, str(c.path)) } }));
    case 'mcpToolCall':
      return one(`mcp__${item.server}__${item.tool}`, sanitizeValue(item.arguments ?? {}) as Json);
    case 'dynamicToolCall':
      return one(str(item.tool) || 'tool', sanitizeValue(item.arguments ?? {}) as Json);
    case 'webSearch':
      return item.query ? one('WebSearch', { query: str(item.query) }) : []; // known only at its end
    case 'imageView':
      return one('Read', { file_path: str(item.path) });
    case 'imageGeneration':
      return one('ImageGeneration', { prompt: str(item.revisedPrompt) });
    case 'collabAgentToolCall':
      return item.tool === 'spawnAgent'
        ? one('Agent', { description: firstLine(str(item.prompt)), prompt: str(item.prompt), ...(item.model ? { model: item.model } : {}) })
        : one(str(item.tool) || 'agents', { ...(item.prompt ? { message: item.prompt } : {}) });
  }
  return [];
}

const changeId = (id: string, i: number): string => (i ? `${id}:${i}` : id);

// How it ended, one for each call.
export function toolResults(item: Json, cwd: string, saveImage: (mimeType: string, base64: string) => ImageRef | null): ToolResult[] {
  const one = (ok: boolean, text: string, images: ImageRef[] = [], exitCode = 0): ToolResult[] => [
    { type: 'tool_result', callId: item.id, ok, text: capText(text, TEXT_MAX), ...(images.length ? { images } : {}), ...(exitCode ? { exitCode } : {}) },
  ];
  switch (item.type) {
    case 'commandExecution': {
      if (item.status === 'declined') return one(false, 'It was not allowed to run.');
      const code = typeof item.exitCode === 'number' ? item.exitCode : 0;
      const out = str(item.aggregatedOutput);
      return one(item.status !== 'failed' && !code, code ? `Exit code ${code}\n${out}` : out, [], code);
    }
    case 'fileChange': {
      const ok = item.status === 'completed';
      const why = item.status === 'declined' ? 'The change was not allowed.' : 'The change could not be made.';
      return list(item.changes).map((c, i) => ({ type: 'tool_result', callId: changeId(item.id, i), ok, text: ok ? '' : why, ...(ok ? { diffs: [diffOf(c, cwd)] } : {}) }));
    }
    case 'mcpToolCall': {
      const images: ImageRef[] = [];
      const text = list(item.result?.content).map((c) => {
        if (c.type === 'text') return str(c.text);
        if (c.type !== 'image' || typeof c.data !== 'string') return `[${c.type ?? 'something'}]`;
        const kept = saveImage(str(c.mimeType), c.data);
        if (kept) images.push(kept);
        return kept ? '' : imageNote(c.data);
      });
      const failed = item.status === 'failed' || !!item.error || item.result?.isError === true;
      return one(!failed, [str(item.error?.message), ...text].filter(Boolean).join('\n'), images);
    }
    case 'dynamicToolCall':
      return one(item.success !== false && item.status !== 'failed', list(item.contentItems).map((c) => str(c.text)).filter(Boolean).join('\n'));
    case 'webSearch':
    case 'imageView':
      return item.type === 'webSearch' && !item.query ? [] : one(true, '');
    case 'imageGeneration': {
      const kept = str(item.result) ? saveImage('image/png', item.result) : null;
      return one(!!item.result, kept || !item.result ? '' : imageNote(item.result), kept ? [kept] : []);
    }
    case 'collabAgentToolCall':
      return one(item.status !== 'failed', '');
  }
  return [];
}

// A new or a deleted file comes as its text, a changed one as hunks.
function diffOf(change: Json, cwd: string): FileDiff {
  const file = path.resolve(cwd, str(change.path));
  const text = str(change.diff);
  if (change.kind?.type === 'add') return lineDiff(file, null, text);
  if (change.kind?.type === 'delete') return lineDiff(file, text, '');
  return fromUnified(file, text);
}

export function thoughtsOf(item: Json): string {
  const parts = [item.summary, item.content].map((x) => (Array.isArray(x) ? x.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : []));
  return (parts[0]!.length ? parts[0]! : parts[1]!).join('\n\n');
}

// What a message of the user holds, without its images.
export function wordsOf(content: unknown): string {
  return list(content).filter((c) => typeof c.text === 'string').map((c) => c.text).join('\n');
}

// "/root/tests/fix_login" -> "fix login"
export function agentName(agentPath: unknown): string {
  return str(agentPath).split('/').filter(Boolean).at(-1)?.replace(/[_-]+/g, ' ') ?? '';
}
