// Lists the Claude chats already on this Mac for one account, from the CLI's own files. Read only.
//
// <config>/projects/<folder>/<sessionId>.jsonl holds one chat. Files reach hundreds of MB, so only
// the head (folder, first user message) and the tail (latest title lines, latest model) are read.
// Title lines are appended again and again, so the newest one is always near the end.
// <config>/sessions/<pid>.json lists the chats that run right now (terminal and print mode alike);
// its procStart (the process start time, as `ps -o lstart` prints it in UTC) tells a reused pid apart.
// Headless runs of other tools (entrypoint sdk-cli) in temp folders are left out: on this Mac they
// were most of one account's entries and buried the real chats.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Account, ExistingChat } from '../../shared/protocol.js';
import { expandHome, isPidAlive } from './common.js';

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
const TITLE_CHARS = 80;
const PARALLEL_FILES = 16;
const TEMP_FOLDER = /^\/(private\/)?(tmp|var\/folders)\//;

type Json = Record<string, any>;

export async function listClaudeChats(account: Account, home: string, ownPids: ReadonlySet<number>): Promise<ExistingChat[]> {
  const root = account.configDir ? expandHome(account.configDir, home) : path.join(home, '.claude');
  const files = await sessionFiles(path.join(root, 'projects'));
  const running = await runningSessions([path.join(home, '.claude', 'sessions'), path.join(root, 'sessions')], ownPids);

  const chats: ExistingChat[] = [];
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++]!;
      const chat = await readChat(file).catch(() => null);
      if (chat) chats.push({ accountId: account.id, ...chat, openElsewhere: running.has(chat.sessionId) });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_FILES }, worker));
  return chats.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

async function sessionFiles(projectsDir: string): Promise<string[]> {
  const folders = await fs.promises.readdir(projectsDir, { withFileTypes: true }).catch(() => []);
  const lists = await Promise.all(
    folders
      .filter((f) => f.isDirectory())
      .map(async (f) => {
        const dir = path.join(projectsDir, f.name);
        const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
        return names.filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n));
      }),
  );
  return lists.flat();
}

async function runningSessions(dirs: string[], ownPids: ReadonlySet<number>): Promise<Set<string>> {
  const seen = new Set<string>();
  const running = new Set<string>();
  const live: Json[] = [];
  for (const dir of dirs) {
    const real = await fs.promises.realpath(dir).catch(() => null);
    if (!real || seen.has(real)) continue;
    seen.add(real);
    const names = await fs.promises.readdir(real).catch(() => [] as string[]);
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const entry = await fs.promises
        .readFile(path.join(real, name), 'utf8')
        .then((t) => JSON.parse(t) as Json)
        .catch(() => null);
      if (!entry || typeof entry.sessionId !== 'string' || typeof entry.pid !== 'number') continue;
      if (!ownPids.has(entry.pid) && isPidAlive(entry.pid)) live.push(entry);
    }
  }
  const started = await processStartTimes(live.map((e) => e.pid));
  for (const entry of live) {
    const actual = started.get(entry.pid);
    const recorded = typeof entry.procStart === 'string' ? squash(entry.procStart) : null;
    if (!recorded || !actual || recorded === actual) running.add(entry.sessionId);
  }
  return running;
}

// pid -> start time as `ps -o lstart` prints it in UTC; empty when ps fails (then pids are trusted).
function processStartTimes(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return Promise.resolve(new Map());
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-o', 'pid=,lstart=', '-p', [...new Set(pids)].join(',')],
      { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, timeout: 5_000 },
      (_error, stdout) => {
        const times = new Map<number, string>();
        for (const line of String(stdout ?? '').split('\n')) {
          const match = /^\s*(\d+)\s+(.+)$/.exec(line);
          if (match) times.set(Number(match[1]), squash(match[2]!));
        }
        resolve(times);
      },
    );
  });
}

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

async function readChat(file: string): Promise<Omit<ExistingChat, 'accountId' | 'openElsewhere'> | null> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size, mtime } = await handle.stat();
    let headLines: string[];
    let tailLines: string[];
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      headLines = (await readRange(handle, 0, size)).split('\n');
      tailLines = headLines;
    } else {
      headLines = (await readRange(handle, 0, HEAD_BYTES)).split('\n').slice(0, -1); // the last line is cut
      tailLines = (await readRange(handle, size - TAIL_BYTES, TAIL_BYTES)).split('\n').slice(1); // the first is cut
    }

    let cwd: string | null = null;
    let entrypoint: string | null = null;
    let firstMessage: string | null = null;
    for (const line of headLines) {
      const m = parse(line);
      if (!m) continue;
      if (!cwd && typeof m.cwd === 'string') cwd = m.cwd;
      if (!entrypoint && typeof m.entrypoint === 'string') entrypoint = m.entrypoint;
      if (!firstMessage) firstMessage = userText(m);
      if (cwd && entrypoint && firstMessage) break;
    }

    let customTitle: string | null = null;
    let aiTitle: string | null = null;
    let model: string | null = null;
    for (const line of tailLines) {
      // Most lines are tool output; parse only the few kinds this needs.
      if (!line.includes('"type":"custom-title"') && !line.includes('"type":"ai-title"') && !line.includes('"model"') && cwd) continue;
      const m = parse(line);
      if (!m) continue;
      if (!cwd && typeof m.cwd === 'string') cwd = m.cwd;
      if (m.type === 'custom-title' && m.customTitle) customTitle = String(m.customTitle);
      else if (m.type === 'ai-title' && m.aiTitle) aiTitle = String(m.aiTitle);
      else if (m.type === 'assistant' && !m.isSidechain && typeof m.message?.model === 'string' && m.message.model !== '<synthetic>') {
        model = m.message.model;
      }
    }
    if (!cwd) return null;
    if (entrypoint === 'sdk-cli' && TEMP_FOLDER.test(cwd)) return null;

    return {
      sessionId: path.basename(file, '.jsonl'),
      cwd,
      title: customTitle ?? aiTitle ?? (firstMessage ? shorten(firstMessage) : 'Untitled chat'),
      model,
      lastUsedAt: mtime.toISOString(),
    };
  } finally {
    await handle.close();
  }
}

async function readRange(handle: fs.promises.FileHandle, position: number, length: number): Promise<string> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead).toString('utf8');
}

function parse(line: string): Json | null {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// The text of a real user message; command wrappers, tool results and meta lines do not count.
function userText(m: Json): string | null {
  if (m.type !== 'user' || m.isMeta || m.isSidechain) return null;
  const content = m.message?.content;
  let text: string | null = null;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) text = content.find((b) => b?.type === 'text' && typeof b.text === 'string')?.text ?? null;
  if (!text) return null;
  text = text.trim();
  return text && !text.startsWith('<') ? text : null;
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= TITLE_CHARS ? flat : flat.slice(0, TITLE_CHARS - 1).trimEnd() + '…';
}
