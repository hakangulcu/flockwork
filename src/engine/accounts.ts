// accounts.json in the data folder names the accounts the app uses.
// On every start (and on a rescan from Setup) the engine looks for the CLIs and config folders on this Mac and adds
// the ones accounts.json does not list yet; it never removes or renames what the file holds.
// It only reads folder names here: nothing is ever written into ~/.claude*, ~/.gemini. Grok and Codex are not looked for: the
// user switches them on first (grok-gate.ts, codex-gate.ts), and adds each account.

import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Account, LocalAccountConfig, Provider, RemovedAccount, UnusableAccountFolder } from '../shared/protocol.js';
import { DEFAULT_LOCAL_CONTEXT_WINDOW, DEFAULT_OLLAMA_CONCURRENT, DEFAULT_SERVER_CONCURRENT, validateLocalBaseUrl } from '../shared/local.js';
import { expandHome, realPath } from './adapters/common.js';
import { GEMINI_HOOK_DIRS, GEMINI_RULE_DIRS, GEMINI_TOOL_DIRS, readManagedManifestState, syncSecondaryGeminiConfig, writeAtomic0600, writeManagedManifest } from './adapters/gemini-common.js';
import { nameKey } from './letters.js';

export { realPath };

// Shared items symlinked into ~/.claude when creating a new Claude account with sharing on.
// Never symlink projects/, history.jsonl, or .claude.json (auto-memory prompts and auth/trust desync).
// `sessions` is never linked unless explicitly opted in.
export const CLAUDE_SETTINGS_ITEMS = ['settings.json', 'hooks', 'CLAUDE.md'] as const;
export const CLAUDE_TOOLS_ITEMS = ['skills', 'agents', 'plugins'] as const;
export const CLAUDE_SHARED_ITEMS = [...CLAUDE_SETTINGS_ITEMS, ...CLAUDE_TOOLS_ITEMS] as const;

export const LOCAL_ACCOUNT_MARKER = '.orchestrator-local';

const PROVIDERS: readonly unknown[] = ['claude', 'gemini', 'local', 'grok', 'codex'] satisfies Provider[];
const isProvider = (p: unknown): p is Provider => PROVIDERS.includes(p);

export interface AccountEntry {
  name: string;
  provider: Provider;
  configDir: string | null;
  look: Account['look'];
  local?: LocalAccountConfig;
}

export function normalizeLocalConfig(raw: unknown): LocalAccountConfig {
  if (!raw || typeof raw !== 'object') throw new Error('Local account settings are required.');
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind === 'server' ? 'server' : obj.kind === 'ollama' ? 'ollama' : null;
  if (!kind) throw new Error('Local account kind must be "ollama" or "server".');
  const checked = validateLocalBaseUrl(typeof obj.baseUrl === 'string' ? obj.baseUrl : '');
  if (!checked.ok) throw new Error(checked.error);
  const defaultModel = typeof obj.defaultModel === 'string' ? obj.defaultModel.trim() : '';
  const ctxRaw = typeof obj.contextWindow === 'number' && Number.isFinite(obj.contextWindow) ? Math.round(obj.contextWindow) : DEFAULT_LOCAL_CONTEXT_WINDOW;
  const contextWindow = Math.max(2_048, Math.min(2_000_000, ctxRaw));
  const concDefault = kind === 'ollama' ? DEFAULT_OLLAMA_CONCURRENT : DEFAULT_SERVER_CONCURRENT;
  const concRaw = typeof obj.maxConcurrent === 'number' && Number.isFinite(obj.maxConcurrent) ? Math.round(obj.maxConcurrent) : concDefault;
  const maxConcurrent = Math.max(1, Math.min(64, concRaw));
  return {
    kind,
    baseUrl: checked.baseUrl,
    defaultModel,
    contextWindow,
    maxConcurrent,
    auth: { mode: 'none' },
  };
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

// Claude Code itself was here. A settings.json alone may be of another program: ~/.claude-mem has one.
const usedByClaude = (dir: string): boolean => ['.claude.json', '.credentials.json', 'projects'].some((f) => existsSync(path.join(dir, f)));

// A folder holds a Gemini (agy) config when it is an agy HOME containing .gemini/antigravity-cli or .gemini/config.
const holdsGeminiConfig = (dir: string): boolean =>
  ['antigravity-cli', 'config'].some((f) => isDir(path.join(dir, '.gemini', f)));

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
  if (provider === 'local') {
    const base = path.basename(configDir ?? '').toLowerCase();
    const others: Account['look']['color'][] = ['teal', 'purple', 'gray', 'blue'];
    const hash = base ? [...base].reduce((n, ch) => n + ch.charCodeAt(0), 0) : 0;
    return { color: others[hash % others.length]!, icon: 'server' };
  }
  if (provider === 'gemini') {
    if (!configDir) return { color: 'green', icon: 'star' };
    const base = path.basename(configDir).toLowerCase();
    if (base === '.gemini-personal') return { color: 'teal', icon: 'diamond' };
    const others: Account['look']['color'][] = ['teal', 'purple', 'gray'];
    const hash = [...base].reduce((n, ch) => n + ch.charCodeAt(0), 0);
    return { color: others[hash % others.length]!, icon: 'diamond' };
  }
  if (provider === 'grok') return { color: 'teal', icon: 'diamond' };
  if (provider === 'codex') return { color: 'green', icon: 'circle' };
  if (!configDir) return { color: 'blue', icon: 'briefcase' };
  const base = path.basename(configDir).toLowerCase();
  if (base === '.claude-personal') return { color: 'orange', icon: 'person' };
  const others: Account['look']['color'][] = ['purple', 'gray'];
  const hash = [...base].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  return { color: others[hash % others.length]!, icon: 'circle' };
}

// Picks a distinct look for a newly added secondary account, preferring unused colours across existing accounts.
export function pickNewAccountLook(
  provider: Provider,
  configDir: string | null,
  existing: readonly Pick<AccountEntry, 'look'>[],
): Account['look'] {
  const base = defaultLook(provider, configDir);
  if (!configDir) return base;
  const used = new Set(existing.map((a) => a.look.color));
  if (!used.has(base.color)) return base;
  const palette: Account['look']['color'][] =
    provider === 'local'
      ? ['teal', 'purple', 'gray', 'blue', 'orange', 'green']
      : provider === 'gemini'
        ? ['teal', 'purple', 'orange', 'blue', 'green', 'gray']
        : ['orange', 'purple', 'teal', 'blue', 'green', 'gray'];
  const free = palette.find((c) => !used.has(c));
  return free ? { ...base, color: free } : base;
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
    if (!m || !isDir(dir) || existsSync(path.join(dir, LOCAL_ACCOUNT_MARKER)) || !usedByClaude(dir)) continue;
    const label = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
    found.push({ name: `Claude ${label}`, provider: 'claude', configDir: dir });
  }
  if (cliFound('agy', home, pathEnv)) found.push({ name: 'Gemini', provider: 'gemini', configDir: null });
  for (const name of names) {
    const m = /^\.gemini-(.+)$/.exec(name);
    const dir = path.join(home, name);
    if (!m || !isDir(dir) || !holdsGeminiConfig(dir)) continue;
    const label = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
    found.push({ name: `Gemini ${label}`, provider: 'gemini', configDir: dir });
  }
  return found.map((a) => ({ ...a, look: defaultLook(a.provider, a.configDir) }));
}

// A new account whose Apply was cut off before it was listed: the user never saw it succeed.
function applyUnfinished(provider: Provider, dir: string): boolean {
  try {
    const file = path.join(dir, ...(provider === 'gemini' ? ['.gemini', 'config'] : []), '.orchestrator-managed.json');
    return !!(JSON.parse(readFileSync(file, 'utf8')) as { pending?: unknown } | null)?.pending;
  } catch {
    return false;
  }
}

// The folders named like an account's that detection leaves out although one may be in there. `known`: the keys of the
// accounts the app has or the user removed.
export function unusableAccountFolders(home: string, known: ReadonlySet<string>): UnusableAccountFolder[] {
  let names: string[] = [];
  try {
    names = readdirSync(home).sort();
  } catch {
    return [];
  }
  return names.flatMap((name): UnusableAccountFolder[] => {
    const m = /^\.(claude|gemini)-(.+)$/.exec(name);
    const dir = path.join(home, name);
    if (!m || !isDir(dir)) return [];
    const provider = m[1] as 'claude' | 'gemini';
    if (known.has(normalizedAccountKey({ provider, configDir: dir }, home))) return [];
    const folder = `~/${name}`;
    try {
      accessSync(dir, constants.R_OK | constants.X_OK);
      const inner = path.join(dir, '.gemini');
      if (provider === 'gemini' && isDir(inner)) accessSync(inner, constants.R_OK | constants.X_OK);
    } catch (err) {
      return [{ provider, folder, reason: `${folder} looks like an account but cannot be read (${(err as NodeJS.ErrnoException).code ?? 'unknown error'}).` }];
    }
    if (!applyUnfinished(provider, dir)) {
      if (provider !== 'claude' || !holdsClaudeConfig(dir) || usedByClaude(dir)) return [];
      return [{ provider, folder, reason: `${folder} has a settings.json, but Claude Code was never used in it, so it is not taken as an account. If it is one, add an account named "${m[2]}".` }];
    }
    return [{ provider, folder, reason: `${folder} was not set up completely, so it is not an account yet. Add an account named "${m[2]}" to finish it.` }];
  });
}

export function accountKey(entry: Pick<AccountEntry, 'provider' | 'configDir'>): string {
  return `${entry.provider}:${entry.configDir ?? ''}`;
}

export function accountOfKey(key: string): Pick<AccountEntry, 'provider' | 'configDir'> {
  const at = key.indexOf(':');
  return { provider: key.slice(0, at) as Provider, configDir: key.slice(at + 1) || null };
}

// Canonical key for matching an account regardless of "~", trailing slashes, symlinks, or macOS letter case.
export function normalizedAccountKey(entry: Pick<AccountEntry, 'provider' | 'configDir'>, home: string): string {
  const full = entry.configDir ? realPath(path.resolve(expandHome(entry.configDir, home))) : null;
  if (entry.provider === 'local') {
    return `local:${full ?? ''}`;
  }
  if (entry.provider === 'gemini') {
    const norm = full === realPath(path.resolve(home)) ? null : full;
    return `gemini:${norm ?? ''}`;
  }
  const norm = full === realPath(path.join(home, `.${entry.provider}`)) ? null : full; // ~/.claude, ~/.grok or ~/.codex
  return `${entry.provider}:${norm ?? ''}`;
}

// The same account whatever way accounts.json spells its folder: "~/.claude-personal" / "~/.gemini-personal",
// the full path, or the CLI's default home (~/.claude for Claude, ~ for Gemini, ~/.grok for Grok, ~/.codex for Codex).
export function sameAccount(a: Pick<AccountEntry, 'provider' | 'configDir'>, b: Pick<AccountEntry, 'provider' | 'configDir'>, home: string): boolean {
  if (a.provider !== b.provider) return false;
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
        isProvider(a.provider) &&
        (a.configDir === null || typeof a.configDir === 'string') &&
        !!a.look &&
        typeof a.look.color === 'string' &&
        typeof a.look.icon === 'string',
    );
  } catch {
    return [];
  }
}

// Throws when a folder that is there cannot be the one of an account to add: another program's, or a local model's.
export function assertAccountFolder(provider: 'claude' | 'gemini', full: string, home: string): void {
  const label = full.startsWith(home + path.sep) ? `~/${full.slice(home.length + 1)}` : full;
  if (!isDir(full)) throw new Error(`${label} already exists and is not a folder.`);
  if (existsSync(path.join(full, LOCAL_ACCOUNT_MARKER))) throw new Error(`${label} belongs to a local model. Choose another name.`);
  if (applyUnfinished(provider, full)) return; // the app's own, not finished yet
  if (!(provider === 'gemini' ? holdsGeminiConfig : holdsClaudeConfig)(full)) {
    throw new Error(`${label} already exists and is not a ${provider === 'gemini' ? 'Gemini' : 'Claude'} config folder.`);
  }
}

// Creates a new Claude account folder at `dir` (0700), never overwriting anything that already exists.
// If `dir` already exists, it is used only when it already holds a Claude config, nothing in it is changed,
// and its real on-disk path (exact case/symlinks resolved via realpathSync.native) is returned as `configDir`.
// If creating `projects/` or any symlink fails half-way, removes only the directory this call created.
export function createClaudeAccountFolder(
  dir: string,
  home: string,
  shareSettings: boolean | { settings?: boolean; tools?: boolean; sessions?: boolean },
  ops: { mkdir?: typeof mkdirSync; symlink?: typeof symlinkSync } = {},
): { created: boolean; configDir: string } {
  const mkdir = ops.mkdir ?? mkdirSync;
  const symlink = ops.symlink ?? symlinkSync;
  const full = path.resolve(expandHome(dir, home));
  let exists = false;
  try {
    lstatSync(full);
    exists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (exists) {
    assertAccountFolder('claude', full, home);
    return { created: false, configDir: realPath(full) };
  }
  const choices =
    typeof shareSettings === 'boolean'
      ? { settings: shareSettings, tools: shareSettings, sessions: false }
      : { settings: shareSettings.settings === true, tools: shareSettings.tools === true, sessions: shareSettings.sessions === true };
  mkdir(full, { mode: 0o700 });
  try {
    mkdir(path.join(full, 'projects'), { mode: 0o700 });
    const items: string[] = [
      ...(choices.settings ? CLAUDE_SETTINGS_ITEMS : []),
      ...(choices.tools ? CLAUDE_TOOLS_ITEMS : []),
      ...(choices.sessions ? ['sessions'] : []),
    ];
    const linked: string[] = [];
    if (items.length > 0) {
      const sourceRoot = path.join(home, '.claude');
      for (const item of items) {
        const src = path.join(sourceRoot, item);
        const dst = path.join(full, item);
        if (existsSync(src) && !existsSync(dst)) {
          symlink(src, dst);
          linked.push(item);
        }
      }
      if (linked.length > 0 && !ops.mkdir && !ops.symlink) {
        writeAtomic0600(
          path.join(full, '.orchestrator-managed.json'),
          JSON.stringify({ version: 1, choices, links: linked, setAside: [] }, null, 2) + '\n',
          0o600,
        );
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

// Creates a new Gemini account folder at `dir` (0700, used as agy's HOME), never overwriting anything that already exists.
// If `dir` already exists, it is used only when it already holds a Gemini config, nothing in it is changed,
// and its real on-disk path is returned as `configDir`.
// Never links single files (agy rewrites via temp+rename), never links settings.json or credentials, and always applies hooks.
export function createGeminiAccountFolder(
  dir: string,
  home: string,
  shareSettings: boolean | { settings?: boolean; tools?: boolean },
  ops: { mkdir?: typeof mkdirSync; symlink?: typeof symlinkSync } = {},
): { created: boolean; configDir: string } {
  const mkdir = ops.mkdir ?? mkdirSync;
  const symlink = ops.symlink ?? symlinkSync;
  const full = path.resolve(expandHome(dir, home));
  if (realPath(full) === realPath(path.join(home, '.gemini'))) {
    throw new Error('Cannot use ~/.gemini as a Gemini account folder: configDir is agy\'s HOME (use ~/.gemini-<name> instead).');
  }
  if (realPath(full) === realPath(path.resolve(home))) {
    throw new Error('Cannot create a secondary Gemini account directly in your home folder.');
  }
  let exists = false;
  try {
    lstatSync(full);
    exists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const shareRules = typeof shareSettings === 'boolean' ? shareSettings : shareSettings.settings === true;
  const shareTools = typeof shareSettings === 'boolean' ? shareSettings : shareSettings.tools === true;
  const anyShare = shareRules || shareTools;
  if (exists) {
    assertAccountFolder('gemini', full, home);
    const realDir = realPath(full);
    const existingManifest = readManagedManifestState(realDir);
    if (existingManifest.status === 'missing') {
      writeManagedManifest(realDir, { shareSettings: anyShare, shareRules, shareTools, hashes: {} });
    } else if (
      existingManifest.status === 'ok' &&
      (existingManifest.manifest.shareSettings !== anyShare ||
        existingManifest.manifest.shareRules !== shareRules ||
        existingManifest.manifest.shareTools !== shareTools)
    ) {
      writeManagedManifest(realDir, { ...existingManifest.manifest, shareSettings: anyShare, shareRules, shareTools });
    }
    return { created: false, configDir: realDir };
  }
  mkdir(full, { mode: 0o700 });
  try {
    const dotGemini = path.join(full, '.gemini');
    mkdir(dotGemini, { mode: 0o700 });
    mkdir(path.join(dotGemini, 'antigravity-cli'), { mode: 0o700 });
    mkdir(path.join(dotGemini, 'config'), { mode: 0o700 });

    const sourceRoot = path.join(home, '.gemini');
    const createdLinks: string[] = [];
    const linkDir = (rel: string, track: boolean) => {
      const src = path.join(sourceRoot, rel);
      const dst = path.join(dotGemini, rel);
      if (!isDir(src) || existsSync(dst)) return;
      mkdir(path.dirname(dst), { recursive: true, mode: 0o700 });
      symlink(src, dst);
      if (track) createdLinks.push(rel);
    };
    // Hooks always apply regardless of sharing choices.
    for (const rel of GEMINI_HOOK_DIRS) linkDir(rel, false);
    if (shareRules) {
      for (const rel of GEMINI_RULE_DIRS) linkDir(rel, true);
    }
    if (shareTools) {
      for (const rel of GEMINI_TOOL_DIRS) linkDir(rel, true);
    }
    writeManagedManifest(full, {
      shareSettings: anyShare,
      shareRules,
      shareTools,
      hashes: {},
      ...(createdLinks.length ? { links: createdLinks } : {}),
    });
    syncSecondaryGeminiConfig({ configDir: full }, home);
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

// Creates an isolated config folder for a local model account (0700, with projects/ and no sign-in or settings.json).
export function createLocalAccountFolder(
  dir: string,
  home: string,
  ops: { mkdir?: typeof mkdirSync } = {},
): { created: boolean; configDir: string } {
  const mkdir = ops.mkdir ?? mkdirSync;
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
    if (!existsSync(path.join(full, LOCAL_ACCOUNT_MARKER))) {
      throw new Error(`${label} already exists and is not a local model folder.`);
    }
    return { created: false, configDir: realPath(full) };
  }
  mkdir(full, { mode: 0o700 });
  try {
    mkdir(path.join(full, 'projects'), { mode: 0o700 });
    writeFileSync(path.join(full, LOCAL_ACCOUNT_MARKER), 'orchestrator-local\n', { mode: 0o600 });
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

// A folder of its own for a further Grok account: Grok puts its sign-in, settings and sessions there (GROK_HOME). Empty, as only
// Grok writes into it.
export function createGrokAccountFolder(dir: string, home: string): { created: boolean; configDir: string } {
  const full = path.resolve(expandHome(dir, home));
  const label = `~/${path.basename(full)}`;
  if (existsSync(full)) {
    if (!isDir(full)) throw new Error(`${label} already exists and is not a folder.`);
    const inside = readdirSync(full);
    if (inside.length && !['config.toml', 'auth.json', 'sessions', 'agent-host'].some((f) => inside.includes(f))) throw new Error(`${label} already exists and is not a Grok folder.`);
    return { created: false, configDir: realPath(full) };
  }
  mkdirSync(full, { mode: 0o700 });
  return { created: true, configDir: full };
}

// A folder of its own for a further Codex account, with its sign-in in it: Codex may keep that in the Mac's keychain otherwise,
// where the accounts could not be told apart by their folders.
export function createCodexAccountFolder(dir: string, home: string): { created: boolean; configDir: string } {
  const full = path.resolve(expandHome(dir, home));
  const label = `~/${path.basename(full)}`;
  if (existsSync(full)) {
    if (!isDir(full)) throw new Error(`${label} already exists and is not a folder.`);
    if (!['config.toml', 'auth.json', 'sessions'].some((f) => existsSync(path.join(full, f)))) throw new Error(`${label} already exists and is not a Codex folder.`);
    return { created: false, configDir: realPath(full) };
  }
  mkdirSync(full, { mode: 0o700 });
  writeFileSync(path.join(full, 'config.toml'), 'cli_auth_credentials_store = "file"\n', { mode: 0o600 });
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
  const defaultGeminiDot = realPath(path.join(home, '.gemini'));
  const entries = raw.map((a: Partial<AccountEntry> | null, i): AccountEntry => {
    if (typeof a?.name !== 'string' || !isProvider(a.provider)) {
      throw new Error(`${file}: entry ${i} needs a name and a provider ("claude", "gemini", "local", "grok" or "codex")`);
    }
    const configDir = typeof a.configDir === 'string' ? a.configDir : null;
    if (a.provider === 'gemini' && configDir && realPath(path.resolve(expandHome(configDir, home))) === defaultGeminiDot) {
      throw new Error(
        `${file}: entry ${i} ("${a.name}") sets configDir to ~/.gemini. For Gemini, configDir is agy's HOME folder: use null for the default account or "~/.gemini-<name>" for another account.`,
      );
    }
    if (a.provider === 'local') {
      const local = normalizeLocalConfig(a.local);
      return { name: a.name, provider: 'local', configDir, look: a.look ?? defaultLook('local', configDir), local };
    }
    return { name: a.name, provider: a.provider, configDir, look: a.look ?? defaultLook(a.provider, configDir) };
  });
  const added = detectAccounts(home, pathEnv).filter(
    (d) => !entries.some((e) => sameAccount(e, d, home)) && !hiddenKeys.has(normalizedAccountKey(d, home)) && !(d.configDir && applyUnfinished(d.provider, d.configDir)),
  );
  // A found account whose name is taken gets a number: names stay unique. A folder that a link gives a second name is
  // one account, the default one where it is that (it is found first).
  const listed = raw.length;
  for (const entry of added) {
    if (entries.some((e) => sameAccount(e, entry, home))) continue;
    let name = entry.name;
    for (let n = 2; entries.some((e) => nameKey(e.name) === nameKey(name)); n++) name = `${entry.name} ${n}`;
    entries.push({ ...entry, name });
    raw.push({ ...entry, name });
  }
  if (!had || raw.length > listed) writeJson(file, raw);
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
  else list[i] = { ...list[i], name: entry.name, look: entry.look, ...(entry.local ? { local: entry.local } : {}) };
  writeJson(file, list);
}

// Appends a new account to accounts.json unless the same account is already listed.
export function addAccountEntry(dataDir: string, entry: AccountEntry, home: string): void {
  const file = path.join(dataDir, 'accounts.json');
  const raw = existsSync(file) ? readJson(file) : [];
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const list = raw as Partial<AccountEntry>[];
  const exists = list.some(
    (a) =>
      isProvider(a.provider) &&
      sameAccount({ provider: a.provider, configDir: typeof a.configDir === 'string' ? a.configDir : null }, entry, home),
  );
  if (!exists) {
    list.push(entry);
    writeJson(file, list);
  }
}

// Unlists an account from accounts.json. Never deletes its folder or signs out. Another line can name the same folder
// (one is a link to the other): that account stays. A line the user spelled anew meanwhile goes by its name.
export function removeAccountEntry(dataDir: string, entry: Pick<AccountEntry, 'provider' | 'configDir' | 'name'>, home: string): void {
  const file = path.join(dataDir, 'accounts.json');
  if (!existsSync(file)) return;
  const raw = readJson(file);
  if (!Array.isArray(raw)) throw new Error(`${file} must hold an array of accounts`);
  const list = raw as Partial<AccountEntry>[];
  const same = list.filter((a) => a.provider === entry.provider && sameAccount({ provider: a.provider, configDir: typeof a.configDir === 'string' ? a.configDir : null }, entry, home));
  const exact = same.filter((a) => (typeof a.configDir === 'string' ? a.configDir : null) === entry.configDir);
  const gone = exact.length ? exact : same.filter((a) => a.name === entry.name);
  const kept = list.filter((a) => !gone.includes(a));
  if (kept.length !== list.length) writeJson(file, kept);
}
