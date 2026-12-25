// Local model adapter (Ollama on this Mac or a server address without a key).
// Drives the installed `claude` CLI in stream-json mode with strict env & settings isolation:
// - isolated configDir without sign-in
// - child env built from an allow list (never inheriting ANTHROPIC_*, CLAUDE_*, proxies, etc.)
// - `--setting-sources user` so repo settings cannot redirect traffic
// - address, token and model names set in BOTH env and `--settings`
// - owner's `~/.claude/settings.json` `permissions.deny`, `permissions.ask` and `hooks.PreToolUse` plus repo
//   `.claude/settings.json` + `.claude/settings.local.json` `permissions.deny`, `permissions.ask` and `hooks`
//   carried over into `--settings` (fail-closed if unreadable; never `env`, `allow` or helper commands; the repo's hooks only
//   when the user trusts its project)
// - `--tools "Bash,Read,Edit,Write,Glob,Grep"` on Ollama accounts to keep small-model context lean (servers keep all)
// - repo `CLAUDE.md` appended to instructions (cut at ~2,000 words with a note where the rest is)
// - none of the app's MCP tools, and the CLIs of other AI tools denied: a local model gives no work to others
// - read-only HTTP probes only: never starts Ollama or downloads models.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_LOCAL_CONTEXT_WINDOW, validateLocalBaseUrl } from '../../shared/local.js';
import { IN_CHAT } from '../../shared/orch.js';
import type { Account, LocalAccountConfig, LocalLoadedModel, LocalProbeResult, ModelInfo } from '../../shared/protocol.js';
import { chatGitConfig } from '../git-config.js';
import { GIT_FILE, readPlain } from '../plain-file.js';
import { ClaudeChat, CLAUDE_MISSING, STREAM_ARGS, TESTED_CLAUDE_VERSIONS } from './claude.js';
import { claudeArgs, claudeConfigRoot, findTranscript, forStart, hasTranscript, type Json, num, ownPids, READER_SUBAGENT_HOOK, writeInstructions } from './claude-common.js';
import { listClaudeChats, readClaudeTranscript } from './claude-history.js';
import { expandHome, findCli, parseVersion, removeDir, runCommand } from './common.js';
import { ENGINE_MARK, watchGroup } from './own-group.js';
import { TOOL_TIMEOUT_MS, type AccountProbe, type Adapter } from './types.js';

export const LOCAL_ENV_ALLOWLIST = ['HOME', 'PATH', 'USER', 'SHELL', 'TERM', 'LANG', 'TMPDIR', IN_CHAT, ENGINE_MARK] as const;
export const OLLAMA_TOOLS = 'Bash,Read,Edit,Write,Glob,Grep';
export const MAX_REPO_CLAUDE_MD_WORDS = 2_000;
const PROBE_TIMEOUT_MS = 2_500;
// A local model gives no work to others (shared/ranks.ts), so it does not start their CLIs either, by name or by a path in
// a bin folder. orch: the earlier name of flockwork, may still be installed. No sandbox: a script can still do it.
export const AI_CLI_DENY = ['claude', 'agy', 'codex', 'gemini', 'grok', 'flockwork', 'orch'].flatMap((cli) => [`Bash(${cli}:*)`, `Bash(*/bin/${cli})`, `Bash(*/bin/${cli} *)`]);

export interface LocalAdapterOptions {
  command?: string;
  commandArgs?: string[];
  home?: string;
  configDir?: string;
  stopGraceMs?: number;
  fetch?: typeof fetch;
  probeTimeoutMs?: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function localAuthToken(local: Pick<LocalAccountConfig, 'kind'>): string {
  return local.kind === 'ollama' ? 'ollama' : 'local';
}

export function localPinnedEnv(baseUrl: string, token: string, model: string): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTO_COMPACT: '1',
  };
}

// Child env built strictly from the allow list plus the app's own variables (never copying ANTHROPIC_*, CLAUDE_*, proxies, etc.).
export function localEnv(
  account: Pick<Account, 'configDir' | 'local'>,
  model: string,
  home: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (!account.configDir) throw new Error('Local account is missing its isolated config folder.');
  if (!account.local) throw new Error('Local account is missing its server configuration.');
  const checked = validateLocalBaseUrl(account.local.baseUrl);
  if (!checked.ok) throw new Error(checked.error);
  const env: NodeJS.ProcessEnv = {};
  for (const key of LOCAL_ENV_ALLOWLIST) {
    const val = baseEnv[key];
    if (val !== undefined) env[key] = val;
  }
  env.CLAUDE_CONFIG_DIR = expandHome(account.configDir, home);
  env.MCP_TOOL_TIMEOUT = String(TOOL_TIMEOUT_MS);
  Object.assign(env, localPinnedEnv(checked.baseUrl, localAuthToken(account.local), model), chatGitConfig(env));
  return env;
}

// Minimal allow-listed env for `--version` checks (never passes credentials or user env).
function minimalCliEnv(home: string, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of LOCAL_ENV_ALLOWLIST) {
    const val = baseEnv[key];
    if (val !== undefined) env[key] = val;
  }
  if (!env.HOME) env.HOME = home;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return env;
}

// Rewrites a single leading `/` in a non-Bash permission rule (e.g. `Edit(/infra/**)`) to an absolute
// Claude Code path (`Edit(//Users/.../infra/**)`), because `--settings` is written into a temp folder.
// Leaves `//x`, `~/x`, `./x`, bare names, and `Bash(...)` untouched.
export function rewritePermissionRule(rule: string, baseDir: string): string {
  const m = /^([A-Za-z_][A-Za-z0-9_-]*)\((.*)\)$/.exec(rule);
  if (!m) return rule;
  const [, tool, spec] = m;
  if (tool === 'Bash') return rule;
  if (!spec!.startsWith('/') || spec!.startsWith('//')) return rule;
  const absBase = path.resolve(baseDir).replace(/\/+$/, '');
  return `${tool}(/${absBase}${spec})`;
}

// Resolves the main checkout root when `cwd` is a git worktree: prefers `repoPath` passed by the engine,
// else reads `<cwd>/.git`'s `gitdir:` pointer without spawning a git process.
function resolveMainRepoRoot(cwd: string, repoPath?: string): string | null {
  const resolvedCwd = path.resolve(cwd);
  if (repoPath) {
    const resolvedRepo = path.resolve(repoPath);
    return resolvedRepo === resolvedCwd ? null : resolvedRepo;
  }
  const dotGit = path.join(resolvedCwd, '.git');
  try {
    if (!statSync(dotGit).isFile()) return null;
    const text = readPlain(dotGit, GIT_FILE);
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (!m) return null;
    const gitdir = path.resolve(resolvedCwd, m[1]!.trim());
    const wt = /^(.*)[/\\]\.git[/\\]worktrees[/\\][^/\\]+[/\\]?$/.exec(gitdir);
    if (!wt || !wt[1]) return null;
    const root = path.resolve(wt[1]);
    return root === resolvedCwd ? null : root;
  } catch {
    return null;
  }
}

// Reads the owner's `~/.claude/settings.json` (`permissions.deny`, `permissions.ask`, `hooks.PreToolUse` only),
// plus `<cwd>/.claude/settings*.json` and (for task worktrees) the main checkout's `.claude/settings*.json`,
// carrying them into `--settings` alongside the pinned local env, `autoCompactEnabled: false`, and `skipWebFetchPreflight: true`.
// Never copies `env`, `permissions.allow`, or helper commands. Fails closed if any existing file cannot be read or parsed.
export function buildLocalSettings(
  cwd: string,
  local: LocalAccountConfig,
  model: string,
  readOnly: boolean,
  home: string = os.homedir(),
  repoPath?: string,
  trusted = false, // the user trusts the project. Else its hooks stay out; what it forbids holds all the same
): Record<string, unknown> {
  const checked = validateLocalBaseUrl(local.baseUrl);
  if (!checked.ok) throw new Error(checked.error);

  const deny: string[] = [];
  const ask: string[] = [];
  const hooks: Record<string, unknown[]> = {};
  const hookSeen = new Map<string, Set<string>>();
  const addRules = (target: string[], items: string[], baseDirs: string[]) => {
    for (const rawRule of items) {
      for (const baseDir of baseDirs) {
        const rewritten = rewritePermissionRule(rawRule, baseDir);
        if (!target.includes(rewritten)) target.push(rewritten);
      }
    }
  };
  const addHooks = (eventName: string, entries: unknown[]) => {
    let seen = hookSeen.get(eventName);
    if (!seen) {
      seen = new Set();
      hookSeen.set(eventName, seen);
    }
    const list = (hooks[eventName] ??= []);
    for (const entry of entries) {
      const key = JSON.stringify(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(entry);
    }
  };

  const resolvedCwd = path.resolve(cwd);
  const mainRoot = resolveMainRepoRoot(resolvedCwd, repoPath);
  const userClaudeDir = path.resolve(path.join(home, '.claude'));
  const userSettingsFile = path.join(userClaudeDir, 'settings.json');
  const mainFiles = mainRoot
    ? [path.join(mainRoot, '.claude', 'settings.json'), path.join(mainRoot, '.claude', 'settings.local.json')]
    : [];
  const cwdFiles = [
    path.join(resolvedCwd, '.claude', 'settings.json'),
    path.join(resolvedCwd, '.claude', 'settings.local.json'),
  ];
  const allRepoFiles = new Set([...mainFiles, ...cwdFiles]);

  const sources: { file: string; label: string; onlyPreToolUse: boolean; baseDirs: string[] }[] = [
    ...(allRepoFiles.has(userSettingsFile)
      ? []
      : [{ file: userSettingsFile, label: 'your ~/.claude/settings.json', onlyPreToolUse: true, baseDirs: [userClaudeDir] }]),
    ...mainFiles.map((file) => ({
      file,
      label: "the main repository's rules",
      onlyPreToolUse: false,
      baseDirs: [resolvedCwd, mainRoot!],
    })),
    ...cwdFiles.map((file) => ({
      file,
      label: "the repository's rules",
      onlyPreToolUse: false,
      baseDirs: [resolvedCwd],
    })),
  ];

  const seenFiles = new Set<string>();
  for (const { file, label, onlyPreToolUse, baseDirs } of sources) {
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);
    let raw: string;
    try {
      raw = readPlain(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw new Error(`Cannot read ${file} (${(err as Error).message}). Refusing to start local chat without ${label}.`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Cannot parse ${file} (${(err as Error).message}). Refusing to start local chat without ${label}.`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error(`Invalid settings object in ${file}. Refusing to start local chat without ${label}.`);
    }
    if (parsed.permissions !== undefined) {
      if (!isPlainObject(parsed.permissions)) {
        throw new Error(`Invalid "permissions" in ${file}. Refusing to start local chat without ${label}.`);
      }
      if (parsed.permissions.deny !== undefined) {
        if (!Array.isArray(parsed.permissions.deny) || !parsed.permissions.deny.every((x) => typeof x === 'string')) {
          throw new Error(`Invalid "permissions.deny" in ${file}. Refusing to start local chat without ${label}.`);
        }
        addRules(deny, parsed.permissions.deny, baseDirs);
      }
      if (parsed.permissions.ask !== undefined) {
        if (!Array.isArray(parsed.permissions.ask) || !parsed.permissions.ask.every((x) => typeof x === 'string')) {
          throw new Error(`Invalid "permissions.ask" in ${file}. Refusing to start local chat without ${label}.`);
        }
        addRules(ask, parsed.permissions.ask, baseDirs);
      }
    }
    if (parsed.hooks !== undefined) {
      if (!isPlainObject(parsed.hooks)) {
        throw new Error(`Invalid "hooks" in ${file}. Refusing to start local chat without ${label}.`);
      }
      if (onlyPreToolUse) {
        if (parsed.hooks.PreToolUse !== undefined) {
          if (!Array.isArray(parsed.hooks.PreToolUse)) {
            throw new Error(`Invalid "hooks.PreToolUse" in ${file}. Refusing to start local chat without ${label}.`);
          }
          addHooks('PreToolUse', parsed.hooks.PreToolUse);
        }
      } else if (trusted) {
        for (const [eventName, entries] of Object.entries(parsed.hooks)) {
          if (!Array.isArray(entries)) {
            throw new Error(`Invalid "hooks.${eventName}" in ${file}. Refusing to start local chat without ${label}.`);
          }
          addHooks(eventName, entries);
        }
      }
    }
  }

  addRules(deny, AI_CLI_DENY, [resolvedCwd]);
  // Claude Code's own messaging to other chats: a local model gives no work. Ollama accounts have no such tool (OLLAMA_TOOLS).
  if (local.kind !== 'ollama') addRules(deny, ['SendMessage'], [resolvedCwd]);

  // Subagents are disabled on Ollama accounts via --tools, so the reader SubagentStart hook is only needed on servers.
  if (readOnly && local.kind !== 'ollama') {
    addHooks('SubagentStart', [{ hooks: [READER_SUBAGENT_HOOK] }]);
  }

  const out: Record<string, unknown> = {
    autoCompactEnabled: false,
    skipWebFetchPreflight: true,
    env: localPinnedEnv(checked.baseUrl, localAuthToken(local), model),
  };
  out.permissions = { deny, ...(ask.length ? { ask } : {}) };
  if (Object.keys(hooks).length) {
    out.hooks = hooks;
  }
  return out;
}

// Is this file of the repository, wherever it leads as a link? Not when that is outside, or one of git's own.
function isInRepo(file: string, repo: string): boolean {
  const rel = path.relative(realpathSync(repo), realpathSync(file));
  return !path.isAbsolute(rel) && !['..', '.git'].includes(rel.split(path.sep)[0]!.toLowerCase());
}

// Reads the repo's CLAUDE.md (or .claude/CLAUDE.md), cut at ~2,000 words with a note naming where the rest is.
export function readRepoClaudeMd(cwd: string, maxWords = MAX_REPO_CLAUDE_MD_WORDS): { relPath: string; content: string; truncated: boolean } | null {
  const candidates = ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')];
  for (const relPath of candidates) {
    const full = path.join(cwd, relPath);
    let raw: string;
    try {
      if (!isInRepo(full, cwd)) continue;
      raw = readPlain(full);
    } catch {
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const re = /\S+/g;
    let count = 0;
    let cutAt = trimmed.length;
    let truncated = false;
    let match: RegExpExecArray | null;
    while ((match = re.exec(trimmed)) !== null) {
      count++;
      if (count === maxWords) cutAt = match.index + match[0].length;
      if (count > maxWords) {
        truncated = true;
        break;
      }
    }
    const content = truncated
      ? `${trimmed.slice(0, cutAt).trimEnd()}\n\n[Truncated at ${maxWords.toLocaleString('en-US')} words — read ${relPath} in this folder for the rest.]`
      : trimmed;
    return { relPath, content, truncated };
  }
  return null;
}

async function fetchJson(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: true; status: number; data: Json } | { ok: false; status: number | null; error: string }> {
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal?.aborted) ac.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref();
  try {
    const res = await fetchFn(url, { method: 'GET', headers: { accept: 'application/json' }, signal: ac.signal });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    const data = (await res.json()) as Json;
    return { ok: true, status: res.status, data };
  } catch (err) {
    const msg = err instanceof Error ? (err.name === 'AbortError' ? 'timed out' : err.message) : String(err);
    return { ok: false, status: null, error: msg };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function parseOllamaPs(data: Json): LocalLoadedModel[] {
  const list = Array.isArray(data?.models) ? data.models : [];
  const out: LocalLoadedModel[] = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const name = typeof m.name === 'string' ? m.name : typeof m.model === 'string' ? m.model : '';
    if (!name) continue;
    out.push({ name, contextLength: num(m.context_length) });
  }
  return out;
}

export function findLoadedContext(loaded: readonly LocalLoadedModel[], model: string | null | undefined): number | null {
  if (!model || !loaded.length) return null;
  const exact = loaded.find((m) => m.name === model && m.contextLength);
  if (exact?.contextLength) return exact.contextLength;
  const base = model.replace(/:latest$/, '');
  const loose = loaded.find((m) => m.name.replace(/:latest$/, '') === base && m.contextLength);
  return loose?.contextLength ?? null;
}

// Read-only probe for Ollama (/api/tags + /api/ps) or a server (/v1/models). Never starts Ollama or downloads models.
export async function probeLocalEndpoint(
  kind: 'ollama' | 'server',
  rawBaseUrl: string,
  options: { fetch?: typeof fetch; timeoutMs?: number; signal?: AbortSignal; fallbackContextWindow?: number } = {},
): Promise<LocalProbeResult> {
  const checked = validateLocalBaseUrl(rawBaseUrl);
  if (!checked.ok) {
    return { reachable: false, models: [], loadedModels: [], error: checked.error };
  }
  const fetchFn = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const fallbackCtx = options.fallbackContextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW;

  if (kind === 'ollama') {
    const [tagsRes, psRes] = await Promise.all([
      fetchJson(`${checked.baseUrl}/api/tags`, fetchFn, timeoutMs, options.signal),
      fetchJson(`${checked.baseUrl}/api/ps`, fetchFn, timeoutMs, options.signal),
    ]);
    if (!tagsRes.ok) {
      return { reachable: false, models: [], loadedModels: [], error: tagsRes.error };
    }
    const loadedModels = psRes.ok ? parseOllamaPs(psRes.data) : [];
    const rawModels = Array.isArray(tagsRes.data?.models) ? tagsRes.data.models : [];
    const models: ModelInfo[] = [];
    for (const m of rawModels) {
      if (!m || typeof m !== 'object') continue;
      const id = typeof m.name === 'string' ? m.name : typeof m.model === 'string' ? m.model : '';
      if (!id) continue;
      models.push({
        id,
        label: id,
        efforts: [],
        contextWindow: findLoadedContext(loadedModels, id) ?? fallbackCtx,
        sizeBytes: num(m.size),
      });
    }
    return { reachable: true, models, loadedModels, error: null };
  }

  const res = await fetchJson(`${checked.baseUrl}/v1/models`, fetchFn, timeoutMs, options.signal);
  if (!res.ok) {
    return { reachable: false, models: [], loadedModels: [], error: res.error };
  }
  const rawModels = Array.isArray(res.data?.data) ? res.data.data : [];
  const models: ModelInfo[] = [];
  for (const m of rawModels) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id.trim()) continue;
    const ctx = num(m.max_model_len) ?? num(m.context_length) ?? fallbackCtx;
    models.push({
      id: m.id,
      label: m.id,
      efforts: [],
      contextWindow: ctx,
      sizeBytes: null,
    });
  }
  return { reachable: true, models, loadedModels: [], error: null };
}

export function createLocalAdapter(options: LocalAdapterOptions = {}): Adapter {
  const commandArgs = options.commandArgs ?? [];
  const home = options.home ?? os.homedir();
  const fetchFn = options.fetch ?? globalThis.fetch;
  const probeTimeoutMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  if (options.configDir) rmSync(options.configDir, { recursive: true, force: true });
  const findCommand = () => findCli(options.command ?? 'claude', home);
  const newDir = () => {
    if (options.configDir) mkdirSync(options.configDir, { recursive: true, mode: 0o700 });
    return mkdtempSync(options.configDir ? path.join(options.configDir, 'local-chat-') : path.join(os.tmpdir(), 'orchestrator-local-'));
  };

  // Live /api/ps cache by normalized baseUrl so turns pick up the loaded model's actual context_length.
  const loadedByUrl = new Map<string, LocalLoadedModel[]>();

  const refreshPs = (baseUrl: string): void => {
    void fetchJson(`${baseUrl}/api/ps`, fetchFn, Math.min(probeTimeoutMs, 1_500)).then((res) => {
      if (res.ok) loadedByUrl.set(baseUrl, parseOllamaPs(res.data));
    });
  };

  return {
    provider: 'local',

    async probeUrl(kind, baseUrl, opts) {
      const res = await probeLocalEndpoint(kind, baseUrl, { fetch: fetchFn, timeoutMs: probeTimeoutMs, signal: opts?.signal });
      const checked = validateLocalBaseUrl(baseUrl);
      if (checked.ok && res.reachable && kind === 'ollama') loadedByUrl.set(checked.baseUrl, res.loadedModels);
      return res;
    },

    async probe(account, probeOpts) {
      const command = findCommand();
      const local = account.local;
      const cliVersion = command
        ? await runCommand(command, [...commandArgs, '--version'], { env: minimalCliEnv(home), signal: probeOpts?.signal })
            .then(parseVersion)
            .catch(() => null)
        : null;
      const testedVersion = cliVersion !== null && TESTED_CLAUDE_VERSIONS.includes(cliVersion);
      if (!local) {
        return {
          installed: !!command,
          signedIn: null,
          plan: 'Local',
          models: [],
          cliVersion,
          testedVersion,
          localStatus: { reachable: false, loadedModels: [], error: 'Missing local account configuration.' },
        } satisfies AccountProbe;
      }
      const fallbackCtx = local.contextWindow > 0 ? local.contextWindow : DEFAULT_LOCAL_CONTEXT_WINDOW;
      const probed = await probeLocalEndpoint(local.kind, local.baseUrl, {
        fetch: fetchFn,
        timeoutMs: probeTimeoutMs,
        signal: probeOpts?.signal,
        fallbackContextWindow: fallbackCtx,
      });
      const checked = validateLocalBaseUrl(local.baseUrl);
      if (checked.ok && probed.reachable && local.kind === 'ollama') {
        loadedByUrl.set(checked.baseUrl, probed.loadedModels);
      }
      const models =
        probed.models.length > 0
          ? probed.models
          : probed.reachable && local.kind === 'server' && local.defaultModel
            ? [{ id: local.defaultModel, label: local.defaultModel, efforts: [], contextWindow: fallbackCtx, sizeBytes: null }]
            : [];
      return {
        installed: !!command,
        signedIn: null,
        plan: local.kind === 'ollama' ? 'Ollama' : 'Server',
        models,
        cliVersion,
        testedVersion,
        localStatus: {
          reachable: probed.reachable,
          loadedModels: probed.loadedModels,
          error: probed.error,
        },
      } satisfies AccountProbe;
    },

    async start(wanted) {
      if (wanted.screen) throw new Error('Local accounts do not run on a screen of their own.');
      if (wanted.permissionMode === 'auto') throw new Error('Local accounts do not support Auto mode.');
      const local = wanted.account.local;
      if (!local) throw new Error('Local account is missing its server configuration.');
      const checked = validateLocalBaseUrl(local.baseUrl);
      if (!checked.ok) throw new Error(checked.error);
      const command = findCommand();
      if (!command) throw new Error(CLAUDE_MISSING);
      if (!wanted.account.configDir) throw new Error('Local account is missing its isolated config folder.');

      // Build settings first: fail closed if ~/.claude/settings.json or repo/worktree .claude/settings*.json cannot be read/parsed.
      const settingsObj = buildLocalSettings(wanted.cwd, local, wanted.model, wanted.readOnly, home, wanted.repoPath, wanted.trusted);
      const env = localEnv(wanted.account, wanted.model, home);

      // Seed loaded models from account's last probe if we haven't cached this URL yet.
      if (local.kind === 'ollama' && !loadedByUrl.has(checked.baseUrl) && wanted.account.localStatus?.loadedModels?.length) {
        loadedByUrl.set(checked.baseUrl, wanted.account.localStatus.loadedModels);
      }

      // Append repo CLAUDE.md (truncated at ~2,000 words) because `--setting-sources user` does not read it.
      const repoMd = readRepoClaudeMd(wanted.cwd);
      const instructions = repoMd
        ? `${wanted.instructions}\n\nRepository instructions (from ${repoMd.relPath}; Flockwork's rules above take precedence):\n${repoMd.content}`
        : wanted.instructions;

      const sessionId = wanted.resumeSessionId ?? randomUUID();
      const resumes = hasTranscript(claudeConfigRoot(wanted.account, home), sessionId);
      const resumeSessionId = resumes ? wanted.resumeSessionId : null;
      const startOptions = {
        ...wanted,
        effort: null, // local models never take effort
        instructions,
        resumeSessionId,
        forkSession: false,
      };

      const dir = forStart(newDir);
      const cleanup = () => removeDir(dir);
      try {
        const settingsFile = path.join(dir, 'settings.json');
        forStart(() => writeFileSync(settingsFile, JSON.stringify(settingsObj), { mode: 0o600, flag: 'wx' }));
        const args = [
          ...commandArgs,
          ...STREAM_ARGS,
          ...claudeArgs(startOptions, sessionId, null, forStart(() => writeInstructions(startOptions, dir))),
          ...(local.kind === 'ollama' ? ['--tools', OLLAMA_TOOLS] : []),
          '--setting-sources', 'user',
          '--settings', settingsFile,
        ];
        const child = spawn(command, args, {
          cwd: startOptions.cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: true,
        });
        void watchGroup(child);
        child.once('exit', cleanup);
        child.once('error', cleanup);
        await new Promise<void>((resolve, reject) => {
          child.once('spawn', resolve);
          child.once('error', reject);
        });
        const fallbackCtx = local.contextWindow > 0 ? local.contextWindow : DEFAULT_LOCAL_CONTEXT_WINDOW;
        return new ClaudeChat(child, sessionId, options.stopGraceMs ?? 1_000, startOptions.saveImage, 0, null, {
          provider: 'local',
          noCost: true,
          noLimits: true,
          noEffort: true,
          forbidAuto: true,
          restartOnModelChange: true,
          onWorks: local.kind === 'ollama' ? () => refreshPs(checked.baseUrl) : undefined,
          resolveContextWindow: (reportedModel) => {
            if (local.kind === 'ollama') {
              const loaded = loadedByUrl.get(checked.baseUrl) ?? wanted.account.localStatus?.loadedModels ?? [];
              const live = findLoadedContext(loaded, reportedModel ?? wanted.model);
              if (live) return live;
            }
            return fallbackCtx;
          },
        });
      } catch (err) {
        cleanup();
        throw err;
      }
    },

    sessionFile(account, sessionId, cwd) {
      return findTranscript(claudeConfigRoot(account, home), sessionId, cwd)?.file ?? null;
    },

    // Its own folder's sessions, so that Import can bring a removed chat back. Not one that a program outside has open: the app
    // follows no local chat, so it would not see when that one closes.
    async listExisting(account) {
      if (!account.configDir) return []; // else it would be ~/.claude
      return (await listClaudeChats(account, home, ownPids)).filter((e) => !e.openElsewhere);
    },

    // Without the cost that the CLI works out, and without a place to follow it from.
    async readTranscript(account, sessionId) {
      const read = account.configDir ? await readClaudeTranscript(account, home, sessionId) : null;
      return read && { ...read, costUsd: null, cursor: null };
    },
  };
}
