// Shared helpers for running Antigravity (`agy`) on one or more Gemini accounts.
// Each extra Gemini account runs with HOME=<configDir> (containing .gemini/{config,antigravity-cli,...}).
// Every agy invocation goes through geminiEnv() here so no path forgets the account's HOME, token storage or shell shim.
// Never reads, copies, links, deletes or logs credentials or tokens (e.g. antigravity-oauth-token-unified).

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { claudeFamily } from '../../shared/models.js';
import type { Account } from '../../shared/protocol.js';
import { gitCommand } from '../git-command.js';
import { gitConfig, NEVER_TIDIES } from '../git-config.js';
import { chatEnv, dropClaudeCodeVars, expandHome, pastProxy, realPath } from './common.js';

type Json = Record<string, any>;

// How much of a limit is used, in whole percent. 100 means that it is full, so never while anything is left.
export function usedPct(leftFraction: number): number {
  const used = Math.min(100, Math.max(0, Math.round((1 - leftFraction) * 100)));
  return leftFraction > 0 ? Math.min(99, used) : used;
}

// agy has one limit for all Gemini models, which is the account's, and one for "Claude and GPT models". What the app calls that
// one when a chat on this model hits it: the Claude family or the model itself. Null: the account's.
export function ownLimitOf(model: string): string | null {
  const name = model.trim().toLowerCase().replace(/\s*\(.*\)$/, '').replace(/\s+/g, '-');
  return /^(claude|gpt)\b/.test(name) ? (claudeFamily(name) ?? name) : null;
}

// Folders under ~/.gemini that hold hooks: always symlinked into secondary accounts when present, whatever the user ticked.
export const GEMINI_HOOK_DIRS = ['config/hooks', 'antigravity-cli/hooks'] as const;

// Folders under ~/.gemini split into "Settings and rules" (GEMINI_RULE_DIRS) and "Skills, plugins and tools" (GEMINI_TOOL_DIRS).
// Never link single files (agy rewrites via temp+rename) and never link settings.json, credentials, conversations or brain.
export const GEMINI_RULE_DIRS = [
  'config/rules',
  'antigravity-cli/rules',
  'rules',
] as const;

export const GEMINI_TOOL_DIRS = [
  'config/plugins',
  'config/skills',
  'antigravity-cli/skills',
  'antigravity-cli/plugins',
  'antigravity-cli/workflows',
  'skills',
] as const;

export const GEMINI_SHARED_DIRS = [...GEMINI_RULE_DIRS, ...GEMINI_TOOL_DIRS] as const;

export const GEMINI_MANAGED_FILES = ['hooks.json', 'mcp_config.json', 'AGENTS.md'] as const;
export type GeminiManagedFile = (typeof GEMINI_MANAGED_FILES)[number];
export const GEMINI_HOME_FILES = ['.zshenv', '.gitconfig'] as const;
export type GeminiHomeFile = (typeof GEMINI_HOME_FILES)[number];
export type GeminiManagedKey = GeminiManagedFile | GeminiHomeFile;

const ALL_MANAGED_KEYS: readonly GeminiManagedKey[] = [...GEMINI_MANAGED_FILES, ...GEMINI_HOME_FILES];
const MANAGED_MANIFEST = '.orchestrator-managed.json';
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');
// Only harmless identity/behaviour keys are written to <account>/.gitconfig for sandboxed git commands (never credentials, URLs, hooks or excludesfile).
const SAFE_GIT_KEY_RE =
  /^(user\.(name|email|useconfigonly)|init\.defaultbranch|pull\.(rebase|ff)|push\.(default|autosetupremote)|core\.(autocrlf|quotepath|ignorecase|filemode)|merge\.conflictstyle|rebase\.(autostash|autosquash)|diff\.(algorithm|colormoved)|branch\.sort|tag\.sort|fetch\.prune|rerere\.enabled)$/;

export interface AppliedBooleanRecord {
  prev: boolean | null; // null = key was absent before Orchestrator set it
}

export interface AppliedSettingsRecord {
  deny: string[];
  ask: string[];
  allow: string[];
  enableTerminalSandbox?: AppliedBooleanRecord;
  allowNonWorkspaceAccess?: AppliedBooleanRecord;
}

export interface ManagedManifest {
  shareSettings: boolean;
  shareRules?: boolean; // "Settings and rules": allow rules, AGENTS.md, rules dirs (defaults to shareSettings for older manifests)
  shareTools?: boolean; // "Skills, plugins and tools": mcp_config.json, plugins/skills/workflows dirs (defaults to shareSettings)
  hashes: Partial<Record<GeminiManagedKey, string>>;
  appliedSettings?: AppliedSettingsRecord;
  createdSettingsJson?: boolean;
  links?: string[]; // relative paths under .gemini/ created by Orchestrator
  setAside?: AsideItem[]; // original files/folders set aside to *.pre-share by Orchestrator
  pending?: unknown; // write-ahead sharing plan persisted before filesystem mutations for crash recovery
}

// A manifest from before links were recorded: every link to ~/.gemini in that folder is the app's.
export const ownsAllLinks = (m: ManagedManifest): boolean =>
  m.shareSettings && m.links === undefined && m.shareRules === undefined && m.shareTools === undefined;

export function resolvedGeminiSharing(manifest: Pick<ManagedManifest, 'shareSettings' | 'shareRules' | 'shareTools'> | null | undefined): {
  settings: boolean;
  tools: boolean;
} {
  if (!manifest) return { settings: false, tools: false };
  const settings = typeof manifest.shareRules === 'boolean' ? manifest.shareRules : manifest.shareSettings === true;
  const tools = typeof manifest.shareTools === 'boolean' ? manifest.shareTools : manifest.shareSettings === true;
  return { settings, tools };
}

export function geminiHome(account: Pick<Account, 'configDir'>, realHome: string): string {
  return account.configDir ? path.resolve(expandHome(account.configDir, realHome)) : path.resolve(realHome);
}

export function isSecondaryGemini(account: Pick<Account, 'configDir'>, realHome: string): boolean {
  if (!account.configDir) return false;
  return realPath(geminiHome(account, realHome)) !== realPath(path.resolve(realHome));
}

export function geminiDotDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiHome(account, realHome), '.gemini');
}

export function geminiConfigDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiDotDir(account, realHome), 'config');
}

export function geminiCliDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiDotDir(account, realHome), 'antigravity-cli');
}

export function geminiBrainDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiCliDir(account, realHome), 'brain');
}

export function geminiConversationsDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiCliDir(account, realHome), 'conversations');
}

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const shortLabel = (p: string, home: string): string => (p.startsWith(home + path.sep) ? `~/${p.slice(home.length + 1)}` : p);

const isPlainObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function writeAtomic0600(file: string, content: string | Buffer, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, content, { mode, flag: 'wx' });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // keep original error
    }
    throw err;
  }
}

/* ---------- shell shim (<account>/.zshenv) & sandbox gitconfig (<account>/.gitconfig) ---------- */

// Placed at <account>/.zshenv with ZDOTDIR=<account>.
// Outside agy's --sandbox: zsh reads it, restores real HOME and user ZDOTDIR, unsets AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
// and sources user's .zshenv; any bash below inherits real HOME.
// Inside agy's --sandbox: <account> is unwritable and <account>/.zshenv is unreadable (zsh skips it silently);
// HOME stays <account>, where only <account>/.gitconfig is readable for safe git identity.
export const ZSHENV_SHIM = [
  '# Orchestrator: restore real HOME and user ZDOTDIR for commands started by agy on a secondary account.',
  'if [[ -n "${ORCHESTRATOR_REAL_HOME:-}" ]]; then',
  '  export HOME="$ORCHESTRATOR_REAL_HOME"',
  'fi',
  'if [[ -n "${ORCHESTRATOR_ORIG_ZDOTDIR+x}" ]]; then',
  '  export ZDOTDIR="$ORCHESTRATOR_ORIG_ZDOTDIR"',
  '  _orch_zshenv="$ZDOTDIR/.zshenv"',
  'else',
  '  unset ZDOTDIR',
  '  _orch_zshenv="$HOME/.zshenv"',
  'fi',
  'unset ORCHESTRATOR_REAL_HOME ORCHESTRATOR_ORIG_ZDOTDIR AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
  '[[ -r "$_orch_zshenv" ]] && source "$_orch_zshenv"',
  'unset _orch_zshenv',
  '',
].join('\n');

function escapeGitValue(val: string): string {
  const clean = val.replace(/\r?\n/g, ' ');
  return `"${clean.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

// Reads only harmless global git identity/behaviour keys from realHome; never reads credentials or URLs.
// Returns formatted gitconfig text for <account>/.gitconfig, or null when no harmless keys exist.
export function buildSafeGitConfigContent(realHome: string, cwd?: string): string | null {
  const candidates = [path.join(realHome, '.gitconfig'), path.join(realHome, '.config', 'git', 'config')];
  let realGitConfigPath: string | null = null;
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.R_OK);
      realGitConfigPath = c;
      break;
    } catch {
      // keep looking
    }
  }
  if (!realGitConfigPath) return null;
  const sections = new Map<string, [string, string][]>();
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, ...gitConfig(NEVER_TIDIES, process.env), HOME: realHome };
    delete env.GIT_CONFIG_GLOBAL;
    delete env.GIT_CONFIG_NOSYSTEM;
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.XDG_CONFIG_HOME;
    const out = execFileSync(gitCommand(), ['config', '--file', realGitConfigPath, '--includes', '--null', '--get-regexp', SAFE_GIT_KEY_RE.source], {
      cwd: cwd ?? realHome,
      env,
      encoding: 'utf8',
      timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const entry of out.split('\0')) {
      if (!entry) continue;
      const nl = entry.indexOf('\n');
      if (nl < 0) continue;
      const fullKey = entry.slice(0, nl).toLowerCase();
      const val = entry.slice(nl + 1);
      if (!SAFE_GIT_KEY_RE.test(fullKey)) continue;
      const dot = fullKey.indexOf('.');
      const sec = fullKey.slice(0, dot);
      const key = fullKey.slice(dot + 1);
      const list = sections.get(sec) ?? [];
      const filtered = list.filter(([k]) => k !== key);
      filtered.push([key, val]);
      sections.set(sec, filtered);
    }
  } catch {
    return null;
  }
  if (!sections.size) return null;
  const lines: string[] = [];
  for (const [sec, pairs] of sections) {
    lines.push(`[${sec}]`);
    for (const [k, v] of pairs) lines.push(`\t${k} = ${escapeGitValue(v)}`);
  }
  return lines.join('\n') + '\n';
}

export interface GeminiEnvOptions {
  forChat?: boolean;
  baseEnv?: NodeJS.ProcessEnv;
}

// Builds the environment for ANY `agy` invocation for `account`.
// Default account (configDir === null): chatEnv() past the user's proxy (never sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE).
// Secondary account: sets HOME=<configDir> and AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true (avoids macOS Keychain Not Found dialog);
// for chat processes also sets ZDOTDIR=<configDir> so <configDir>/.zshenv restores real HOME and unsets AGY_CLI_FORCE_FILE_TOKEN_STORAGE outside --sandbox.
export function geminiEnv(account: Pick<Account, 'configDir'>, realHome: string, opts: GeminiEnvOptions = {}): NodeJS.ProcessEnv {
  const env = pastProxy(opts.baseEnv ? dropClaudeCodeVars({ ...opts.baseEnv }) : chatEnv());
  if (!isSecondaryGemini(account, realHome)) return env;
  const agyHome = geminiHome(account, realHome);
  env.HOME = agyHome;
  env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = 'true';
  if (opts.forChat) {
    env.ORCHESTRATOR_REAL_HOME = realHome;
    if (env.ZDOTDIR !== undefined) env.ORCHESTRATOR_ORIG_ZDOTDIR = env.ZDOTDIR;
    else delete env.ORCHESTRATOR_ORIG_ZDOTDIR;
    env.ZDOTDIR = agyHome;
  }
  return env;
}

/* ---------- managed config syncing (settings.json, hooks.json, mcp_config.json, AGENTS.md, .zshenv, .gitconfig) ---------- */

function parseJsonSafe(raw: string, fileLabel: string): Json {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    throw new Error(`Cannot read ${fileLabel}: it is not valid JSON.`);
  }
  if (!isPlainObject(value)) {
    throw new Error(`Cannot read ${fileLabel}: expected a JSON object.`);
  }
  return value;
}

// Rewrites stdio MCP servers to inherit real HOME and clear AGY_CLI_FORCE_FILE_TOKEN_STORAGE unless the owner set their own values.
export function transformMcpConfig(raw: string, realHome: string, fileLabel = '~/.gemini/config/mcp_config.json'): string {
  const parsed = parseJsonSafe(raw, fileLabel);
  const out: Json = { ...parsed };
  if (isPlainObject(parsed.mcpServers)) {
    const nextServers: Json = {};
    for (const [name, server] of Object.entries(parsed.mcpServers)) {
      if (isPlainObject(server) && typeof server.command === 'string') {
        const existingEnv = isPlainObject(server.env) ? server.env : {};
        nextServers[name] = {
          ...server,
          env: { HOME: realHome, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '', ...existingEnv },
        };
      } else {
        nextServers[name] = server;
      }
    }
    out.mcpServers = nextServers;
  }
  return JSON.stringify(out, null, 2) + '\n';
}

function prefixHookCommand(cmd: string, realHome: string): string {
  const prefix = `unset AGY_CLI_FORCE_FILE_TOKEN_STORAGE; export HOME=${shellQuote(realHome)}; `;
  if (cmd.startsWith(prefix)) return cmd;
  return `${prefix}${cmd}`;
}

function walkHooks(value: unknown, fn: (cmd: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => walkHooks(item, fn));
  if (!isPlainObject(value)) return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'command' && typeof v === 'string' && v.trim()) out[k] = fn(v);
    else out[k] = walkHooks(v, fn);
  }
  return out;
}

// Prefixes every hook command in hooks.json to unset AGY_CLI_FORCE_FILE_TOKEN_STORAGE and restore real HOME (agy runs hooks via /bin/sh).
export function transformHooksConfig(raw: string, realHome: string, fileLabel = '~/.gemini/config/hooks.json'): string {
  const parsed = parseJsonSafe(raw, fileLabel);
  const transformed = walkHooks(parsed, (cmd) => prefixHookCommand(cmd, realHome));
  return JSON.stringify(transformed, null, 2) + '\n';
}

// Checks whether every item in `expected` can be matched to a distinct item in `actual` under `matches` (bipartite matching).
function allEntriesMatched<T>(expected: readonly T[], actual: readonly T[], matches: (e: T, a: T) => boolean): boolean {
  if (expected.length > actual.length) return false;
  const adj: number[][] = expected.map((e) => {
    const hits: number[] = [];
    for (let j = 0; j < actual.length; j++) if (matches(e, actual[j]!)) hits.push(j);
    return hits;
  });
  const matchR = new Array<number>(actual.length).fill(-1);
  const dfs = (u: number, seen: boolean[]): boolean => {
    for (const v of adj[u]!) {
      if (seen[v]) continue;
      seen[v] = true;
      if (matchR[v] === -1 || dfs(matchR[v]!, seen)) {
        matchR[v] = u;
        return true;
      }
    }
    return false;
  };
  for (let u = 0; u < expected.length; u++) {
    if (!dfs(u, new Array<boolean>(actual.length).fill(false))) return false;
  }
  return true;
}

// Compares one hook/group entry verbatim: every field must match (catching enabled: false, shorter timeout, altered matcher, etc.),
// while allowing extra hooks appended inside a matcher group's `hooks` array.
function hookEntrySatisfies(expected: unknown, actual: unknown): boolean {
  if (canonicalJson(expected) === canonicalJson(actual)) return true;
  if (!isPlainObject(expected) || !isPlainObject(actual)) return false;
  if (!Array.isArray(expected.hooks) || !Array.isArray(actual.hooks)) return false;
  const expOtherKeys = Object.keys(expected).filter((k) => k !== 'hooks').sort();
  const actOtherKeys = Object.keys(actual).filter((k) => k !== 'hooks').sort();
  if (expOtherKeys.length !== actOtherKeys.length) return false;
  for (let i = 0; i < expOtherKeys.length; i++) {
    const k = expOtherKeys[i]!;
    if (k !== actOtherKeys[i] || canonicalJson(expected[k]) !== canonicalJson(actual[k])) return false;
  }
  // Every individual hook inside the group must match its whole entry verbatim; extra hooks in `actual.hooks` are fine.
  return allEntriesMatched(expected.hooks, actual.hooks, (e, a) => canonicalJson(e) === canonicalJson(a));
}

function hookContainerSatisfies(expected: Json, actual: Json): boolean {
  // Catch top-level / container-level switches that disable hooks when primary did not set them.
  if (actual.enabled === false && expected.enabled !== false) return false;
  if (actual.disabled === true && expected.disabled !== true) return false;
  for (const [key, expVal] of Object.entries(expected)) {
    if (!(key in actual)) return false;
    const actVal = actual[key];
    if (Array.isArray(expVal)) {
      if (!Array.isArray(actVal)) return false;
      if (!allEntriesMatched(expVal, actVal, hookEntrySatisfies)) return false;
    } else if (isPlainObject(expVal)) {
      if (!isPlainObject(actVal)) return false;
      if (!hookContainerSatisfies(expVal, actVal)) return false;
    } else if (expVal !== actVal) {
      return false;
    }
  }
  return true;
}

function hasAnyHookContent(obj: Json): boolean {
  for (const v of Object.values(obj)) {
    if (Array.isArray(v) && v.length > 0) return true;
    if (isPlainObject(v) && hasAnyHookContent(v)) return true;
  }
  return false;
}

// True when secondary hooks.json is unreadable, invalid JSON, or missing/modifying ANY field of any entry in primary hooks.json.
// Whole entries are compared against the transformed primary entry; extra hooks, groups or events in secondary are allowed.
export function hooksAreWeaker(primaryRaw: string, secondaryRaw: string | null, realHome: string): boolean {
  let primaryParsed: Json;
  try {
    primaryParsed = parseJsonSafe(primaryRaw, 'primary hooks.json');
  } catch {
    return true;
  }
  if (!hasAnyHookContent(primaryParsed)) return false;
  if (secondaryRaw === null) return true;
  let secondaryParsed: Json;
  try {
    secondaryParsed = parseJsonSafe(secondaryRaw, 'secondary hooks.json');
  } catch {
    return true;
  }
  const expected = walkHooks(primaryParsed, (cmd) => prefixHookCommand(cmd, realHome)) as Json;
  return !hookContainerSatisfies(expected, secondaryParsed);
}

const strList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

function parseAppliedSettings(raw: unknown): AppliedSettingsRecord | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: AppliedSettingsRecord = {
    deny: strList(raw.deny),
    ask: strList(raw.ask),
    allow: strList(raw.allow),
  };
  if (isPlainObject(raw.enableTerminalSandbox) && (typeof raw.enableTerminalSandbox.prev === 'boolean' || raw.enableTerminalSandbox.prev === null)) {
    out.enableTerminalSandbox = { prev: raw.enableTerminalSandbox.prev };
  }
  if (isPlainObject(raw.allowNonWorkspaceAccess) && (typeof raw.allowNonWorkspaceAccess.prev === 'boolean' || raw.allowNonWorkspaceAccess.prev === null)) {
    out.allowNonWorkspaceAccess = { prev: raw.allowNonWorkspaceAccess.prev };
  }
  return out;
}

export type ManagedManifestState =
  | { status: 'ok'; manifest: ManagedManifest }
  | { status: 'missing' }
  | { status: 'unreadable' };

export function readManagedManifestState(agyHome: string): ManagedManifestState {
  const file = path.join(agyHome, '.gemini', 'config', MANAGED_MANIFEST);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'unreadable' };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ManagedManifest>;
    if (!isPlainObject(parsed)) return { status: 'unreadable' };
    const hashes: Partial<Record<GeminiManagedKey, string>> = {};
    if (isPlainObject(parsed.hashes)) {
      for (const f of ALL_MANAGED_KEYS) {
        if (typeof parsed.hashes[f] === 'string') hashes[f] = parsed.hashes[f];
      }
    }
    const appliedSettings = parseAppliedSettings(parsed.appliedSettings);
    const links = Array.isArray(parsed.links) ? parsed.links.filter((v): v is string => typeof v === 'string') : undefined;
    const setAside = Array.isArray(parsed.setAside)
      ? parsed.setAside.filter(
          (v): v is AsideItem => !!v && typeof v === 'object' && typeof (v as AsideItem).origPath === 'string' && typeof (v as AsideItem).asidePath === 'string',
        )
      : undefined;
    return {
      status: 'ok',
      manifest: {
        shareSettings: parsed.shareSettings === true,
        ...(typeof parsed.shareRules === 'boolean' ? { shareRules: parsed.shareRules } : {}),
        ...(typeof parsed.shareTools === 'boolean' ? { shareTools: parsed.shareTools } : {}),
        hashes,
        ...(appliedSettings ? { appliedSettings } : {}),
        ...(parsed.createdSettingsJson === true ? { createdSettingsJson: true } : {}),
        ...(links ? { links } : {}),
        ...(setAside ? { setAside } : {}),
        ...(parsed.pending !== undefined ? { pending: parsed.pending } : {}),
      },
    };
  } catch {
    return { status: 'unreadable' };
  }
}

export function readManagedManifest(agyHome: string): ManagedManifest | null {
  const state = readManagedManifestState(agyHome);
  return state.status === 'ok' ? state.manifest : null;
}

function isEmptyJsonContainer(v: unknown): boolean {
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.values(v).every(isEmptyJsonContainer);
  return false;
}

// True when a managed file holds nothing the owner wrote (0 bytes / whitespace, or JSON with no entries).
export function isEmptyManagedContent(key: GeminiManagedKey, raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (key === 'mcp_config.json' || key === 'hooks.json') {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isPlainObject(parsed) && isEmptyJsonContainer(parsed);
    } catch {
      return false;
    }
  }
  return false;
}

export function writeManagedManifest(agyHome: string, manifest: ManagedManifest): void {
  const file = path.join(agyHome, '.gemini', 'config', MANAGED_MANIFEST);
  writeAtomic0600(file, JSON.stringify(manifest, null, 2) + '\n', 0o600);
}

function readTextStrict(file: string, label: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Cannot read ${label}.`);
  }
}

function syncRuleList(primaryList: string[], secondaryList: string[], prevApplied: string[]): { next: string[]; applied: string[] } {
  const prevSet = new Set(prevApplied);
  const primarySet = new Set(primaryList);
  // Keep owner's own rules and still-active rules added by Orchestrator; drop rules Orchestrator added that primary no longer has.
  const kept = secondaryList.filter((r) => !prevSet.has(r) || primarySet.has(r));
  const keptSet = new Set(kept);
  const next = [...kept];
  const applied = prevApplied.filter((r) => primarySet.has(r) && keptSet.has(r));
  const appliedSet = new Set(applied);
  for (const r of primaryList) {
    if (!keptSet.has(r)) {
      next.push(r);
      keptSet.add(r);
      if (!appliedSet.has(r)) {
        applied.push(r);
        appliedSet.add(r);
      }
    }
  }
  return { next, applied };
}

export interface PlannedSettingsSync {
  secondaryFile: string;
  secondaryLabel: string;
  next: Json;
  settingsChanged: boolean;
  nextApplied: AppliedSettingsRecord | undefined;
  appliedChanged: boolean;
}

// Pure read/plan step for <agyHome>/.gemini/antigravity-cli/settings.json: performs NO writes.
export function planSecondarySettingsJson(
  agyHome: string,
  realHome: string,
  shareRules: boolean,
  prevApplied: AppliedSettingsRecord | undefined,
): PlannedSettingsSync {
  const primaryFile = path.join(realHome, '.gemini', 'antigravity-cli', 'settings.json');
  const secondaryFile = path.join(agyHome, '.gemini', 'antigravity-cli', 'settings.json');
  const primaryLabel = '~/.gemini/antigravity-cli/settings.json';
  const secondaryLabel = shortLabel(secondaryFile, realHome);

  const primaryRaw = readTextStrict(primaryFile, primaryLabel);
  const primary = primaryRaw === null ? {} : parseJsonSafe(primaryRaw, primaryLabel);

  const secondaryRaw = readTextStrict(secondaryFile, secondaryLabel);
  const secondary = secondaryRaw === null ? {} : parseJsonSafe(secondaryRaw, secondaryLabel);

  const prev = prevApplied ?? { deny: [], ask: [], allow: [] };
  const pPerms = isPlainObject(primary.permissions) ? primary.permissions : {};
  const sPerms = isPlainObject(secondary.permissions) ? secondary.permissions : {};

  const deny = syncRuleList(strList(pPerms.deny), strList(sPerms.deny), prev.deny);
  const ask = syncRuleList(strList(pPerms.ask), strList(sPerms.ask), prev.ask);
  const allow = syncRuleList(shareRules ? strList(pPerms.allow) : [], strList(sPerms.allow), prev.allow);

  const next: Json = { ...secondary };
  const nextPerms: Json = isPlainObject(secondary.permissions) ? { ...secondary.permissions } : {};
  const applyRuleKey = (key: 'deny' | 'ask' | 'allow', res: { next: string[] }, hadPrevApplied: boolean) => {
    const hadKey = key in nextPerms;
    if (res.next.length > 0) {
      nextPerms[key] = res.next;
    } else if (hadKey) {
      if (hadPrevApplied && strList(sPerms[key]).length > 0) delete nextPerms[key];
      else nextPerms[key] = [];
    }
  };
  applyRuleKey('deny', deny, prev.deny.length > 0);
  applyRuleKey('ask', ask, prev.ask.length > 0);
  applyRuleKey('allow', allow, prev.allow.length > 0);

  if (Object.keys(nextPerms).length > 0) next.permissions = nextPerms;
  else if ('permissions' in secondary && Object.keys(sPerms).length === 0) next.permissions = {};
  else delete next.permissions;

  const nextAppliedRec: AppliedSettingsRecord = { deny: deny.applied, ask: ask.applied, allow: allow.applied };

  if (primary.enableTerminalSandbox === true) {
    if (secondary.enableTerminalSandbox !== true) {
      nextAppliedRec.enableTerminalSandbox = { prev: typeof secondary.enableTerminalSandbox === 'boolean' ? secondary.enableTerminalSandbox : null };
      next.enableTerminalSandbox = true;
    } else if (prev.enableTerminalSandbox) {
      nextAppliedRec.enableTerminalSandbox = prev.enableTerminalSandbox;
    }
  } else if (prev.enableTerminalSandbox && secondary.enableTerminalSandbox === true) {
    if (prev.enableTerminalSandbox.prev === null) delete next.enableTerminalSandbox;
    else next.enableTerminalSandbox = prev.enableTerminalSandbox.prev;
  }

  if (primary.allowNonWorkspaceAccess === false) {
    if (secondary.allowNonWorkspaceAccess !== false) {
      nextAppliedRec.allowNonWorkspaceAccess = { prev: typeof secondary.allowNonWorkspaceAccess === 'boolean' ? secondary.allowNonWorkspaceAccess : null };
      next.allowNonWorkspaceAccess = false;
    } else if (prev.allowNonWorkspaceAccess) {
      nextAppliedRec.allowNonWorkspaceAccess = prev.allowNonWorkspaceAccess;
    }
  } else if (prev.allowNonWorkspaceAccess && secondary.allowNonWorkspaceAccess === false) {
    if (prev.allowNonWorkspaceAccess.prev === null) delete next.allowNonWorkspaceAccess;
    else next.allowNonWorkspaceAccess = prev.allowNonWorkspaceAccess.prev;
  }

  const settingsChanged = canonicalJson(next) !== canonicalJson(secondary);
  const hasApplied =
    nextAppliedRec.deny.length > 0 ||
    nextAppliedRec.ask.length > 0 ||
    nextAppliedRec.allow.length > 0 ||
    !!nextAppliedRec.enableTerminalSandbox ||
    !!nextAppliedRec.allowNonWorkspaceAccess;
  const nextApplied = hasApplied ? nextAppliedRec : undefined;
  const appliedChanged = canonicalJson(prevApplied ?? null) !== canonicalJson(nextApplied ?? null);
  return { secondaryFile, secondaryLabel, next, settingsChanged, nextApplied, appliedChanged };
}

function resolveFollowingSymlinks(p: string): { resolved: string; loop: boolean } {
  let cur = path.resolve(p);
  const seen = new Set<string>();
  for (let i = 0; i < 24; i++) {
    if (seen.has(cur)) return { resolved: realPath(cur), loop: true };
    seen.add(cur);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      return { resolved: realPath(cur), loop: false };
    }
    if (!st.isSymbolicLink()) return { resolved: realPath(cur), loop: false };
    try {
      const target = fs.readlinkSync(cur);
      cur = path.resolve(path.dirname(cur), target);
    } catch {
      return { resolved: realPath(cur), loop: false };
    }
  }
  return { resolved: realPath(cur), loop: true };
}

function isSymlinkToTarget(dst: string, expectedTarget: string): boolean {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dst);
  } catch {
    return false;
  }
  if (!st.isSymbolicLink()) return false;
  try {
    const raw = fs.readlinkSync(dst);
    return realPath(path.resolve(path.dirname(dst), raw)) === realPath(path.resolve(expectedTarget));
  } catch {
    return false;
  }
}

// True when `src` resolves inside `accountRoot`, forms a symlink loop, or has the same real path as `dst`
// (without `dst` already being a normal symlink to `src`).
export function isCircularSharePath(src: string, dst: string, accountRoot: string): boolean {
  const normRoot = realPath(path.resolve(accountRoot));
  const srcRes = resolveFollowingSymlinks(src);
  if (srcRes.loop) return true;
  if (srcRes.resolved === normRoot || srcRes.resolved.startsWith(normRoot + path.sep)) return true;
  if (!isSymlinkToTarget(dst, src)) {
    const dstRes = resolveFollowingSymlinks(dst);
    if (dstRes.loop) return true;
    if (srcRes.resolved === dstRes.resolved) return true;
  }
  return false;
}

function linkMissingDirs(realHome: string, agyHome: string, dirs: readonly string[], warnings?: string[]): string[] {
  const srcRoot = path.join(realHome, '.gemini');
  const dstRoot = path.join(agyHome, '.gemini');
  const created: string[] = [];
  for (const rel of dirs) {
    const src = path.join(srcRoot, rel);
    const dst = path.join(dstRoot, rel);
    if (!isDir(src)) continue;
    if (isCircularSharePath(src, dst, agyHome)) {
      warnings?.push(`${shortLabel(src, realHome)} points into ${shortLabel(agyHome, realHome)} and is left untouched.`);
      continue;
    }
    let exists = false;
    try {
      fs.lstatSync(dst);
      exists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot check ${shortLabel(dst, realHome)}.`);
    }
    if (!exists) {
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.symlinkSync(src, dst);
      created.push(rel);
    }
  }
  return created;
}

function isSharedLink(realHome: string, agyHome: string, rel: string): boolean {
  const dst = path.join(agyHome, '.gemini', rel);
  try {
    if (!fs.lstatSync(dst).isSymbolicLink()) return false;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Error(`Cannot check ${shortLabel(dst, realHome)}.`);
  }
  try {
    return realPath(path.resolve(path.dirname(dst), fs.readlinkSync(dst))) === realPath(path.join(realHome, '.gemini', rel));
  } catch {
    return false;
  }
}

// Removes shared-folder symlinks in <agyHome>/.gemini owned by Orchestrator that still point to ~/.gemini
// (never touches real dirs, hooks, hand-made links not recorded in the manifest, or symlinks elsewhere).
function unlinkSharedDirs(
  realHome: string,
  agyHome: string,
  dirs: readonly string[],
  ownedLinks: ReadonlySet<string> | 'legacy',
): string[] {
  const removed: string[] = [];
  for (const rel of dirs) {
    if (ownedLinks !== 'legacy' && !ownedLinks.has(rel)) continue;
    if (!isSharedLink(realHome, agyHome, rel)) continue;
    fs.unlinkSync(path.join(agyHome, '.gemini', rel));
    removed.push(rel);
  }
  return removed;
}

export interface SecondarySyncResult {
  shareSettings: boolean;
  shareRules: boolean;
  shareTools: boolean;
  warnings: string[];
  hooksWeaker: boolean;
}

interface ManagedTarget {
  key: GeminiManagedKey;
  dst: string;
  desired: string | null;
  hooksPrimaryRaw?: string | null;
}

type PlannedFileOp =
  | { kind: 'write'; key: GeminiManagedKey; dst: string; content: string; hash: string }
  | { kind: 'remove'; key: GeminiManagedKey; dst: string }
  | { kind: 'forget'; key: GeminiManagedKey };

// Syncs protections into settings.json and managed files (hooks.json, .zshenv, .gitconfig always; AGENTS.md when shareRules
// is on; mcp_config.json when shareTools is on) into a secondary Gemini account before every chat start (or during sharing change).
// Phase 1 reads and validates ALL source/destination files before writing anything.
// Phase 2 records appliedSettings in the manifest BEFORE writing settings.json, then writes managed files and updates hashes.
// Missing manifest defaults to NOT shared (protections still apply); unreadable manifest counts as NOT shared and warns.
// Turning a group off removes its unchanged managed files, app-added allow rules, and shared folder symlinks pointing to ~/.gemini.
export function syncSecondaryGeminiConfig(
  account: Pick<Account, 'configDir'>,
  realHome: string,
  opts: { overrideShareSettings?: boolean; overrideShareRules?: boolean; overrideShareTools?: boolean } = {},
): SecondarySyncResult {
  if (!isSecondaryGemini(account, realHome)) return { shareSettings: true, shareRules: true, shareTools: true, warnings: [], hooksWeaker: false };
  const agyHome = geminiHome(account, realHome);
  const label = shortLabel(agyHome, realHome);
  if (!isDir(agyHome)) throw new Error(`Account folder ${label} does not exist.`);

  const primaryCfg = path.join(realHome, '.gemini', 'config');
  const secondaryCfg = path.join(agyHome, '.gemini', 'config');
  const secondaryCli = path.join(agyHome, '.gemini', 'antigravity-cli');

  const manifestState = readManagedManifestState(agyHome);
  const manifestUnreadable = manifestState.status === 'unreadable';
  const hasOverride =
    opts.overrideShareSettings !== undefined || opts.overrideShareRules !== undefined || opts.overrideShareTools !== undefined;
  if (manifestUnreadable && hasOverride) {
    throw new Error(`Cannot change sharing in ${label}: Flockwork's sync state cannot be read.`);
  }
  const current = manifestState.status === 'ok' ? resolvedGeminiSharing(manifestState.manifest) : { settings: false, tools: false };
  const shareRules =
    opts.overrideShareRules !== undefined
      ? opts.overrideShareRules
      : opts.overrideShareSettings !== undefined
        ? opts.overrideShareSettings
        : current.settings;
  const shareTools =
    opts.overrideShareTools !== undefined
      ? opts.overrideShareTools
      : opts.overrideShareSettings !== undefined
        ? opts.overrideShareSettings
        : current.tools;
  const shareSettings = shareRules || shareTools;

  const manifest: ManagedManifest =
    manifestState.status === 'ok'
      ? {
          ...manifestState.manifest,
          shareSettings,
          shareRules,
          shareTools,
          hashes: { ...manifestState.manifest.hashes },
          ...(manifestState.manifest.appliedSettings ? { appliedSettings: manifestState.manifest.appliedSettings } : {}),
          ...(ownsAllLinks(manifestState.manifest)
            ? { links: [...GEMINI_RULE_DIRS, ...GEMINI_TOOL_DIRS].filter((rel) => isSharedLink(realHome, agyHome, rel)).sort() }
            : {}),
        }
      : { shareSettings, shareRules, shareTools, hashes: {} };

  const warnings: string[] = [];
  if (manifestUnreadable) {
    warnings.push(`Cannot read Flockwork's sync state in ${label}; sharing with ~/.gemini is off.`);
  }
  const hasPending = manifestState.status === 'ok' && manifestState.manifest.pending !== undefined;
  let hooksWeaker = false;

  /* ---- Phase 1: read and validate EVERY source and destination file before writing anything ---- */

  const primarySettingsFile = path.join(realHome, '.gemini', 'antigravity-cli', 'settings.json');
  const secondarySettingsFile = path.join(secondaryCli, 'settings.json');
  let secSettingsStat: fs.Stats | null = null;
  try {
    secSettingsStat = fs.lstatSync(secondarySettingsFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot inspect ${shortLabel(secondarySettingsFile, realHome)}.`);
  }
  let plannedSettings: PlannedSettingsSync | null = null;
  if (secSettingsStat?.isSymbolicLink()) {
    warnings.push(`${shortLabel(secondarySettingsFile, realHome)} is a symlink and is left untouched.`);
  } else if (isCircularSharePath(primarySettingsFile, secondarySettingsFile, agyHome)) {
    warnings.push(`~/.gemini/antigravity-cli/settings.json points into ${label} and is left untouched.`);
  } else {
    plannedSettings = planSecondarySettingsJson(agyHome, realHome, shareRules, manifest.appliedSettings);
  }

  const configFiles: GeminiManagedFile[] = ['hooks.json'];
  if (shareTools) configFiles.push('mcp_config.json');
  if (shareRules) configFiles.push('AGENTS.md');
  const targets: ManagedTarget[] = [];
  for (const name of configFiles) {
    const src = path.join(primaryCfg, name);
    const dst = path.join(secondaryCfg, name);
    const srcLabel = `~/.gemini/config/${name}`;
    if (isCircularSharePath(src, dst, agyHome)) {
      warnings.push(`${srcLabel} points into ${label} and is left untouched.`);
      continue;
    }
    const srcRaw = readTextStrict(src, srcLabel);
    const desired =
      srcRaw === null
        ? null
        : name === 'mcp_config.json'
          ? transformMcpConfig(srcRaw, realHome, srcLabel)
          : name === 'hooks.json'
            ? transformHooksConfig(srcRaw, realHome, srcLabel)
            : srcRaw;
    targets.push({ key: name, dst, desired, ...(name === 'hooks.json' ? { hooksPrimaryRaw: srcRaw } : {}) });
  }
  targets.push({ key: '.zshenv', dst: path.join(agyHome, '.zshenv'), desired: ZSHENV_SHIM });
  targets.push({ key: '.gitconfig', dst: path.join(agyHome, '.gitconfig'), desired: buildSafeGitConfigContent(realHome, agyHome) });

  const fileOps: PlannedFileOp[] = [];
  for (const { key, dst, desired, hooksPrimaryRaw } of targets) {
    let dstStat: fs.Stats | null = null;
    try {
      dstStat = fs.lstatSync(dst);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot inspect ${shortLabel(dst, realHome)}.`);
    }

    if (!dstStat) {
      if (desired !== null) fileOps.push({ kind: 'write', key, dst, content: desired, hash: sha256(desired) });
      else if (manifest.hashes[key]) fileOps.push({ kind: 'forget', key });
      continue;
    }

    const recorded = manifest.hashes[key];
    let dstRaw: string | null = null;
    let ours = false;
    let fillableEmpty = false;
    if (!dstStat.isSymbolicLink() && dstStat.isFile()) {
      try {
        dstRaw = fs.readFileSync(dst, 'utf8');
        ours = !!recorded && sha256(dstRaw) === recorded;
        fillableEmpty = !manifestUnreadable && !recorded && isEmptyManagedContent(key, dstRaw);
      } catch {
        if (key === 'hooks.json') throw new Error(`Cannot read ${shortLabel(dst, realHome)}.`);
      }
    }

    if (ours) {
      if (desired === null) {
        fileOps.push({ kind: 'remove', key, dst });
      } else {
        const nextHash = sha256(desired);
        if (nextHash !== recorded) fileOps.push({ kind: 'write', key, dst, content: desired, hash: nextHash });
      }
      continue;
    }

    if (fillableEmpty) {
      if (desired !== null) fileOps.push({ kind: 'write', key, dst, content: desired, hash: sha256(desired) });
      continue;
    }

    if (key === 'hooks.json' && hooksPrimaryRaw !== null && hooksPrimaryRaw !== undefined) {
      const weaker = hooksAreWeaker(hooksPrimaryRaw, dstRaw, realHome);
      if (weaker) {
        hooksWeaker = true;
        warnings.push(`hooks.json in ${label} differs from ~/.gemini and is weaker: Auto mode chats are blocked.`);
      } else {
        warnings.push(`hooks.json in ${label} was edited outside Flockwork and is no longer synced from ~/.gemini.`);
      }
    } else if (desired !== null) {
      warnings.push(`${key} in ${label} was edited outside Flockwork and is no longer synced.`);
    }
  }

  // When either optional group is OFF, plan removal of any unchanged managed file we previously put there for that group.
  // Never remove managed files while a write-ahead `pending` sharing plan is still unfinished.
  if (!manifestUnreadable && !hasPending) {
    const disabledFiles: GeminiManagedFile[] = [];
    if (!shareTools) disabledFiles.push('mcp_config.json');
    if (!shareRules) disabledFiles.push('AGENTS.md');
    for (const name of disabledFiles) {
      const recorded = manifest.hashes[name];
      if (!recorded) continue;
      const dst = path.join(secondaryCfg, name);
      let dstStat: fs.Stats | null = null;
      try {
        dstStat = fs.lstatSync(dst);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot inspect ${shortLabel(dst, realHome)}.`);
      }
      if (dstStat && !dstStat.isSymbolicLink() && dstStat.isFile()) {
        try {
          const dstRaw = fs.readFileSync(dst, 'utf8');
          if (sha256(dstRaw) === recorded) {
            fileOps.push({ kind: 'remove', key: name, dst });
            continue;
          }
        } catch {
          // leave unreadable file alone
        }
      }
      fileOps.push({ kind: 'forget', key: name });
    }
  }

  /* ---- Phase 2: write manifest BEFORE settings.json, then settings.json, then links & managed files, then final manifest ---- */

  try {
    fs.mkdirSync(secondaryCfg, { recursive: true, mode: 0o700 });
    fs.mkdirSync(secondaryCli, { recursive: true, mode: 0o700 });
  } catch {
    throw new Error(`Cannot prepare config folders inside ${label}.`);
  }

  if (plannedSettings) {
    if (plannedSettings.nextApplied) manifest.appliedSettings = plannedSettings.nextApplied;
    else delete manifest.appliedSettings;
  }

  const prevResolved = manifestState.status === 'ok' ? resolvedGeminiSharing(manifestState.manifest) : null;
  const shareChanged =
    manifestState.status === 'ok' &&
    prevResolved !== null &&
    (prevResolved.settings !== shareRules || prevResolved.tools !== shareTools || manifestState.manifest.shareSettings !== shareSettings);
  if (
    !manifestUnreadable &&
    (manifestState.status === 'missing' || shareChanged || plannedSettings?.appliedChanged || plannedSettings?.settingsChanged)
  ) {
    try {
      writeManagedManifest(agyHome, manifest);
    } catch {
      throw new Error(`Cannot save sync state inside ${label}.`);
    }
  }

  if (plannedSettings?.settingsChanged) {
    try {
      writeAtomic0600(plannedSettings.secondaryFile, JSON.stringify(plannedSettings.next, null, 2) + '\n', 0o600);
    } catch {
      throw new Error(`Cannot write ${plannedSettings.secondaryLabel}.`);
    }
  }

  try {
    linkMissingDirs(realHome, agyHome, GEMINI_HOOK_DIRS, warnings);
  } catch {
    throw new Error(`Cannot link hooks folder from ~/.gemini into ${label}.`);
  }

  let linksDirty = false;
  try {
    // Only unlink dirs Orchestrator owns (never touch hand-made links without a manifest or links from an unfinished pending apply).
    const unlinkScope: ReadonlySet<string> | 'legacy' | null =
      hasPending || manifestState.status !== 'ok'
        ? null
        : Array.isArray(manifestState.manifest.links)
          ? new Set(manifestState.manifest.links)
          : ownsAllLinks(manifestState.manifest)
            ? 'legacy'
            : null;
    const linkSet = new Set(manifest.links ?? []);
    const hadLinksField = Array.isArray(manifest.links);

    if (shareRules) {
      for (const rel of linkMissingDirs(realHome, agyHome, GEMINI_RULE_DIRS, warnings)) {
        linkSet.add(rel);
        linksDirty = true;
      }
    } else if (unlinkScope) {
      for (const rel of unlinkSharedDirs(realHome, agyHome, GEMINI_RULE_DIRS, unlinkScope)) {
        if (linkSet.delete(rel)) linksDirty = true;
      }
    }
    if (shareTools) {
      for (const rel of linkMissingDirs(realHome, agyHome, GEMINI_TOOL_DIRS, warnings)) {
        linkSet.add(rel);
        linksDirty = true;
      }
    } else if (unlinkScope) {
      for (const rel of unlinkSharedDirs(realHome, agyHome, GEMINI_TOOL_DIRS, unlinkScope)) {
        if (linkSet.delete(rel)) linksDirty = true;
      }
    }
    if (linksDirty) {
      if (linkSet.size > 0) manifest.links = [...linkSet].sort();
      else if (hadLinksField) delete manifest.links;
    }
  } catch {
    throw new Error(`Cannot update shared folders inside ${label}.`);
  }

  let hashesDirty = false;
  for (const op of fileOps) {
    if (op.kind === 'write') {
      try {
        writeAtomic0600(op.dst, op.content, 0o600);
      } catch {
        throw new Error(`Cannot write ${shortLabel(op.dst, realHome)}.`);
      }
      manifest.hashes[op.key] = op.hash;
      hashesDirty = true;
    } else if (op.kind === 'remove') {
      try {
        fs.rmSync(op.dst, { force: true });
      } catch {
        throw new Error(`Cannot remove stale ${shortLabel(op.dst, realHome)}.`);
      }
      delete manifest.hashes[op.key];
      hashesDirty = true;
    } else {
      delete manifest.hashes[op.key];
      hashesDirty = true;
    }
  }

  if ((hashesDirty || linksDirty) && !manifestUnreadable) {
    try {
      writeManagedManifest(agyHome, manifest);
    } catch {
      throw new Error(`Cannot save sync state inside ${label}.`);
    }
  }

  return { shareSettings: manifest.shareSettings, shareRules, shareTools, warnings, hooksWeaker };
}

// Updates the sharing choice for an existing secondary Gemini account and immediately applies or removes shared items.
export function setSecondaryGeminiSharing(
  account: Pick<Account, 'configDir'>,
  realHome: string,
  shareSettings: boolean | { settings: boolean; tools: boolean },
): SecondarySyncResult {
  if (typeof shareSettings === 'boolean') {
    return syncSecondaryGeminiConfig(account, realHome, { overrideShareSettings: shareSettings });
  }
  return syncSecondaryGeminiConfig(account, realHome, { overrideShareRules: shareSettings.settings, overrideShareTools: shareSettings.tools });
}

// Read-only audit used during probeAccount so Setup reports corrupt settings, unreadable sync state, diverged managed files, or weaker hooks without mutating anything.
export function inspectSecondaryGemini(
  account: Pick<Account, 'configDir'>,
  realHome: string,
): { warning: string | null; hooksWeaker: boolean; shareSettings: boolean; shareRules: boolean; shareTools: boolean } {
  if (!isSecondaryGemini(account, realHome)) return { warning: null, hooksWeaker: false, shareSettings: false, shareRules: false, shareTools: false };
  const agyHome = geminiHome(account, realHome);
  const label = shortLabel(agyHome, realHome);
  if (!isDir(agyHome)) return { warning: `Account folder ${label} does not exist.`, hooksWeaker: false, shareSettings: false, shareRules: false, shareTools: false };

  const warnings: string[] = [];
  let hooksWeaker = false;

  const primarySettings = path.join(realHome, '.gemini', 'antigravity-cli', 'settings.json');
  const secondarySettings = path.join(agyHome, '.gemini', 'antigravity-cli', 'settings.json');
  const secondarySettingsLabel = shortLabel(secondarySettings, realHome);
  try {
    if (fs.existsSync(primarySettings)) parseJsonSafe(fs.readFileSync(primarySettings, 'utf8'), '~/.gemini/antigravity-cli/settings.json');
  } catch (err) {
    warnings.push(err instanceof Error ? err.message : 'Cannot read ~/.gemini/antigravity-cli/settings.json.');
  }
  try {
    const st = fs.lstatSync(secondarySettings);
    if (st.isSymbolicLink()) {
      warnings.push(`${secondarySettingsLabel} is a symlink and is left untouched.`);
    } else {
      parseJsonSafe(fs.readFileSync(secondarySettings, 'utf8'), secondarySettingsLabel);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      warnings.push(err instanceof Error ? err.message : `Cannot read ${secondarySettingsLabel}.`);
    }
  }

  const manifestState = readManagedManifestState(agyHome);
  const manifestUnreadable = manifestState.status === 'unreadable';
  if (manifestUnreadable) {
    warnings.push(`Cannot read Flockwork's sync state in ${label}; sharing with ~/.gemini is off.`);
  }
  const manifest = manifestState.status === 'ok' ? manifestState.manifest : null;
  const resolved = resolvedGeminiSharing(manifest);
  const shareRules = resolved.settings;
  const shareTools = resolved.tools;
  const shareSettings = shareRules || shareTools;
  const primaryCfg = path.join(realHome, '.gemini', 'config');
  const secondaryCfg = path.join(agyHome, '.gemini', 'config');
  const configFiles: GeminiManagedFile[] = ['hooks.json'];
  if (shareTools) configFiles.push('mcp_config.json');
  if (shareRules) configFiles.push('AGENTS.md');

  const checkManaged = (key: GeminiManagedKey, dst: string, hooksPrimaryRaw?: string | null) => {
    let dstStat: fs.Stats | null = null;
    try {
      dstStat = fs.lstatSync(dst);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // will be created on first start
      warnings.push(`Cannot inspect ${shortLabel(dst, realHome)}.`);
      return;
    }

    const recorded = manifest?.hashes[key];
    let dstRaw: string | null = null;
    let ours = false;
    let fillableEmpty = false;
    if (!dstStat.isSymbolicLink() && dstStat.isFile()) {
      try {
        dstRaw = fs.readFileSync(dst, 'utf8');
        ours = !!recorded && sha256(dstRaw) === recorded;
        fillableEmpty = !manifestUnreadable && !recorded && isEmptyManagedContent(key, dstRaw);
      } catch {
        warnings.push(`Cannot read ${shortLabel(dst, realHome)}.`);
        return;
      }
    }
    if (ours || fillableEmpty) return;

    if (key === 'hooks.json' && hooksPrimaryRaw !== null && hooksPrimaryRaw !== undefined) {
      if (hooksAreWeaker(hooksPrimaryRaw, dstRaw, realHome)) {
        hooksWeaker = true;
        warnings.push(`hooks.json in ${label} differs from ~/.gemini and is weaker: Auto mode chats are blocked.`);
      } else {
        warnings.push(`hooks.json in ${label} was edited outside Flockwork and is no longer synced from ~/.gemini.`);
      }
    } else {
      warnings.push(`${key} in ${label} was edited outside Flockwork and is no longer synced.`);
    }
  };

  for (const name of configFiles) {
    const src = path.join(primaryCfg, name);
    let srcRaw: string | null = null;
    try {
      srcRaw = fs.readFileSync(src, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      warnings.push(`Cannot read ~/.gemini/config/${name}.`);
      continue;
    }
    checkManaged(name, path.join(secondaryCfg, name), name === 'hooks.json' ? srcRaw : undefined);
  }
  checkManaged('.zshenv', path.join(agyHome, '.zshenv'));
  if (buildSafeGitConfigContent(realHome, agyHome) !== null || fs.existsSync(path.join(agyHome, '.gitconfig'))) {
    checkManaged('.gitconfig', path.join(agyHome, '.gitconfig'));
  }

  return { warning: warnings.length ? warnings.join(' ') : null, hooksWeaker, shareSettings, shareRules, shareTools };
}

/* ---------- consistent Gemini conversation copy (SQLite + WAL + brain) & crash-safe plan/set-aside ---------- */

export interface GeminiSessionFingerprint {
  dbHash: string;
  brainHash: string | null;
}

export interface AsideItem {
  origPath: string;
  asidePath: string;
}

export interface PlannedGeminiCopy {
  sessionId: string;
  sourceDbPath: string;
  copiedDbPath: string;
  copiedBrainPath: string | null;
  aside: AsideItem[];
}

export interface PreparedGeminiCopy {
  sessionId: string;
  sourceDbPath: string;
  copiedDbPath: string;
  copiedBrainPath: string | null;
  aside?: AsideItem[];
}

function samePath(a: string, b: string): boolean {
  return realPath(path.resolve(a)) === realPath(path.resolve(b));
}

function isValidSessionId(sessionId: string): boolean {
  return !!sessionId && !sessionId.includes('/') && !sessionId.includes('\\') && sessionId !== '.' && sessionId !== '..' && path.basename(sessionId) === sessionId;
}

function isSqliteFile(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(16);
      const n = fs.readSync(fd, buf, 0, 16, 0);
      return n === 16 && buf.equals(SQLITE_HEADER);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function hashDirectoryTree(rootDir: string): string {
  const hasher = createHash('sha256');
  const walk = (dir: string, relBase: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (e.isDirectory()) {
        hasher.update(`D:${rel}\0`);
        walk(full, rel);
      } else if (e.isSymbolicLink()) {
        hasher.update(`L:${rel}:${fs.readlinkSync(full)}\0`);
      } else if (e.isFile()) {
        const data = fs.readFileSync(full);
        hasher.update(`F:${rel}:${data.length}:${sha256(data)}\0`);
      }
    }
  };
  walk(rootDir, '');
  return hasher.digest('hex');
}

// Fingerprints an idle Gemini conversation on disk (DB + optional WAL, plus brain/<id> tree).
// Used when a chat leaves an account so returning later can verify nobody continued that copy by hand meanwhile.
export function fingerprintGeminiSession(agyHome: string, sessionId: string): GeminiSessionFingerprint | null {
  if (!isValidSessionId(sessionId)) return null;
  const dbPath = path.join(agyHome, '.gemini', 'antigravity-cli', 'conversations', `${sessionId}.db`);
  if (!fs.existsSync(dbPath)) return null;
  try {
    const dbHasher = createHash('sha256');
    const dbBytes = fs.readFileSync(dbPath);
    dbHasher.update(`DB:${dbBytes.length}:`);
    dbHasher.update(dbBytes);
    const walPath = `${dbPath}-wal`;
    if (fs.existsSync(walPath)) {
      const walBytes = fs.readFileSync(walPath);
      dbHasher.update(`\0WAL:${walBytes.length}:`);
      dbHasher.update(walBytes);
    }
    const brainPath = path.join(agyHome, '.gemini', 'antigravity-cli', 'brain', sessionId);
    const brainHash = isDir(brainPath) ? hashDirectoryTree(brainPath) : null;
    return { dbHash: dbHasher.digest('hex'), brainHash };
  } catch {
    return null;
  }
}

export function sameGeminiFingerprint(a: GeminiSessionFingerprint, b: GeminiSessionFingerprint): boolean {
  return a.dbHash === b.dbHash && a.brainHash === b.brainHash;
}

// Writes a consistent SQLite snapshot (including any uncheckpointed WAL frames) to `tmpDst` without modifying or leaving
// -wal/-shm files in the source folder. Opens source in place ONLY when both -wal and -shm already exist.
function snapshotSqlite(srcDb: string, tmpDst: string): void {
  if (!isSqliteFile(srcDb)) {
    fs.copyFileSync(srcDb, tmpDst);
    return;
  }
  if (fs.existsSync(`${srcDb}-wal`) && fs.existsSync(`${srcDb}-shm`)) {
    try {
      const db = new DatabaseSync(srcDb, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout = 2000;');
        db.prepare('VACUUM INTO ?').run(tmpDst);
        return;
      } finally {
        db.close();
      }
    } catch {
      // fall through to staged copy
    }
  }
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-gcopy-'));
  try {
    const staged = path.join(stageDir, path.basename(srcDb));
    fs.copyFileSync(srcDb, staged);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(srcDb + suffix)) fs.copyFileSync(srcDb + suffix, staged + suffix);
    }
    const db = new DatabaseSync(staged);
    try {
      db.exec('PRAGMA busy_timeout = 2000;');
      db.prepare('VACUUM INTO ?').run(tmpDst);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

// Moves set-aside files back to their original paths (used when copying fails or agy cannot open the newer copy).
export function restoreGeminiAside(aside: readonly AsideItem[] | undefined): void {
  if (!aside?.length) return;
  for (let i = aside.length - 1; i >= 0; i--) {
    const { origPath, asidePath } = aside[i]!;
    try {
      if (fs.existsSync(asidePath) && !fs.existsSync(origPath)) {
        fs.renameSync(asidePath, origPath);
      }
    } catch {
      // best effort
    }
  }
}

// Deletes set-aside files once the chat has taken up work on the newer copy (or is removed keeping the newer copy).
export function removeGeminiAside(aside: readonly AsideItem[] | undefined): void {
  if (!aside?.length) return;
  for (const { asidePath } of aside) {
    try {
      fs.rmSync(asidePath, { recursive: true, force: true });
    } catch {
      // already gone
    }
  }
}

// Read-only planning step: computes copy + set-aside paths without touching any file on disk.
// Callers persist this plan to SQLite BEFORE calling executeGeminiCopy so an engine crash mid-move can be undone cleanly.
export function planGeminiCopy(options: {
  srcHome: string;
  dstHome: string;
  sessionId: string;
  replaceIfMatches?: GeminiSessionFingerprint | null;
}): PlannedGeminiCopy | null {
  const { sessionId } = options;
  if (!isValidSessionId(sessionId)) return null;
  const srcDb = path.join(options.srcHome, '.gemini', 'antigravity-cli', 'conversations', `${sessionId}.db`);
  const dstConvDir = path.join(options.dstHome, '.gemini', 'antigravity-cli', 'conversations');
  const dstDb = path.join(dstConvDir, `${sessionId}.db`);
  const srcBrain = path.join(options.srcHome, '.gemini', 'antigravity-cli', 'brain', sessionId);
  const dstBrainDir = path.join(options.dstHome, '.gemini', 'antigravity-cli', 'brain');
  const dstBrain = path.join(dstBrainDir, sessionId);

  if (!fs.existsSync(srcDb)) return null;
  if (samePath(srcDb, dstDb)) return null;

  const aside: AsideItem[] = [];
  const hasDstDb = fs.existsSync(dstDb);
  const hasDstBrain = fs.existsSync(dstBrain);
  if (hasDstDb || hasDstBrain) {
    if (!options.replaceIfMatches) return null;
    const current = fingerprintGeminiSession(options.dstHome, sessionId);
    if (!current || !sameGeminiFingerprint(current, options.replaceIfMatches)) return null;
    const tag = `.orchestrator-aside-${sessionId}-${randomBytes(4).toString('hex')}`;
    const addAside = (origPath: string, asidePath: string) => {
      if (fs.existsSync(origPath)) aside.push({ origPath, asidePath });
    };
    addAside(dstDb, path.join(dstConvDir, `${tag}.db`));
    addAside(`${dstDb}-wal`, path.join(dstConvDir, `${tag}.db-wal`));
    addAside(`${dstDb}-shm`, path.join(dstConvDir, `${tag}.db-shm`));
    addAside(dstBrain, path.join(dstBrainDir, tag));
  }

  return {
    sessionId,
    sourceDbPath: srcDb,
    copiedDbPath: dstDb,
    copiedBrainPath: fs.existsSync(srcBrain) ? dstBrain : null,
    aside,
  };
}

// Executes a persisted plan: sets aside planned files, creates destination folders inside guarded blocks, copies DB + brain.
// On any error, undoes partial copies and restores set-aside files before returning false.
export function executeGeminiCopy(plan: PlannedGeminiCopy): boolean {
  const srcBrain = path.join(path.dirname(path.dirname(plan.sourceDbPath)), 'brain', plan.sessionId);
  const dstConvDir = path.dirname(plan.copiedDbPath);

  const movedAside: AsideItem[] = [];
  try {
    for (const item of plan.aside) {
      if (!fs.existsSync(item.origPath)) continue;
      fs.renameSync(item.origPath, item.asidePath);
      movedAside.push(item);
    }
  } catch {
    restoreGeminiAside(movedAside);
    return false;
  }

  let dbLinked = false;
  let tmpDb: string | null = null;
  try {
    fs.mkdirSync(dstConvDir, { recursive: true, mode: 0o700 });
    tmpDb = path.join(dstConvDir, `.${plan.sessionId}.${randomUUID()}.tmp`);
    snapshotSqlite(plan.sourceDbPath, tmpDb);
    fs.chmodSync(tmpDb, 0o600);
    fs.linkSync(tmpDb, plan.copiedDbPath); // atomic EEXIST guard: never overwrites an existing file
    dbLinked = true;
  } catch {
    restoreGeminiAside(movedAside);
    return false;
  } finally {
    if (tmpDb) fs.rmSync(tmpDb, { force: true });
  }

  if (plan.copiedBrainPath && fs.existsSync(srcBrain)) {
    const dstBrainDir = path.dirname(plan.copiedBrainPath);
    let tmpBrain: string | null = null;
    try {
      fs.mkdirSync(dstBrainDir, { recursive: true, mode: 0o700 });
      tmpBrain = path.join(dstBrainDir, `.${plan.sessionId}.${randomUUID()}.tmp`);
      fs.cpSync(srcBrain, tmpBrain, { recursive: true, dereference: false });
      if (fs.existsSync(plan.copiedBrainPath)) throw new Error('destination brain already exists');
      fs.renameSync(tmpBrain, plan.copiedBrainPath);
      tmpBrain = null;
    } catch {
      if (tmpBrain) fs.rmSync(tmpBrain, { recursive: true, force: true });
      if (dbLinked) fs.rmSync(plan.copiedDbPath, { force: true });
      restoreGeminiAside(movedAside);
      return false;
    }
  }

  return true;
}

// Idempotently undoes an unfinished copy plan left behind by a crash between plan save and move commit.
// Never deletes a destination file that was never moved aside!
export function undoGeminiPlan(plan: Pick<PlannedGeminiCopy, 'sourceDbPath' | 'copiedDbPath' | 'copiedBrainPath' | 'aside'>): void {
  const asideOrigPaths = new Set(plan.aside.map((a) => a.origPath));

  // First handle paths that had a planned set-aside: only touch origPath if asidePath actually exists (meaning origPath was moved aside).
  for (let i = plan.aside.length - 1; i >= 0; i--) {
    const { origPath, asidePath } = plan.aside[i]!;
    try {
      if (!fs.existsSync(asidePath)) continue; // never moved aside -> origPath is still the untouched original!
      if (origPath === plan.copiedDbPath) {
        removeGeminiCopy(plan.copiedDbPath, null, plan.sourceDbPath);
      } else if (origPath === plan.copiedBrainPath) {
        removeGeminiCopy(null, plan.copiedBrainPath, plan.sourceDbPath);
      } else {
        fs.rmSync(origPath, { recursive: true, force: true });
      }
      if (!fs.existsSync(origPath)) fs.renameSync(asidePath, origPath);
    } catch {
      // best effort
    }
  }

  // Paths that did NOT exist before the plan can only hold our partial copy: remove them safely.
  if (!asideOrigPaths.has(plan.copiedDbPath)) {
    removeGeminiCopy(plan.copiedDbPath, null, plan.sourceDbPath);
  }
  if (plan.copiedBrainPath && !asideOrigPaths.has(plan.copiedBrainPath)) {
    removeGeminiCopy(null, plan.copiedBrainPath, plan.sourceDbPath);
  }
}

// Convenience wrapper: plans and immediately executes a Gemini conversation copy.
export function prepareGeminiCopy(options: {
  srcHome: string;
  dstHome: string;
  sessionId: string;
  replaceIfMatches?: GeminiSessionFingerprint | null;
}): PreparedGeminiCopy | null {
  const plan = planGeminiCopy(options);
  if (!plan) return null;
  if (!executeGeminiCopy(plan)) return null;
  return {
    sessionId: plan.sessionId,
    sourceDbPath: plan.sourceDbPath,
    copiedDbPath: plan.copiedDbPath,
    copiedBrainPath: plan.copiedBrainPath,
    ...(plan.aside.length ? { aside: plan.aside } : {}),
  };
}

// Deletes only a copy written by prepareGeminiCopy/executeGeminiCopy, never the source.
export function removeGeminiCopy(copiedDbPath: string | null | undefined, copiedBrainPath: string | null | undefined, sourceDbPath?: string | null): void {
  if (copiedDbPath && (!sourceDbPath || !samePath(copiedDbPath, sourceDbPath))) {
    for (const p of [copiedDbPath, `${copiedDbPath}-wal`, `${copiedDbPath}-shm`]) {
      try {
        fs.rmSync(p, { force: true });
      } catch {
        // already gone
      }
    }
  }
  if (copiedBrainPath && (!sourceDbPath || !samePath(path.dirname(copiedBrainPath), path.join(path.dirname(path.dirname(sourceDbPath)), 'brain')))) {
    try {
      fs.rmSync(copiedBrainPath, { recursive: true, force: true });
    } catch {
      // already gone
    }
  }
}
