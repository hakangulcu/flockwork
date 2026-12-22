// What the agents of a Claude chat used, from the CLI's own files: <session>/subagents/agent-<id>.jsonl, and the same under
// workflows/<run>/. Agents can use thirty times as much as the chat that leads them, and no turn's end says it. Read only
// from where the last look ended, also while they still work and when nothing tells that they ended.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import { usedBy } from './adapters/claude-common.js';
import type { Used } from './adapters/types.js';

const PIECE = 1024 * 1024; // read at once
const FEW_LINES = 50; // between two pauses

export interface AgentNews {
  file: string;
  to: number; // read up to here
  by: Used[]; // a request once, although the file has it once for each of its parts
}

// readTo: how far a file was read. since: older files are left alone.
export async function* agentNews(sessionFile: string, readTo: (file: string) => number, since: number): AsyncGenerator<AgentNews> {
  const dir = path.join(sessionFile.replace(/\.jsonl$/, ''), 'subagents');
  const names: string[] = await fs.readdir(dir, { recursive: true }).catch(() => []);
  for (const name of names) {
    const agent = /^agent-(.+)\.jsonl$/.exec(path.basename(name))?.[1];
    if (!agent) continue;
    const file = path.join(dir, name);
    const st = await fs.stat(file).catch(() => null);
    if (!st || st.mtimeMs < since) continue;
    const known = readTo(file);
    for (let from = known > st.size ? 0 : known; from < st.size; ) {
      const { lines, to } = await piece(file, from, st.size);
      if (to === from) break; // its last line is not whole yet
      from = to;
      yield { file, to, by: await usedIn(lines, agent) };
    }
  }
}

async function piece(file: string, from: number, size: number): Promise<{ lines: string[]; to: number }> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return { lines: [], to: from };
  try {
    for (let length = PIECE; ; length *= 4) {
      const buf = Buffer.alloc(Math.min(length, size - from));
      const { bytesRead } = await handle.read(buf, 0, buf.length, from);
      const end = buf.subarray(0, bytesRead).lastIndexOf(0x0a) + 1;
      // A line can be longer than a piece.
      if (end || from + length >= size) return { lines: buf.subarray(0, end).toString('utf8').split('\n'), to: from + end };
    }
  } finally {
    await handle.close();
  }
}

async function usedIn(lines: readonly string[], agent: string): Promise<Used[]> {
  const by = new Map<string, Used>();
  for (const [i, line] of lines.entries()) {
    if (i % FEW_LINES === FEW_LINES - 1) await breath();
    if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
    try {
      const l = JSON.parse(line) as { type?: string; message?: Record<string, unknown>; timestamp?: string };
      const used = l.type === 'assistant' && l.timestamp ? usedBy(l.message, l.timestamp) : null;
      const was = used && by.get(used.id);
      if (used) by.set(used.id, { ...used, at: was?.at ?? used.at, output: Math.max(used.output, was?.output ?? 0), agent });
    } catch {
      // Its other lines still count.
    }
  }
  return [...by.values()];
}
