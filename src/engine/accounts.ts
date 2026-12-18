// accounts.json in the data folder names the accounts the app uses.
// If it is missing, the engine detects the accounts on this Mac and writes the file so the user can rename them.
// It only reads folder names here: nothing is ever written into ~/.claude*, ~/.gemini.

import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Account, Provider } from '../shared/protocol.js';

export interface AccountEntry {
  name: string;
  provider: Provider;
  configDir: string | null;
  look: Account['look'];
}

const COLORS: Account['look']['color'][] = ['blue', 'orange', 'green', 'purple', 'gray'];
const ICONS: Account['look']['icon'][] = ['briefcase', 'person', 'star', 'circle'];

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

export function detectAccounts(home: string, pathEnv: string): AccountEntry[] {
  const found: Omit<AccountEntry, 'look'>[] = [];
  if (isDir(path.join(home, '.claude'))) found.push({ name: 'Claude', provider: 'claude', configDir: null });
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
  if (findOnPath('agy', pathEnv) || existsSync(path.join(home, '.local', 'bin', 'agy'))) {
    found.push({ name: 'Gemini', provider: 'gemini', configDir: null });
  }
  return found.map((a, i) => ({ ...a, look: { color: COLORS[i % COLORS.length]!, icon: ICONS[i % ICONS.length]! } }));
}

export function accountKey(entry: Pick<AccountEntry, 'provider' | 'configDir'>): string {
  return `${entry.provider}:${entry.configDir ?? ''}`;
}

// Reads accounts.json, or detects the accounts and writes it.
export function loadAccountEntries(dataDir: string, home: string, pathEnv: string): AccountEntry[] {
  const file = path.join(dataDir, 'accounts.json');
  if (existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
    return raw.map((a: Partial<AccountEntry>, i): AccountEntry => {
      if (typeof a.name !== 'string' || (a.provider !== 'claude' && a.provider !== 'gemini')) {
        throw new Error(`${file}: entry ${i} needs a name and a provider ("claude" or "gemini")`);
      }
      return {
        name: a.name,
        provider: a.provider,
        configDir: typeof a.configDir === 'string' ? a.configDir : null,
        look: a.look ?? { color: COLORS[i % COLORS.length]!, icon: ICONS[i % ICONS.length]! },
      };
    });
  }
  const entries = detectAccounts(home, pathEnv);
  writeFileSync(file, JSON.stringify(entries, null, 2) + '\n');
  return entries;
}

// Writes one account's name and look into accounts.json, matched by provider and config folder.
// Other entries, and fields the app does not know, stay as they are.
export function updateAccountEntry(dataDir: string, entry: AccountEntry): void {
  const file = path.join(dataDir, 'accounts.json');
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown) : [];
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const list = raw as Partial<AccountEntry>[];
  const k = accountKey(entry);
  const i = list.findIndex((a) => a.provider === entry.provider && accountKey({ provider: entry.provider, configDir: typeof a.configDir === 'string' ? a.configDir : null }) === k);
  if (i < 0) list.push(entry);
  else list[i] = { ...list[i], name: entry.name, look: entry.look };
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n');
  renameSync(tmp, file);
}
