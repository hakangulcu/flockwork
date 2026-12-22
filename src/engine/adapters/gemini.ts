// The Gemini adapter: one Antigravity (`agy`) process per chat, on a screen of its own (gemini-screen.ts) or without one. Here:
// `agy acp`, through the Agent Client Protocol.
//
// How agy behaves (agy 1.6.0, checked live):
// - session/new connects the session's MCP servers before it answers: the app server saw
//   server/discover, initialize and tools/list, then session/new returned. start() resolves only
//   after session/new (or session/load) and the config options are done, so a first prompt always
//   finds the app's tools.
// - Model, thinking level and mode are session config options (model=gemini-4-neon, thought_level=high,
//   mode=default|accept-edits|auto|plan). `agy models` lists the models with no session and no tokens.
// - The modes, as session/new describes them: default "Ask before edits and commands, per your permission settings",
//   accept-edits, auto "Approve edits and safe commands; ask before irreversible actions", plan "Plan carefully before
//   executing a task". "default" is the strictest: Ask first maps to it, and shell commands the user's agy settings
//   allow still run unasked (git add and commit did). The window says so next to Ask first.
// - Each turn reports usage_update (context used/size) and the prompt response carries the turn's tokens.
// - session/load replays the old conversation as session/update notifications before it answers;
//   those are dropped, the core keeps its own transcript.
// - agy takes input during a turn, though ACP does not say so (measured): a second session/prompt sent while one runs is
//   read at the next model step, also while a command runs, which is not killed. The first request then ends at once with
//   stopReason end_turn and the turn goes on under the newest one, so a turn is over when its last open prompt ends. The
//   usage of each response counts what its part of the turn used. sendNow() works this way, except for slash commands and
//   while a permission request waits: those go when the turn ends and when the request is answered.
// - While a command runs agy sends nothing, however long it takes (a 97 s sleep: no update after the first seconds).
// - session/cancel ends every open prompt at once (stopReason cancelled) and the running command with it; the call's
//   "failed" update can come just after. The session takes the next prompt as usual.
// - Reading chats (readOnly): ACP cannot take tools away from agy, so the session runs in agy's "default" mode,
//   where agy asks before it changes files, and the adapter refuses every permission request whose tool kind
//   edits, deletes or moves files; the rest is allowed in auto mode as usual. Checked with the fake agent only:
//   whether agy 1.6.0 asks for every edit in "default" mode is not confirmed.
// - ACP has no questions to the user: Gemini chats never reach 'asked_you'.
// - Slash commands come as available_commands_update ({ name, description, input: { hint } }) and run when sent
//   as prompt text ("/name args"). Image prompts only when initialize advertises promptCapabilities.image;
//   tool calls carry { type: 'diff', path, oldText, newText } and image content. Checked with the fake agent only.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as acp from '@agentclientprotocol/sdk';
import { isAuthError } from '../../shared/clean.js';
import type { Account, Effort, ExistingChat, LimitWindow, ModelInfo, TranscriptItem } from '../../shared/protocol.js';
import { EFFORTS, chatEnv, findCli, nearest, parseLine, parseVersion, removeDir, runCommand, stopProcess, withEmptyDir, withTimeout } from './common.js';
import type { AcpAside, AcpProgram, AcpSink } from './acp.js';
import { AcpChat, acpStream, initializeParams, num } from './acp-chat.js';
import { runAuthCommand, startAuthPty } from './auth-pty.js';
import { geminiBrainDir, geminiEnv, geminiHome, inspectSecondaryGemini, isSecondaryGemini, syncSecondaryGeminiConfig } from './gemini-common.js';
import { GeminiAgents } from './gemini-agents.js';
import { writeChatFolder } from './gemini-config.js';
import { firstGeminiPrompt, geminiSubagentIds, logOf, readGeminiTranscript, type Call } from './gemini-log.js';
import { geminiOpenElsewhereIds, geminiOpenSessions, geminiOpenSince, ownGeminiPids, type GeminiPresenceOptions } from './gemini-presence.js';
import { AGY_SCREEN_ENV, GeminiScreen } from './gemini-screen.js';
import { loadPty } from './pty-screen.js';
import { SessionLoadError, type AccountProbe, type Adapter, type ChatProcess, type LimitsRead, type StartOptions } from './types.js';

export const TESTED_AGY_VERSIONS = ['1.6.0', '1.6.1', '1.6.2'];
// What agy prints when no one is signed in; matched loosely, as no agy version's exact text is pinned here. Anything
// else that fails says nothing about the sign-in.
const SIGNED_OUT = /not (signed|logged) in|please (sign|log) ?in|unauthenticated|not authenticated/i;
// An agy that does not know `usage` or `--json` at all: distinct from transient failures or being signed out.
const UNSUPPORTED_USAGE =
  /(?:unknown|unrecognized|invalid|unexpected)\s+(?:sub)?(?:command|option|argument|flag)|not a (?:valid )?(?:sub)?command|flag provided but not defined|no such command/i;

export interface GeminiAdapterOptions {
  command?: string; // default: `agy` on PATH, else ~/.local/bin/agy
  commandArgs?: string[]; // put before agy's own arguments (tests run a fake agent through node)
  // A chat in a task's worktree may use the repository's .git folder: git needs it there, and agy's sandbox hides it. Off:
  // agy takes the folder as part of the workspace, so commands in its sandbox could also change .git/hooks and .git/config,
  // which git then runs and reads outside every sandbox.
  repoGitFolder?: boolean;
  home?: string; // default: the user's home folder
  configDir?: string; // a folder of this adapter's own for the files of the chats; emptied when the adapter is made
  timeoutMs?: number; // opening a chat or listing chats gives up after this (default 30 s)
  stopGraceMs?: number; // stop(): how long agy may take to end by itself before it is killed (default 1 s)
  presence?: GeminiPresenceOptions; // optional test overrides for lock / recent-write detection
}

type Json = Record<string, any>;

export function createGeminiAdapter(options: GeminiAdapterOptions = {}): Adapter {
  const commandArgs = options.commandArgs ?? [];
  const timeoutMs = options.timeoutMs ?? 30_000;
  const stopGraceMs = options.stopGraceMs ?? 1_000;
  const home = options.home ?? os.homedir();
  const command = () => findCli(options.command ?? 'agy', home); // looked up on every use: an install is found without a restart
  const lastPlan = new Map<string, string | null>(); // subscription tier per account id
  const modelsByAccount = new Map<string, ModelInfo[]>(); // as `agy models` last listed them, per account id
  const envFor = (account: Pick<Account, 'configDir'>, forChat = false): NodeJS.ProcessEnv =>
    geminiEnv(account, home, { forChat });
  const missingSecondary = (account: Pick<Account, 'configDir'>): boolean =>
    isSecondaryGemini(account, home) && !fs.existsSync(geminiHome(account, home));
  const newChatDir = () => {
    if (options.configDir) fs.mkdirSync(options.configDir, { recursive: true, mode: 0o700 });
    return fs.mkdtempSync(options.configDir ? path.join(options.configDir, 'chat-') : path.join(os.tmpdir(), 'orchestrator-chat-'));
  };
  const listModels = async (agy: string, account: Pick<Account, 'id' | 'configDir'>, cwd: string, signal?: AbortSignal) => {
    const listed = parseModels(await runCommand(agy, [...commandArgs, 'models'], { cwd, env: envFor(account), timeoutMs: 60_000, signal }));
    modelsByAccount.set(account.id, listed);
    return listed;
  };
  // What an engine that was killed left behind.
  if (options.configDir) fs.rmSync(options.configDir, { recursive: true, force: true });

  // Prepares managed config files and enforces the security floor before starting any secondary Gemini chat.
  // Throws one plain sentence if any protection cannot be applied, so the chat never starts weaker than ~/.gemini.
  function prepareSecondaryStart(o: StartOptions): { settings: boolean; tools: boolean } {
    if (!isSecondaryGemini(o.account, home)) return { settings: true, tools: true };
    const sync = syncSecondaryGeminiConfig(o.account, home);
    if (sync.hooksWeaker && o.permissionMode === 'auto') {
      throw new Error(`Cannot start in Auto mode on ${o.account.name}: its hooks.json is weaker than ~/.gemini's.`);
    }
    return { settings: sync.shareRules, tools: sync.shareTools };
  }

  async function startOnScreen(agy: string, o: StartOptions, size: { cols: number; rows: number }, share: { settings: boolean; tools: boolean }): Promise<ChatProcess> {
    const { spawn: spawnPty } = loadPty();
    let models = modelsByAccount.get(o.account.id) ?? [];
    if (o.model && o.model !== 'default' && !models.length) models = await listModels(agy, o.account, home).catch(() => o.account.models);
    const dir = newChatDir();
    let ptyPid: number | null = null;
    const onExit = () => {
      if (ptyPid !== null) ownGeminiPids.delete(ptyPid);
      removeDir(dir);
    };
    try {
      const gitFolder = options.repoGitFolder ? gitFolderOf(o.cwd) : null;
      // --no-server: an agy with a server shares it with the user's own, and it outlives the chat.
      const model = o.model && o.model !== 'default' ? modelName(models, o.model, o.effort) : null;
      const args = [
        ...commandArgs,
        '--no-server',
        ...(model ? ['--model', model] : []),
        ...writeChatFolder(dir, home, o, share),
        ...(gitFolder ? ['--add-dir', gitFolder] : []),
      ];
      if (o.resumeSessionId) args.push('--conversation', o.resumeSessionId);
      const env = { ...envFor(o.account, true), ...AGY_SCREEN_ENV, LANG: process.env.LANG || 'en_US.UTF-8' };
      const pty = spawnPty(agy, args, { name: 'xterm-256color', cwd: o.cwd, env, ...size });
      ptyPid = pty.pid;
      ownGeminiPids.add(ptyPid);
      const brain = geminiBrainDir(o.account, home);
      return new GeminiScreen({
        pty,
        sessionId: o.resumeSessionId,
        brain,
        dir,
        server: o.mcp.name,
        model: model ? (models.find((m) => m.id === o.model)?.label ?? null) : null,
        effort: model ? ((model.slice(o.model.length + 1) || null) as Effort | null) : null,
        permissionMode: o.permissionMode,
        stopGraceMs,
        onExit,
      });
    } catch (err) {
      onExit();
      throw err;
    }
  }

  return {
    provider: 'gemini',

    // `agy --version`, `agy login --status` and `agy models`, in an empty folder: no session, no tokens.
    async probe(account, probeOpts) {
      const agy = command();
      if (!agy) {
        return { installed: false, signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, models: [], cliVersion: null, testedVersion: false };
      }
      const audit = inspectSecondaryGemini(account, home);
      const secMeta = {
        ...(isSecondaryGemini(account, home) ? { shareSettings: audit.shareSettings } : {}),
        ...(audit.warning ? { securityWarning: audit.warning } : {}),
      };
      return withEmptyDir(async (dir) => {
        // Binary version does not depend on account HOME and must not create a missing configDir.
        const cliVersion = await runCommand(agy, [...commandArgs, '--version'], { cwd: dir, env: chatEnv(), signal: probeOpts?.signal })
          .then(parseVersion)
          .catch(() => null);
        const testedVersion = cliVersion !== null && TESTED_AGY_VERSIONS.includes(cliVersion);
        if (missingSecondary(account)) {
          lastPlan.delete(account.id);
          return {
            installed: true,
            signedIn: false,
            plan: null,
            email: null,
            orgName: null,
            loginExpiresAt: null,
            models: [],
            cliVersion,
            testedVersion,
            ...secMeta,
          } satisfies AccountProbe;
        }
        const env = envFor(account);
        const statusRes = await runAuthCommand(agy, [...commandArgs, 'login', '--status'], {
          cwd: dir,
          env,
          timeoutMs: 15_000,
          signal: probeOpts?.signal,
        });
        const status = parseAgyLoginStatus(statusRes.stdout, statusRes.stderr, statusRes.code);
        if (status?.signedIn === false) {
          lastPlan.delete(account.id);
          return {
            installed: true,
            signedIn: false,
            plan: null,
            email: null,
            orgName: null,
            loginExpiresAt: null,
            models: [],
            cliVersion,
            testedVersion,
            ...secMeta,
          } satisfies AccountProbe;
        }
        let signedOut = false;
        const listed = await listModels(agy, account, dir, probeOpts?.signal).catch((error: Error) => {
          signedOut = SIGNED_OUT.test(error.message);
          return null;
        });
        // Signed out only when agy says so; a timeout, an outage or an empty list leaves it unknown (null).
        const signedIn = signedOut ? false : listed?.length ? true : (status?.signedIn ?? null);
        if (signedIn === false) lastPlan.delete(account.id);
        return {
          installed: true,
          signedIn,
          plan: signedIn ? (lastPlan.get(account.id) ?? null) : null,
          email: signedIn ? (status?.email ?? null) : null,
          orgName: null,
          loginExpiresAt: null,
          models: listed ?? [],
          cliVersion,
          testedVersion,
          ...secMeta,
        } satisfies AccountProbe;
      });
    },

    async signIn(account, opts) {
      const agy = command();
      if (!agy) throw new Error('agy (Antigravity) is not installed: not on PATH and not in ~/.local/bin.');
      return startAuthPty(agy, [...commandArgs, 'login'], envFor(account), opts?.screen);
    },

    async signOut(account, opts) {
      const agy = command();
      if (!agy) throw new Error('agy (Antigravity) is not installed: not on PATH and not in ~/.local/bin.');
      await withEmptyDir(async (dir) => {
        const res = await runAuthCommand(agy, [...commandArgs, 'logout'], {
          cwd: dir,
          env: envFor(account),
          timeoutMs: opts?.timeoutMs ?? 30_000,
          signal: opts?.signal,
        });
        lastPlan.delete(account.id);
        if (res.spawnError) throw res.spawnError;
        if (res.timedOut) throw new Error('agy logout timed out.');
        if (res.code !== 0) throw new Error(`agy logout failed (exit ${res.code ?? 'unknown'}).`);
      });
    },

    // `agy usage --json`, in an empty folder: no session, no tokens.
    async readLimits(account, opts): Promise<LimitsRead> {
      const agy = command();
      if (!agy || missingSecondary(account)) return null;
      return withEmptyDir(async (dir) => {
        try {
          const out = await runCommand(agy, [...commandArgs, 'usage', '--json'], {
            cwd: dir,
            env: envFor(account),
            timeoutMs: opts?.timeoutMs ?? 15_000,
            signal: opts?.signal,
          });
          return parseAgyUsageJson(out);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!opts?.signal?.aborted && UNSUPPORTED_USAGE.test(message)) return 'unsupported';
          return null;
        }
      });
    },

    async start(startOptions) {
      const agy = command();
      if (!agy) throw new Error('agy (Antigravity) is not installed: not on PATH and not in ~/.local/bin.');
      const share = prepareSecondaryStart(startOptions);
      if (startOptions.screen) return startOnScreen(agy, startOptions, startOptions.screen, share);
      const env = envFor(startOptions.account, true);
      const child = await spawnAcp(agy, commandArgs, startOptions.cwd, env);
      const chat = new AcpChat(
        child,
        startOptions,
        agyAcp(startOptions, home, (tier) => lastPlan.set(startOptions.account.id, tier)),
        stopGraceMs,
        options.repoGitFolder ? gitFolderOf(startOptions.cwd) : null,
      );
      try {
        await withTimeout(chat.open(), timeoutMs, 'agy');
      } catch (error) {
        const why = await chat.failureDetail();
        const killed = chat.killedBySignal;
        await chat.stop();
        const message = error instanceof Error ? error.message : String(error);
        const text = why ? `agy could not open the chat: ${why} (${message})` : `agy could not open the chat: ${message}`;
        if (error instanceof SessionLoadError && !killed && !isAuthError(text)) {
          throw new SessionLoadError(text);
        }
        throw new Error(text);
      }
      return chat;
    },

    // ACP session/list in an empty folder: no session is created. No agy: no chats.
    async listExisting(account) {
      const agy = command();
      if (!agy || missingSecondary(account)) return [];
      const brain = geminiBrainDir(account, home);
      const [chats, subagents] = await Promise.all([
        withEmptyDir(async (dir) => {
          let child: ChildProcessWithoutNullStreams;
          try {
            child = await spawnAcp(agy, commandArgs, dir, envFor(account));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
          }
          const connection = acp.client().connect(acpStream(child));
          try {
            return await withTimeout(listSessions(connection, account.id), timeoutMs, 'agy session/list');
          } finally {
            connection.close();
            await stopProcess(child, 1_000);
          }
        }),
        geminiSubagentIds(brain),
      ]);
      const filtered = chats.filter((c) => !subagents.has(c.sessionId));
      const openIds = await geminiOpenElsewhereIds(account, home, filtered.map((c) => c.sessionId), options.presence);
      return filtered.map((c) => (openIds.has(c.sessionId) ? { ...c, openElsewhere: true } : c));
    },

    openElsewhereIds(account, sessionIds, opts) {
      return geminiOpenElsewhereIds(account, home, sessionIds, { ...options.presence, ...opts });
    },

    openSessions: (accounts, processes, asked) => geminiOpenSessions(accounts, home, processes, options.presence, asked),

    openSince: geminiOpenSince,

    async describeSession(account, { sessionId, cwd }) {
      const brain = geminiBrainDir(account, home);
      const [title, st] = await Promise.all([firstGeminiPrompt(brain, sessionId), fs.promises.stat(logOf(brain, sessionId)).catch(() => null)]);
      return st && { accountId: account.id, sessionId, cwd, title: title ?? 'Untitled chat', model: null, lastUsedAt: st.mtime.toISOString(), openElsewhere: true, ...(title ? { first: title } : { untitled: true }) };
    },

    sessionFile(account, sessionId) {
      if (!sessionId || /[/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..') return null;
      return logOf(geminiBrainDir(account, home), sessionId);
    },

    readTranscript(account, sessionId) {
      return readGeminiTranscript(geminiBrainDir(account, home), sessionId);
    },
  };
}

// What is agy's own in a chat over ACP.
function agyAcp(o: StartOptions, home: string, onTier: (tier: string) => void): AcpProgram {
  return {
    provider: 'gemini',
    name: 'agy',
    optionIds: { model: 'model', effort: 'thought_level', mode: 'mode' },
    // A reading chat stays in "default" mode whatever its permission mode: there agy asks before it edits.
    mode: (mode, readOnly) => (mode === 'auto' && !readOnly ? 'auto' : 'default'),
    promptsInTurn: true,
    isLimit: (error) => /quota|rate.?limit|resource.?exhausted|429|limit remaining/i.test(error),
    mcpTool: (input) => (typeof input.ServerName === 'string' && typeof input.ToolName === 'string' ? { server: input.ServerName, tool: input.ToolName } : null),
    exitCode: exitCodeOf,
    limits: { command: 'usage', read: parseAgyUsage },
    opened(answer) {
      const tier = answer._meta?.antigravity?.tier?.name;
      if (typeof tier === 'string') onTier(tier);
    },
    checkMode(mode) {
      if (mode === 'auto' && isSecondaryGemini(o.account, home) && inspectSecondaryGemini(o.account, home).hooksWeaker) {
        throw new Error(`Cannot switch to Auto mode on ${o.account.name}: its hooks.json is weaker than ~/.gemini's.`);
      }
    },
    aside: (to) => new AgyAgents(geminiBrainDir(o.account, home), o.mcp.name, to),
  };
}

// agy marks a shell command "completed" when it ran, whatever it exited with: a nonzero exit is a failure.
function exitCodeOf(u: Json, text: string): number {
  const code = u.rawOutput && typeof u.rawOutput === 'object' ? (u.rawOutput.exitCode ?? u.rawOutput.exit_code) : undefined;
  return typeof code === 'number' ? code : Number(/^Command exited with code (-?\d+)/.exec(text.trimStart())?.[1] ?? 0);
}

// The subagents a chat starts, each in a session of its own: agy tells of them only in their logs, also after the turn.
class AgyAgents implements AcpAside {
  private readonly agents: GeminiAgents;
  private readonly invoked = new Map<string, Call>(); // the invoke_subagent calls without a result
  private sessionId = '';
  private timer: NodeJS.Timeout | null = null;
  private gone = false;

  constructor(brain: string, server: string, to: AcpSink) {
    const said = (item: TranscriptItem) => {
      to.item(item);
      if (item.type === 'subagent' && item.status === 'started') this.look(); // also one that was woken: its end may be no line
    };
    this.agents = new GeminiAgents(brain, server, said, (line) => to.unreadable(line), () => to.alive());
  }

  opened(sessionId: string): void {
    this.sessionId = sessionId;
    this.agents.before(sessionId);
  }

  called(callId: string, name: string, input: unknown): void {
    if (name !== 'invoke_subagent') return;
    const call: Call = { callId, name, args: (input ?? {}) as Json };
    this.invoked.set(callId, call);
    this.agents.called(this.sessionId, call);
    this.look();
  }

  answered(callId: string, text: string, ok: boolean): void {
    const invoked = this.invoked.get(callId);
    if (!invoked) return;
    this.invoked.delete(callId);
    this.agents.started(this.sessionId, invoked, text, ok);
    this.agents.look();
  }

  // While its subagents work, or one is still to be found: a few times a second. Later one of them can be woken.
  private look(): void {
    this.stopLooking();
    if (this.gone) return;
    this.timer = setTimeout(() => {
      this.agents.look();
      if (this.agents.any) this.look();
    }, this.agents.busy ? 250 : 2_000);
    this.timer.unref();
  }

  private stopLooking(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  exited(): void {
    this.gone = true;
    this.stopLooking();
    this.agents.close();
  }
}

async function listSessions(connection: acp.ClientConnection, accountId: string): Promise<ExistingChat[]> {
  await connection.agent.request('initialize', initializeParams());
  const chats: ExistingChat[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await connection.agent.request('session/list', cursor ? { cursor } : {});
    for (const s of page.sessions) {
      chats.push({
        accountId,
        sessionId: s.sessionId,
        cwd: s.cwd,
        title: s.title || 'Untitled chat',
        model: null, // not in the list; agy reports it when the session is loaded
        lastUsedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : new Date(0).toISOString(),
        openElsewhere: false, // agy does not say which sessions run elsewhere
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return chats.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

// Starts `agy acp` as its own process group (stop() ends what it started too). Rejects if it cannot start.
async function spawnAcp(
  agy: string,
  commandArgs: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(agy, [...commandArgs, 'acp'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  if (child.pid) {
    const pid = child.pid;
    ownGeminiPids.add(pid);
    child.once('exit', () => ownGeminiPids.delete(pid));
  }
  child.on('error', () => {}); // later errors (a failed kill) show up as the exit event
  return child;
}

// `agy login --status` (1.6.1) prints "Signed in as <mail> (Google OAuth)." with exit 0,
// or "Error: not signed in; ..." with exit 1. Returns null when indeterminate (older CLI or failure).
export function parseAgyLoginStatus(stdout: string, stderr: string, code: number | null): { signedIn: boolean; email: string | null } | null {
  if (code === 0) {
    const m = /Signed in as\s+([^\s()]+)/i.exec(stdout);
    if (m) return { signedIn: true, email: m[1]!.replace(/[.,;:]+$/, '') || null };
  }
  if (SIGNED_OUT.test(`${stderr}\n${stdout}`)) return { signedIn: false, email: null };
  return null;
}

// `agy models` prints "<id>\t<name>" per line, one line per model and thinking level,
// e.g. "gemini-4-neon-high\tGemini 4 Neon (High)". The session's model option takes the base id.
export function parseModels(text: string): ModelInfo[] {
  const byId = new Map<string, ModelInfo>();
  for (const line of text.split('\n')) {
    const [rawId, rawName] = line.split('\t').map((s) => s?.trim());
    if (!rawId || !rawName) continue;
    const level = /^(.*)-(low|medium|high|xhigh)$/.exec(rawId);
    const id = level ? level[1]! : rawId;
    const label = level ? rawName.replace(/\s*\([^)]*\)\s*$/, '') : rawName;
    const model = byId.get(id) ?? { id, label, efforts: [], contextWindow: null };
    if (level) model.efforts.push(level[2] as Effort);
    byId.set(id, model);
  }
  for (const model of byId.values()) model.efforts.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
  return [...byId.values()];
}

// The model as --model takes it: its id and the thinking level ("gemini-4-neon-high"). A level that the model does not have is
// the nearest below it: agy would start another model for a name it does not know.
export function modelName(models: ModelInfo[], id: string, effort: Effort | null): string {
  const known = models.find((m) => m.id === id);
  if (!effort || known?.efforts.length === 0) return id;
  const level = known ? (nearest(effort, known.efforts) ?? known.efforts[0]!) : effort;
  return `${id}-${level}`;
}

// agy's /usage answer (1.6.0) is markdown; its Gemini quotas read
//   - **Gemini Models**
//     - Weekly Limit Remaining: 89% (resets 2026-12-21 17:06 CET)
//     - Five Hour Limit Remaining: 90% (resets 2026-12-18 03:41 CET)
// The reset times are in the Mac's own time zone (agy runs here too), so the zone name is not needed. Null when the
// Gemini section or both lines are missing: nothing is guessed.
export function parseAgyUsage(text: string): { fiveHour: LimitWindow | null; weekly: LimitWindow | null } | null {
  const section = /\*\*Gemini Models\*\*([\s\S]*?)(?=\n\s*-\s*\*\*|\n#|$)/i.exec(text)?.[1];
  if (!section) return null;
  const window = (label: string): LimitWindow | null => {
    const m = new RegExp(`${label} Limit Remaining:\\s*(\\d{1,3})%(?:\\s*\\(resets (\\d{4})-(\\d\\d)-(\\d\\d) (\\d\\d):(\\d\\d))?`, 'i').exec(section);
    if (!m) return null;
    const left = Math.min(100, Number(m[1]));
    const resetsAt = m[2] ? new Date(Number(m[2]), Number(m[3]) - 1, Number(m[4]), Number(m[5]), Number(m[6])).toISOString() : null;
    return { usedPct: 100 - left, resetsAt };
  };
  const weekly = window('Weekly');
  const fiveHour = window('Five Hour');
  return weekly || fiveHour ? { fiveHour, weekly } : null;
}

// `agy usage --json` (1.6.1) prints one JSON object with `command.data.groups` holding Gemini quota buckets
// (`gemini-5h`, `gemini-weekly`), each with `remaining_fraction` and optional `reset_time`. Null when the answer
// failed, is not JSON, or carries no Gemini window: nothing is guessed.
export function parseAgyUsageJson(text: string): { fiveHour: LimitWindow | null; weekly: LimitWindow | null } | null {
  const trimmed = text.trim();
  const parsed =
    parseLine(trimmed) ??
    (() => {
      const start = trimmed.indexOf('{');
      const end = trimmed.lastIndexOf('}');
      return start >= 0 && end > start ? parseLine(trimmed.slice(start, end + 1)) : null;
    })();
  if (!parsed) return null;
  if (typeof parsed.status === 'string' && parsed.status !== 'SUCCESS') return null;
  const groups = parsed.command?.data?.groups;
  if (!Array.isArray(groups)) {
    return typeof parsed.response === 'string' ? parseAgyUsage(parsed.response) : null;
  }
  const allBuckets: Json[] = groups.flatMap((g: Json) => (Array.isArray(g?.buckets) ? g.buckets : []));
  const geminiGroup = groups.find((g: Json) => typeof g?.name === 'string' && /gemini/i.test(g.name));
  const geminiBuckets: Json[] = Array.isArray(geminiGroup?.buckets) ? geminiGroup.buckets : [];
  const pick = (id: string, win: string): LimitWindow | null => {
    const b = allBuckets.find((x) => x?.id === id) ?? geminiBuckets.find((x) => x?.window === win);
    const left = num(b?.remaining_fraction);
    if (left === null) return null;
    const usedPct = Math.min(100, Math.max(0, Math.round((1 - left) * 100)));
    const resetsAt = typeof b!.reset_time === 'string' && b!.reset_time ? b!.reset_time : null;
    return { usedPct, resetsAt };
  };
  const fiveHour = pick('gemini-5h', '5h');
  const weekly = pick('gemini-weekly', 'weekly');
  return fiveHour || weekly ? { fiveHour, weekly } : null;
}

// The repository's .git folder when `dir` is one of its worktrees, else null.
function gitFolderOf(dir: string): string | null {
  try {
    const own = path.resolve(dir, fs.readFileSync(path.join(dir, '.git'), 'utf8').replace(/^gitdir:\s*/, '').trim());
    return path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim());
  } catch {
    return null; // the repository itself, a submodule, or no repository
  }
}
