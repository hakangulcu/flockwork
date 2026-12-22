// The agents of a Codex chat that runs outside the app, at any depth. Each has a session file of its own, like the chat's
// (codex-log.ts); the file of the thread that started it names it. An agent is at work while its last turn has not ended,
// unless its file was last written before the process began that has the chat open now: then that turn ended with an
// earlier process, without a word.

import fs from 'node:fs';
import path from 'node:path';
import { AgentTree } from '../agents.js';
import type { AgentNews } from './claude-outside-agents.js';
import { BLANK, codexFile, parseCodexLines, threadOf, type CodexParseState, type CodexSpawn } from './codex-log.js';
import type { ImportedTranscriptEntry } from './types.js';

type Entry = Pick<ImportedTranscriptEntry, 'at' | 'item'>;

const FIRST_STEPS = 100; // so many of an agent that ran before the app found the chat

interface Thread {
  id: string;
  spawn: CodexSpawn | null; // null: the chat itself
  file: string | null;
  offset: number; // read up to here
  parse: CodexParseState;
  past: Entry[]; // what it did before the app followed the chat
}

export class CodexOutsideAgents {
  readonly tree = new AgentTree(() => this.at);
  readonly lastOrder = undefined; // the tree has heard of each
  wroteMs = 0; // when one of them last wrote anything, by the time of its file
  private readonly home: string;
  private readonly threads: Thread[]; // in the order in which they were started: whoever started one comes before it
  private at = new Date(0).toISOString();
  private takenUp = false;
  private news: AgentNews = { entries: [], unreadable: [], offsets: {}, changed: false };

  constructor(readonly file: string) {
    this.home = path.resolve(file, '../../../../..'); // <home>/sessions/2026/12/22/<file>
    this.threads = [thread(threadOf(file) ?? '', null, file)];
  }

  heard(): void {
    // The chat's own file is read here too.
  }

  // since: when the process began that has the session open. offsets: up to where the transcript has each agent's file;
  // missing: the chat is new here. What was written up to `floor` the app has already.
  async look(since: number, offsets: Record<string, number> | undefined, floor: string | null): Promise<AgentNews> {
    this.news = { entries: [], unreadable: [], offsets: { ...offsets }, changed: false };
    for (const t of this.threads) await this.read(t, offsets, floor); // the list grows while it is gone through
    if (!this.takenUp) this.takeUp(since, offsets === undefined);
    this.takenUp = true;
    return this.news;
  }

  private async read(t: Thread, offsets: Record<string, number> | undefined, floor: string | null): Promise<void> {
    t.file ??= codexFile(this.home, t.id);
    const st = t.file && (await fs.promises.stat(t.file).catch(() => null));
    if (!t.file || !st) return;
    if (t.spawn) this.wroteMs = Math.max(this.wroteMs, st.mtimeMs);
    if (st.size <= t.offset) return;
    const from = t.offset;
    const text = await textOf(t.file, from, st.size);
    t.offset += Buffer.byteLength(text);
    // Lines that the transcript has already only bring the tree up to date.
    const told = offsets?.[t.id] ?? (this.takenUp || offsets ? 0 : Infinity);
    const old = Buffer.from(text).subarray(0, Math.max(0, Math.min(told - from, Buffer.byteLength(text)))).toString('utf8');
    for (const [part, fresh] of [[old, false], [text.slice(old.length), true]] as const) {
      if (!part) continue;
      const agent = t.spawn ? { callId: t.spawn.callId, name: t.spawn.name } : undefined;
      const parsed = parseCodexLines(part.split('\n').slice(0, -1), t.parse, 'append', '/', agent);
      t.parse = parsed.state;
      for (const e of parsed.entries) this.take(t, e, fresh && !(floor && e.at <= floor));
      for (const spawn of parsed.spawns) this.starts(spawn, fresh && !(floor && spawn.at <= floor));
      if (fresh && t.spawn) this.news.unreadable.push(...parsed.unreadable.map((u) => u.line));
    }
    if (t.spawn) this.news.offsets[t.id] = t.offset;
  }

  private starts(spawn: CodexSpawn, fresh: boolean): void {
    if (this.threads.some((t) => t.id === spawn.id)) return;
    const t = thread(spawn.id, spawn, null);
    this.threads.push(t);
    this.take(t, { at: spawn.at, item: { type: 'subagent', callId: spawn.callId, status: 'started', description: spawn.name, agentId: spawn.id } }, fresh);
  }

  private take(t: Thread, { at, item }: Entry, fresh: boolean): void {
    this.at = at;
    if (!t.spawn) {
      // The chat's own lines are in the transcript; here they only say who starts whom, and when it goes on.
      if (item.type === 'user_text' && this.takenUp) this.tree.nextMessage();
      if (item.type !== 'tool_call' && item.type !== 'tool_result') return;
    }
    const changed = this.tree.follow(item);
    this.news.changed ||= changed;
    if (!t.spawn || (item.type === 'subagent' && !changed)) return; // a start or an end that was told already
    if (fresh) this.news.entries.push({ at, item });
    else if (!this.takenUp) t.past.push({ at, item });
  }

  // The first look: those that ended are history. Of those that work, a chat that is new here gets what they did last.
  private takeUp(since: number, isNew: boolean): void {
    for (const t of this.threads) {
      if (!t.spawn) continue;
      const works = this.tree.shown?.find((a) => a.id === t.id)?.state === 'working';
      const alive = works && Date.parse(t.parse.lastAt) >= since;
      if (works && !alive) this.tree.follow({ type: 'subagent', callId: t.spawn.callId, status: 'failed', description: t.spawn.name });
      if (alive && isNew) {
        const isStart = ({ item }: Entry): boolean => item.type === 'subagent' && item.status === 'started';
        const steps = t.past.filter((e) => e.item.type !== 'subagent').slice(-FIRST_STEPS);
        this.news.entries.push(...t.past.filter(isStart).slice(-1), ...steps);
      }
      t.past = [];
    }
    this.tree.nextMessage();
    this.news.changed = true;
  }
}

function thread(id: string, spawn: CodexSpawn | null, file: string | null): Thread {
  return { id, spawn, file, offset: 0, parse: BLANK(spawn?.at ?? new Date(0).toISOString()), past: [] };
}

// From this place on up to the last whole line.
async function textOf(file: string, from: number, to: number): Promise<string> {
  const handle = await fs.promises.open(file, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(to - from), 0, to - from, from);
    return buffer.subarray(0, buffer.subarray(0, bytesRead).lastIndexOf(0x0a) + 1).toString('utf8');
  } finally {
    await handle.close();
  }
}

