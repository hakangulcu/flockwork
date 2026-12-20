// accounts.json in the data folder names the accounts the app uses.
// On every start (and on a rescan from Setup) the engine looks for the CLIs and config folders on this Mac and adds
// the ones accounts.json does not list yet; it never removes or renames what the file holds.
// It only reads folder names here: nothing is ever written into ~/.claude*, ~/.gemini.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Account, Provider, RemovedAccount } from '../shared/protocol.js';
import { expandHome } from './adapters/common.js';
import { nameKey } from './letters.js';

// Shared items symlinked into ~/.claude when creating a new Claude account with "share settings" on.
// Never symlink projects/, history.jsonl, or .claude.json (auto-memory prompts and auth/trust desync).
export const CLAUDE_SHARED_ITEMS = ['sessions', 'settings.json', 'skills', 'agents', 'hooks', 'plugins', 'CLAUDE.md'] as const;

export interface AccountEntry {
  name: string;
  provider: Provider;
  configDir: string | null;
  look: Account['look'];
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// A folder holds a Claude config when it has one of the files Claude Code keeps there.
const holdsClaudeConfig = (dir: string): boolean =>
  ['.claude.json', 'settings.json', '.credentials.json', 'projects'].some((f) => existsSync(path.join(dir, f)));

const findOnPath = (bin: string, pathEnv: string): string | null => {
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, bin);
    if (existsSync(p)) return p;
  }
  return null;
};

// A CLI on PATH or where its own installer puts it (~/.local/bin).
const cliFound = (bin: string, home: string, pathEnv: string): boolean =>
  !!findOnPath(bin, pathEnv) || existsSync(path.join(home, '.local', 'bin', bin));

// An account's look when accounts.json gives none: by provider and folder, so an account keeps its look
// whatever else the file lists.
export function defaultLook(provider: Provider, configDir: string | null): Account['look'] {
  if (provider === 'gemini') return { color: 'green', icon: 'star' };
  if (!configDir) return { color: 'blue', icon: 'briefcase' };
  const base = path.basename(configDir).toLowerCase();
  if (base === '.claude-personal') return { color: 'orange', icon: 'person' };
  const others: Account['look']['color'][] = ['purple', 'gray'];
  const hash = [...base].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  return { color: others[hash % others.length]!, icon: 'circle' };
}

export function detectAccounts(home: string, pathEnv: string): AccountEntry[] {
  const found: Omit<AccountEntry, 'look'>[] = [];
  if (isDir(path.join(home, '.claude')) || cliFound('claude', home, pathEnv)) found.push({ name: 'Claude', provider: 'claude', configDir: null });
  let names: string[] = [];
  try {
    names = readdirSync(home).sort();
  } catch {
    names = [];
  }
  for (const name of names) {
    const m = /^\.claude-(.+)$/.exec(name);
    const dir = path.join(home, name);
    if (!m || !isDir(dir) || !holdsClaudeConfig(dir)) continue;
    const label = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
    found.push({ name: `Claude ${label}`, provider: 'claude', configDir: dir });
  }
  if (cliFound('agy', home, pathEnv)) found.push({ name: 'Gemini', provider: 'gemini', configDir: null });
  return found.map((a) => ({ ...a, look: defaultLook(a.provider, a.configDir) }));
}

export function accountKey(entry: Pick<AccountEntry, 'provider' | 'configDir'>): string {
  return `${entry.provider}:${entry.configDir ?? ''}`;
}

// Resolves symlinks and exact on-disk letter case (realpathSync.native on macOS APFS).
// When the target does not exist yet, resolves its parent so /var vs /private/var and parent case match.
export function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    const parent = path.dirname(p);
    if (parent !== p) {
      try {
        return path.join(realpathSync.native(parent), path.basename(p));
      } catch {
        // fall through
      }
    }
    return p;
  }
}

// Canonical key for matching an account regardless of "~", trailing slashes, symlinks, or macOS letter case.
export function normalizedAccountKey(entry: Pick<AccountEntry, 'provider' | 'configDir'>, home: string): string {
  if (entry.provider === 'gemini') return 'gemini:';
  const full = entry.configDir ? realPath(path.resolve(expandHome(entry.configDir, home))) : null;
  const norm = full === realPath(path.join(home, '.claude')) ? null : full;
  return `${entry.provider}:${norm ?? ''}`;
}

// The same account whatever way accounts.json spells its folder: "~/.claude-personal", the full path, or ~/.claude
// for the default one. Gemini has one account: agy keeps its own sign-in.
export function sameAccount(a: Pick<AccountEntry, 'provider' | 'configDir'>, b: Pick<AccountEntry, 'provider' | 'configDir'>, home: string): boolean {
  if (a.provider !== b.provider) return false;
  if (a.provider === 'gemini') return true;
  return normalizedAccountKey(a, home) === normalizedAccountKey(b, home);
}

export function parseHiddenAccounts(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

export function parseRemovedAccounts(raw: string | undefined): RemovedAccount[] {
  if (!raw) return new Array<RemovedAccount>();
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a): a is RemovedAccount =>
        !!a &&
        typeof a === 'object' &&
        typeof a.id === 'string' &&
        typeof a.name === 'string' &&
        (a.provider === 'claude' || a.provider === 'gemini') &&
        (a.configDir === null || typeof a.configDir === 'string') &&
        !!a.look &&
        typeof a.look.color === 'string' &&
        typeof a.look.icon === 'string',
    );
  } catch {
    return [];
  }
}

// Creates a new Claude account folder at `dir` (0700), never overwriting anything that already exists.
// If `dir` already exists, it is used only when it already holds a Claude config, nothing in it is changed,
// and its real on-disk path (exact case/symlinks resolved via realpathSync.native) is returned as `configDir`.
// If creating `projects/` or any symlink fails half-way, removes only the directory this call created.
export function createClaudeAccountFolder(
  dir: string,
  home: string,
  shareSettings: boolean,
  ops: { mkdir?: typeof mkdirSync; symlink?: typeof symlinkSync } = {},
): { created: boolean; configDir: string } {
  const mkdir = ops.mkdir ?? mkdirSync;
  const symlink = ops.symlink ?? symlinkSync;
  const full = path.resolve(expandHome(dir, home));
  const label = full.startsWith(home + path.sep) ? `~/${full.slice(home.length + 1)}` : full;
  let exists = false;
  try {
    lstatSync(full);
    exists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (exists) {
    if (!isDir(full)) throw new Error(`${label} already exists and is not a folder.`);
    if (!holdsClaudeConfig(full)) throw new Error(`${label} already exists and is not a Claude config folder.`);
    return { created: false, configDir: realPath(full) };
  }
  mkdir(full, { mode: 0o700 });
  try {
    mkdir(path.join(full, 'projects'), { mode: 0o700 });
    if (shareSettings) {
      const sourceRoot = path.join(home, '.claude');
      for (const item of CLAUDE_SHARED_ITEMS) {
        const src = path.join(sourceRoot, item);
        const dst = path.join(full, item);
        if (existsSync(src) && !existsSync(dst)) symlink(src, dst);
      }
    }
  } catch (err) {
    try {
      rmSync(full, { recursive: true, force: true });
    } catch {
      // keep the original error
    }
    throw err;
  }
  return { created: true, configDir: full };
}

// Reads accounts.json and adds the accounts found on this Mac that it does not list yet (and writes it back if it
// added any, or if there was none). Entries and fields the user wrote stay as they are; hiddenKeys keeps removed
// accounts from being re-added by detection.
export function loadAccountEntries(dataDir: string, home: string, pathEnv: string, hiddenKeys: ReadonlySet<string> = new Set()): AccountEntry[] {
  const file = path.join(dataDir, 'accounts.json');
  const had = existsSync(file);
  const raw: unknown = had ? readJson(file) : [];
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const entries = raw.map((a: Partial<AccountEntry> | null, i): AccountEntry => {
    if (typeof a?.name !== 'string' || (a.provider !== 'claude' && a.provider !== 'gemini')) {
      throw new Error(`${file}: entry ${i} needs a name and a provider ("claude" or "gemini")`);
    }
    const configDir = typeof a.configDir === 'string' ? a.configDir : null;
    return { name: a.name, provider: a.provider, configDir, look: a.look ?? defaultLook(a.provider, configDir) };
  });
  const added = detectAccounts(home, pathEnv).filter(
    (d) => !entries.some((e) => sameAccount(e, d, home)) && !hiddenKeys.has(normalizedAccountKey(d, home)),
  );
  // A found account whose name is taken gets a number: names stay unique.
  for (const entry of added) {
    let name = entry.name;
    for (let n = 2; entries.some((e) => nameKey(e.name) === nameKey(name)); n++) name = `${entry.name} ${n}`;
    entries.push({ ...entry, name });
    raw.push({ ...entry, name });
  }
  if (!had || added.length) writeJson(file, raw);
  return entries;
}

function readJson(file: string): unknown {
  const text = readFileSync(file, 'utf8').trimEnd();
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} is not valid JSON: look at line ${brokenLine(text, String(err))}. Correct it, or move the file away and the app writes a new one.`);
  }
}

// The line where JSON.parse stopped. Its message gives the position, except for an unexpected token (then the first
// lines that end in the same error hold it) and an unexpected end.
function brokenLine(text: string, message: string): number {
  const lines = text.split('\n');
  const at = /at position (\d+)/.exec(message);
  if (at) return text.slice(0, Number(at[1])).split('\n').length;
  const broken = (n: number) => {
    try {
      JSON.parse(lines.slice(0, n).join('\n'));
      return false;
    } catch (err) {
      return String(err).includes('Unexpected token');
    }
  };
  const n = lines.findIndex((_, i) => broken(i + 1));
  return n < 0 ? lines.length : n + 1;
}

function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, file);
}

// Writes one account's name and look into accounts.json, matched by provider and config folder.
// Other entries, and fields the app does not know, stay as they are.
export function updateAccountEntry(dataDir: string, entry: AccountEntry): void {
  const file = path.join(dataDir, 'accounts.json');
  const raw = existsSync(file) ? readJson(file) : [];
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const list = raw as Partial<AccountEntry>[];
  const k = accountKey(entry);
  const i = list.findIndex((a) => a.provider === entry.provider && accountKey({ provider: entry.provider, configDir: typeof a.configDir === 'string' ? a.configDir : null }) === k);
  if (i < 0) list.push(entry);
  else list[i] = { ...list[i], name: entry.name, look: entry.look };
  writeJson(file, list);
}

// Appends a new account to accounts.json unless the same account is already listed.
export function addAccountEntry(dataDir: string, entry: AccountEntry, home: string): void {
  const file = path.join(dataDir, 'accounts.json');
  const raw = existsSync(file) ? readJson(file) : [];
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const list = raw as Partial<AccountEntry>[];
  const exists = list.some(
    (a) => (a.provider === 'claude' || a.provider === 'gemini') && sameAccount({ provider: a.provider, configDir: typeof a.configDir === 'string' ? a.configDir : null }, entry, home),
  );
  if (!exists) {
    list.push(entry);
    writeJson(file, list);
  }
}

// Unlists an account from accounts.json. Never deletes its folder or signs out.
export function removeAccountEntry(dataDir: string, entry: Pick<AccountEntry, 'provider' | 'configDir'>, home: string): void {
  const file = path.join(dataDir, 'accounts.json');
  if (!existsSync(file)) return;
  const raw = readJson(file);
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const list = raw as Partial<AccountEntry>[];
  const kept = list.filter(
    (a) => !(a.provider === entry.provider && sameAccount({ provider: a.provider, configDir: typeof a.configDir === 'string' ? a.configDir : null }, entry, home)),
  );
  if (kept.length !== list.length) writeJson(file, kept);
}
