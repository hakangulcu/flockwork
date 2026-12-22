// Which Codex threads are open outside the app. Read only.
// A running Codex holds <CODEX_HOME>/thread-writer-locks/<thread>.lock open while it may write the thread, and the thread's
// session file with it. The lock file can stay behind, so only who has it open counts: lsof says that, and leaves the lock
// alone. Who holds it can be Codex's own server in the background, which several terminals share, and not the terminal: then
// the app knows that the thread is open, but not where.

import fs from 'node:fs';
import path from 'node:path';
import type { Account } from '../../shared/protocol.js';
import { checkOpenFilesWithLsof, isPidAlive, openFilesOf, pidsNamed, realPath, type Process } from './common.js';
import { ownCodexPids } from './codex-client.js';
import { codexFile, codexHead, codexHome, threadOf } from './codex-log.js';
import type { OpenSession } from './types.js';

const RECENT_WRITE_MS = 60_000;
const KNOWN_MS = 15_000; // a look asks lsof again after this, whatever the folders say

export interface CodexPresenceOptions {
  lsofCommand?: string;
  timeoutMs?: number;
  ownPids?: ReadonlySet<number>;
  look?: boolean; // answer from `known` while the files stay as they were
  ownUntil?: ReadonlyMap<string, number>;
}

const lockOf = (home: string, id: string): string => path.join(home, 'thread-writer-locks', `${id}.lock`);

async function signOf(files: readonly string[]): Promise<string> {
  const stats = await Promise.all(files.map((f) => fs.promises.stat(f).catch(() => null)));
  return stats.map((st) => (st ? `${st.size}:${st.mtimeMs}` : '-')).join(' ');
}

// What lsof said last, by thread.
const known = new Map<string, { sign: string; pid: number | null; at: number }>();

export async function codexOpenElsewhereIds(account: Account, realHome: string, ids: readonly string[], opts: CodexPresenceOptions = {}): Promise<Set<string>> {
  const home = codexHome(account, realHome);
  const open = new Set<string>();
  const asks: { id: string; files: string[]; sign: string }[] = [];
  for (const id of new Set(ids)) {
    const file = codexFile(home, id);
    const files = [lockOf(home, id), ...(file ? [file] : [])].filter((f) => fs.existsSync(f));
    if (!files.length) continue;
    const sign = await signOf(files);
    const k = opts.look ? known.get(`${home} ${id}`) : undefined;
    if (k && Date.now() - k.at <= KNOWN_MS && (k.pid !== null ? isPidAlive(k.pid) : k.sign === sign)) {
      if (k.pid !== null) open.add(id);
    } else asks.push({ id, files, sign });
  }
  if (!asks.length) return open;
  const held = await checkOpenFilesWithLsof({ kind: 'files', files: asks.flatMap((a) => a.files) }, { ...opts, ownPids: opts.ownPids ?? ownCodexPids });
  for (const { id, files, sign } of asks) {
    if (held) {
      const pid = files.map((f) => held.get(realPath(f))).find((x) => x !== undefined) ?? null;
      known.set(`${home} ${id}`, { sign, pid, at: Date.now() });
      if (pid !== null) open.add(id);
      continue;
    }
    // lsof did not run: a file that somebody else wrote just now is open.
    const file = codexFile(home, id);
    const ms = file ? fs.statSync(file).mtimeMs : 0;
    if (Date.now() - ms < RECENT_WRITE_MS && ms > (opts.ownUntil?.get(id) ?? -1_000) + 1_000) open.add(id);
  }
  return open;
}

// Codex's commands that open no thread.
const NO_CHAT = /^\S*\bcodex\s+(login|logout|mcp|mcp-server|completion|sandbox|debug|apply|features|help|update|doctor|plugin)\b/;
const RUNS_ONE = /^\S*\bcodex\s+(exec|e|review)\b/;

let asked: { sign: string; at: number; open: (OpenSession & { startedAt: string })[] } = { sign: '', at: 0, open: [] };

// The threads that `codex` processes outside the app have open now, without those of their agents. `codex exec` is one that
// nobody sits at: only when `wanted` says so.
export async function codexOpenSessions(accounts: readonly Account[], realHome: string, processes: readonly Process[], opts: CodexPresenceOptions = {}, wanted: (p: Process) => boolean = () => false): Promise<OpenSession[]> {
  const own = opts.ownPids ?? ownCodexPids;
  const headless = (p: Process): boolean => RUNS_ONE.test(p.command);
  const running = processes.filter((p) => path.basename(p.command.split(' ')[0]!) === 'codex' && !own.has(p.pid) && isPidAlive(p.pid) && !NO_CHAT.test(p.command) && (!headless(p) || wanted(p)));
  if (!running.length) return (asked = { sign: '', at: 0, open: [] }).open;
  const homes = new Map(accounts.map((a) => [realPath(codexHome(a, realHome)), a]));
  const sign = `${running.map((p) => `${p.pid} ${p.startedAt}`).join()} ${await signOf([...homes.keys()].map((h) => path.join(h, 'thread-writer-locks')))}`;
  if (sign === asked.sign && Date.now() - asked.at <= KNOWN_MS) return asked.open;
  const held = await openFilesOf(running.map((p) => p.pid), opts);
  if (!held) throw new Error('lsof did not say which threads codex has open');
  const open: typeof asked.open = [];
  for (const p of running) {
    const { cwd, files } = held.get(p.pid) ?? { cwd: null, files: [] };
    const threads = new Map<string, { account: Account; home: string }>();
    for (const file of files.map(realPath)) {
      const id = /\/thread-writer-locks\/([0-9a-f-]{36})\.lock$/.exec(file)?.[1] ?? threadOf(file);
      const home = [...homes.keys()].find((h) => file.startsWith(`${h}/`));
      if (id && home) threads.set(id, { account: homes.get(home)!, home });
    }
    const here = { pid: p.pid, name: null, where: p.tty ? ('terminal' as const) : ('other_app' as const), headless: headless(p), startedAt: p.startedAt };
    for (const [id, { account, home }] of threads) {
      const file = codexFile(home, id);
      const head = file ? await codexHead(file) : null;
      if (head?.parent) continue;
      open.push({ ...here, sessionId: id, accountId: head ? account.id : null, cwd: head?.cwd || cwd || realHome });
    }
    if (!threads.size && p.tty) open.push({ ...here, sessionId: null, accountId: null, cwd: cwd ?? realHome });
  }
  asked = { sign, at: Date.now(), open };
  return open;
}

// The `codex` processes outside the app that run now. cli: the account's own, which can have another name on disk.
export async function codexOpenSigns(cli: string | null, opts: CodexPresenceOptions = {}): Promise<string[] | null> {
  const own = opts.ownPids ?? ownCodexPids;
  const names = [...new Set(['codex', ...(cli ? [path.basename(realPath(cli))] : [])])].map((n) => n.slice(0, 16).replace(/[^\w-]/g, '\\$&'));
  return (await pidsNamed(names.join('|')))?.filter((pid) => !own.has(pid)).map(String) ?? null;
}

// When the process began that has this thread open (ms). Null: not known.
export function codexOpenSince(id: string): number | null {
  const one = asked.open.find((s) => s.sessionId === id);
  return one ? Date.parse(`${one.startedAt} UTC`) || null : null;
}
