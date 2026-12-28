// The calls of a Claude chat as its session file has them: the app's own copy of one that ran outside is cut at 4,000 letters, and does not
// say in which folder and on which branch it stood. Read only, from the end of the file back, and only the lines of these calls.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { IsoTime } from '../../shared/protocol.js';
import { chunksFromEnd, firstTime, linesWith } from './claude-history.js';
import { parseLine } from './common.js';

const READ_MAX = 768 * 1024 * 1024; // of one file

export interface WholeCall {
  input: unknown;
  cwd: string | null;
  branch: string | null;
  at: IsoTime | null; // when the CLI wrote the call, and its result
  over: IsoTime | null;
}

// file: of the chat. agent: the CLI's id of the agent that made these calls; null: the chat did. What is not found is missing.
// since: when nothing older is looked for.
export async function wholeCalls(file: string, agent: string | null, callIds: readonly string[], since = 0): Promise<Map<string, WholeCall>> {
  const found = new Map<string, WholeCall>();
  const own = agent === null ? file : await fileOf(file, agent);
  const handle = own && callIds.length ? await fs.open(own, 'r').catch(() => null) : null;
  if (!handle) return found;
  try {
    const words = callIds.flatMap((id) => ['id', 'tool_use_id'].map((key) => Buffer.from(`"${key}":${JSON.stringify(id)}`)));
    const over = new Map<string, IsoTime | null>();
    let read = 0;
    for await (const here of chunksFromEnd(handle, (await handle.stat()).size)) {
      for (const line of linesWith(words, here)) {
        const m = parseLine(line);
        if (m?.type !== 'assistant' && m?.type !== 'user') continue; // the CLI also keeps copies of what it asked the model
        const said: unknown = m.message?.content;
        if (m.type === 'user') {
          for (const b of Array.isArray(said) ? said : []) if (b?.type === 'tool_result') over.set(b.tool_use_id, textOf(m.timestamp));
          continue;
        }
        for (const b of Array.isArray(said) ? said : []) if (b?.type === 'tool_use' && callIds.includes(b.id)) found.set(b.id, { input: b.input, cwd: textOf(m.cwd), branch: textOf(m.gitBranch), at: textOf(m.timestamp), over: null });
      }
      if (found.size === callIds.length || (read += here.length) > READ_MAX || firstTime(here) < since) break;
    }
    for (const [id, call] of found) call.over = over.get(id) ?? null;
  } finally {
    await handle.close();
  }
  return found;
}

const textOf = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

// An agent has a file of its own, one of a workflow in the folder of that run.
async function fileOf(session: string, agent: string): Promise<string | null> {
  if (!/^[\w-]+$/.test(agent)) return null;
  const dir = path.join(session.replace(/\.jsonl$/, ''), 'subagents');
  const runs = await fs.readdir(path.join(dir, 'workflows')).catch(() => []);
  for (const at of [dir, ...runs.map((r) => path.join(dir, 'workflows', r))]) {
    const file = path.join(at, `agent-${agent}.jsonl`);
    if (await fs.stat(file).catch(() => null)) return file;
  }
  return null;
}
