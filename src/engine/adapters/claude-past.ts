// How far back the app reads the session file of a Claude chat, and what became of the agents of that time.
// The CLI writes far more into the file than its chat: a copy of each request (up to 3 MB), pictures twice, lists of tools. On a
// day with many agents that is hundreds of MB, of which the app uses a small part. So only what the app uses counts here, and
// the file is read from its end back, a piece at a time, until the user's last orders are there.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setImmediate as next } from 'node:timers/promises';
import type { TranscriptItem } from '../../shared/protocol.js';
import { BLANK, parseClaudeLines, parsingClaude, type ClaudeParseResult } from './claude-history.js';
import { capText } from './common.js';
import type { ImportedTranscriptEntry } from './types.js';
import { CLAUDE_FILE_LINES } from './unreadable.js';

type Json = Record<string, any>;

const ORDERS = 20; // so many of the user's last ones
const ORDERS_MS = 24 * 60 * 60_000; // and all of the last day before the last line
// The most that is read for that: twice a day of leading 40 agents (212 MB in 14 hours).
const READ_MAX = 768 * 1024 * 1024;
const KEEP_MAX = 64 * 1024 * 1024; // of lines that the app uses: they are in memory together
const PIECE = 1024 * 1024;
const SLICE_MS = 12; // of work before the engine may do something else
const HEAD = 400; // bytes of a line that tell its kind
const TEXT_MAX = 16_000;

// Kinds that say nothing of the chat are left out. One that the app does not know stays: it wants to see those.
const USED = new Set(['user', 'assistant', 'system', 'attachment', 'cost-state', 'queue-operation', 'pr-link']);
const KIND = /^\{"type":"([\w-]+)"/;
const ATTACHED = /"attachment":\{"type":"(?!queued_command")/;
const PICTURE = /"(data|base64)":"[A-Za-z0-9+/=]{2000,}"/g; // the app keeps none of an outside chat

// Lets the engine do something else when this work has gone on for a while.
function pauses(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => (performance.now() - since < SLICE_MS ? undefined : next().then(() => void (since = performance.now())));
}

function unused(head: string): boolean {
  const kind = KIND.exec(head)?.[1];
  return kind && !USED.has(kind) ? CLAUDE_FILE_LINES.has(kind) : ATTACHED.test(head);
}

export interface PastLines {
  lines: string[]; // those that the app uses, oldest first, without pictures
  starts: number[]; // where each begins in the file
  end: number; // where the last whole line ends
  truncated: boolean; // there was more in front of them
}

// The whole lines between two places in a session file, back to the user's last orders.
export async function readPast(handle: fs.FileHandle, from: number, to: number): Promise<PastLines> {
  const lines: string[] = []; // the last one first
  const starts: number[] = [];
  let end = -1;
  let kept = 0;
  let orders = 0;
  let last = 0; // the time of the last line
  // True: this is far enough.
  const take = (buf: Buffer, start: number): boolean => {
    if (!buf.length || unused(buf.toString('latin1', 0, HEAD))) return false;
    const line = buf.toString('utf8').replace(PICTURE, '"$1":""');
    lines.push(line);
    starts.push(start);
    kept += line.length;
    if (line.startsWith('{"type":"pr-link"')) return false; // the CLI repeats it: its time says nothing
    last ||= Date.parse(/"timestamp":"([^"]{1,40})"/.exec(line)?.[1] ?? '') || 0;
    if (!line.includes('"type":"user"') || line.includes('"type":"tool_result"')) return false;
    const [order] = parseClaudeLines([line], BLANK, 'replace').entries;
    return order?.item.type === 'user_text' && ++orders >= ORDERS && Date.parse(order.at) <= last - ORDERS_MS;
  };
  const past = (truncated: boolean): PastLines => ({ lines: lines.reverse(), starts: starts.reverse(), end: Math.max(end, from), truncated });

  const pause = pauses();
  let tail: Buffer[] = []; // the end of a line that begins in an earlier piece
  for (let at = to; at > from; ) {
    const start = Math.max(from, at - PIECE);
    const piece = Buffer.alloc(at - start);
    await handle.read(piece, 0, piece.length, start);
    let upTo = piece.length; // the line that is looked for ends here
    for (;;) {
      const wait = pause();
      if (wait) await wait;
      const cut = upTo > 0 ? piece.lastIndexOf(0x0a, upTo - 1) : -1;
      if (cut < 0) break;
      if (end < 0) end = start + cut + 1; // what comes behind it is not whole yet
      else {
        const line = piece.subarray(cut + 1, upTo);
        if (take(tail.length ? Buffer.concat([line, ...tail]) : line, start + cut + 1)) return past(start + cut + 1 > from);
      }
      tail = [];
      upTo = cut;
    }
    if (end >= 0) tail.unshift(piece.subarray(0, upTo));
    at = start;
    if (at > from && (to - at >= READ_MAX || kept >= KEEP_MAX)) return past(true);
  }
  if (end >= 0) take(Buffer.concat(tail), from);
  return past(false);
}

// As parseClaudeLines, but the engine does something else in between.
export async function parseClaudePast(...of: Parameters<typeof parsingClaude>): Promise<ClaudeParseResult> {
  const work = parsingClaude(...of);
  for (const pause = pauses(); ; ) {
    const r = work.next();
    if (r.done) return r.value;
    const wait = pause();
    if (wait) await wait;
  }
}

/* ---------- the agents of that time ---------- */

// Puts what became of the agents between the lines that the chat has of its past, at its time: when each began, also when it
// was called again, and how it ended. The session file says it of those that the chat started itself; of those of a workflow,
// and of agents of agents, only the files that the CLI keeps of them do. What they did is not read.
export async function withPastAgents(file: string, lines: readonly string[], entries: ImportedTranscriptEntry[]): Promise<ImportedTranscriptEntry[]> {
  const more: ImportedTranscriptEntry[] = [];
  const add = (at: number, item: TranscriptItem) => void (at > 0 && more.push({ at: new Date(at).toISOString(), item }));
  const calls = new Map<string, Json>(); // that started agents -> what they said of them
  const callOf = new Map<string, string>(); // agent, or run of a workflow -> the call that started it
  const runs = new Set<string>(); // the calls that started workflows
  for (const { item } of entries) {
    if (item.type === 'tool_call' && (item.name === 'Agent' || item.name === 'Task')) calls.set(item.callId, (item.input ?? {}) as Json);
    if (item.type === 'subagent' && item.agentId) {
      callOf.set(item.agentId, item.callId);
      runs.add(item.callId);
    }
  }
  const pause = pauses();
  for (const line of lines) {
    const wait = pause();
    if (wait) await wait;
    if (line.includes('<task-notification>') && line.includes('"type":"queue-operation"')) {
      const l = json(line);
      const end = l?.operation === 'enqueue' ? notified(l.content) : null;
      const callId = end && (runs.has(end.callId) ? end.callId : callOf.get(end.id));
      if (callId) add(Date.parse(l!.timestamp), endLine(callId, end));
    } else if (line.includes('"toolUseResult":{') && /"(?:a|resumedA)gentId":"/.test(line)) {
      const l = json(line);
      const r = l?.toolUseResult;
      const id = r?.agentId ?? r?.resumedAgentId;
      if (typeof id !== 'string') continue;
      if (r.agentId) callOf.set(id, String(l!.message?.content?.[0]?.tool_use_id));
      const callId = callOf.get(id);
      const call = calls.get(callId ?? '');
      if (callId && (r.resumedAgentId || r.status === 'async_launched')) add(Date.parse(l!.timestamp), { type: 'subagent', callId, status: 'started', description: String(call?.description ?? ''), agentId: id, kind: String(call?.subagent_type ?? '') });
    }
  }
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  for (const run of ['', ...[...callOf.keys()].filter((id) => /^wf_[\w-]+$/.test(id))]) {
    for (const a of await agentsIn(run ? path.join(dir, 'workflows', run) : dir)) {
      const by = callOf.get(run || a.parent);
      if (!by || calls.has(a.callId)) continue;
      callOf.set(a.id, a.callId);
      add(a.from, { type: 'tool_call', callId: a.callId, name: 'Agent', input: { description: a.job, subagent_type: a.kind }, subagentOf: by });
      add(a.from, { type: 'subagent', callId: a.callId, status: 'started', description: a.job, agentId: a.id, kind: a.kind });
      if (a.over) add(Math.max(a.to, a.from + 1), { type: 'subagent', callId: a.callId, status: 'done', description: '', ...(a.text ? { text: a.text } : {}) });
    }
  }
  return between(entries, more);
}

interface PastAgent {
  id: string;
  callId: string;
  parent: string;
  kind: string;
  job: string;
  depth: number;
  from: number;
  to: number;
  over: boolean;
  text: string;
}

async function agentsIn(dir: string): Promise<PastAgent[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const results = new Map<string, string>();
  if (names.includes('journal.jsonl'))
    for (const line of (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8').catch(() => '')).split('\n')) {
      const l = line.includes('"type":"result"') ? json(line) : null;
      if (l) results.set(String(l.agentId), capText(typeof l.result === 'string' ? l.result : JSON.stringify(l.result ?? ''), TEXT_MAX));
    }
  const word = (x: unknown) => (typeof x === 'string' ? x : '');
  const list: PastAgent[] = [];
  for (const name of names) {
    const id = /^agent-(.+)\.meta\.json$/.exec(name)?.[1];
    if (!id) continue;
    const meta = path.join(dir, name);
    const about = json(await fs.readFile(meta, 'utf8').catch(() => ''));
    const [told, wrote] = await Promise.all([meta, path.join(dir, `agent-${id}.jsonl`)].map((f) => fs.stat(f).catch(() => null)));
    if (!about || !told || !wrote) continue;
    const finished = about.finished === true;
    list.push({
      id,
      callId: word(about.toolUseId) || id,
      parent: word(about.parentAgentId),
      kind: word(about.agentType),
      job: word(about.description),
      depth: Number(about.spawnDepth) || 1,
      from: Math.min(told.mtimeMs, wrote.birthtimeMs || wrote.mtimeMs),
      to: finished ? Math.min(told.mtimeMs, wrote.mtimeMs) : wrote.mtimeMs,
      over: finished || results.has(id),
      text: results.get(id) ?? '',
    });
  }
  return list.sort((a, b) => a.depth - b.depth || a.from - b.from);
}

// What the session file says of an agent, a workflow or a command that ended behind the turn.
export function notified(content: unknown): { id: string; callId: string; status: 'done' | 'failed' | 'stopped'; text: string } | null {
  if (typeof content !== 'string' || !content.startsWith('<task-notification>')) return null;
  const word = (tag: string) => new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(content)?.[1] ?? '';
  const status = word('status');
  const why = /<summary>[^<]*?" failed: ([^]*?)<\/summary>/.exec(content)?.[1] ?? ''; // of an agent that an error ended, which has no result
  return status ? { id: word('task-id'), callId: word('tool-use-id'), status: status === 'completed' ? 'done' : /^(killed|stopped)$/.test(status) ? 'stopped' : 'failed', text: capText(/<result>([^]*)<\/result>/.exec(content)?.[1] || why, TEXT_MAX) } : null;
}

// The commands and agents that these lines say ended behind a turn, by the id of the CLI.
export const commandsOver = (lines: readonly string[]): string[] =>
  lines.flatMap((line) => {
    const l = line.includes('<task-notification>') && line.includes('"type":"queue-operation"') ? json(line) : null;
    return (l?.operation === 'enqueue' && notified(l.content)?.id) || [];
  });

// How the agent of a call ended, as its line in the transcript.
export const endLine = (callId: string, { status, text }: { status: 'done' | 'failed' | 'stopped'; text: string }): TranscriptItem => ({
  type: 'subagent',
  callId,
  status: status === 'done' ? 'done' : 'failed',
  description: '',
  ...(text ? { text } : {}),
  ...(status === 'stopped' ? { stopped: true as const } : {}),
});

// The others at their time. In the same millisecond a report comes before what it wakes the chat to do, and a start behind the
// line that says it.
function between(entries: ImportedTranscriptEntry[], more: ImportedTranscriptEntry[]): ImportedTranscriptEntry[] {
  const ends = ({ item }: ImportedTranscriptEntry) => item.type === 'subagent' && item.status !== 'started';
  more.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || Number(ends(b)) - Number(ends(a)));
  const out: ImportedTranscriptEntry[] = [];
  let n = 0;
  for (const e of entries) {
    for (; n < more.length && (more[n]!.at < e.at || (more[n]!.at === e.at && ends(more[n]!))); n++) out.push(more[n]!);
    out.push(e);
  }
  return [...out, ...more.slice(n)];
}

function json(line: string): Json | null {
  try {
    return JSON.parse(line) as Json;
  } catch {
    return null;
  }
}
