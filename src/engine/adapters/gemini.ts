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
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import * as acp from '@agentclientprotocol/sdk';
import { isAuthError } from '../../shared/clean.js';
import type { Account, Effort, ExistingChat, FileDiff, ImageRef, LimitWindow, ModelInfo, PermissionMode, SlashCommand, TranscriptItem } from '../../shared/protocol.js';
import { EFFORTS, EventHub, StderrTail, chatEnv, findCli, imageNote, nearest, parseLine, parseVersion, removeDir, slashName, killTree, runCommand, stopProcess, withEmptyDir, withTimeout } from './common.js';
import { runAuthCommand, startAuthPty } from './auth-pty.js';
import { lineDiff } from './diff.js';
import { geminiBrainDir, geminiEnv, geminiHome, inspectSecondaryGemini, isSecondaryGemini, syncSecondaryGeminiConfig } from './gemini-common.js';
import { writeChatFolder } from './gemini-config.js';
import { GeminiAgents } from './gemini-agents.js';
import { firstGeminiPrompt, geminiSubagentIds, logOf, readGeminiTranscript, type Call } from './gemini-log.js';
import { geminiOpenElsewhereIds, geminiOpenSessions, geminiOpenSince, ownGeminiPids, type GeminiPresenceOptions } from './gemini-presence.js';
import { AGY_SCREEN_ENV, GeminiScreen } from './gemini-screen.js';
import { loadPty } from './pty-screen.js';
import { SessionLoadError, type AccountProbe, type Adapter, type ChatProcess, type ChatProcessEvent, type LimitsRead, type PromptImage, type StartOptions, type TurnUsage } from './types.js';
import { AGY_UPDATES, NOT_JSON, TurnLines, failedOn, type UnreadableLine } from './unreadable.js';

// What a tool call's content holds so far; kept: each image seen in the call (by its bytes) to its file or note.
type ToolExtras = { diffs: FileDiff[]; images: ImageRef[]; notes: string[]; kept: Map<string, ImageRef | string> };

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
      const chat = new GeminiChat(
        child,
        startOptions,
        stopGraceMs,
        options.repoGitFolder ? gitFolderOf(startOptions.cwd) : null,
        home,
        (tier) => lastPlan.set(startOptions.account.id, tier),
        geminiBrainDir(startOptions.account, home),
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

function acpStream(child: ChildProcessWithoutNullStreams): acp.Stream {
  child.stdin.on('error', () => {}); // a write after exit; the exit event reports it
  return acp.ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
  );
}

function initializeParams(): acp.InitializeRequest {
  return { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'orchestrator', version: '0' } };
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

function contentText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((b) => {
      const inner = b?.type === 'content' ? b.content : b;
      return inner?.type === 'text' && typeof inner.text === 'string' ? inner.text : '';
    })
    .filter(Boolean)
    .join('\n');
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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

interface PendingPermission {
  options: acp.PermissionOption[];
  resolve: (response: acp.RequestPermissionResponse) => void;
}

interface Queued {
  text: string;
  images: PromptImage[];
  byApp?: boolean; // a word from this adapter to the running turn, not a message someone sent
}

class GeminiChat implements ChatProcess {
  readonly provider = 'gemini' as const;
  readonly sessionOpened = true; // start() resolves only after initialize + session/new or session/load succeeded
  private readonly hub = new EventHub();
  private readonly stderr = new StderrTail();
  private readonly connection: acp.ClientConnection;
  private readonly permissions = new Map<string, PendingPermission>();
  private readonly toolCalls = new Set<string>();
  private readonly toolResults = new Set<string>();
  private readonly toolExtras = new Map<string, ToolExtras>(); // until the result
  private imageInput = false;
  private sessionId = '';
  private configOptions: acp.SessionConfigOption[] = [];
  private permissionMode: PermissionMode;
  private instructionsPending: boolean;
  private replaying = false;
  private inTurn = false;
  private queued: Queued[] = []; // sent during the turn, not given to agy yet
  private unseen: string[] = []; // given to agy since the model's last word
  private readonly kinds = new Map<string, string>(); // tool call id -> its kind
  private readonly names = new Map<string, string>(); // tool call id -> its tool's name
  private refusalSaid = false; // this turn's chat knows why a tool was refused
  private commandRuns = false; // a slash command's prompt is open
  private openPrompts = 0; // session/prompt requests without an answer; the turn ends with the last
  private sum = { input: null as number | null, output: null as number | null, cacheRead: null as number | null };
  private limitHit = false;
  private canceled = false; // the app stopped this turn
  private error: string | null = null; // of a prompt of this turn: what was sent into it may be unread
  private text = { kind: '' as '' | 'assistant_text' | 'thinking', id: '', value: '' };
  // The turn's last texts with no tool call between them (the app's tell aside).
  private lastTexts: string[] = [];
  private textOpen = false; // no tool call since the last text
  private sentDuring = false;
  // Every text since a message came during the turn, and the one being written then: agy ends the earlier prompt at once
  // and goes on under the new one, so any of them may be the final answer to what came before.
  private kept: string[] = [];
  private context: { used: number | null; size: number | null } = { used: null, size: null };
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private permissionCounter = 0;
  // agy numbers nothing for us; ids start over in every process, so each process gets its own prefix.
  private readonly permissionPrefix = `perm-${randomBytes(4).toString('hex')}`;
  private arrived: string[] = []; // the updates agy sent, by type, until the SDK hands them on
  private readonly turnLines = new TurnLines(AGY_UPDATES);
  private stopping = false;
  private exited = false;
  private exitSignal: NodeJS.Signals | null = null;
  // The subagents it starts, each in a session of its own: agy tells of them only in their logs, also after the turn.
  private readonly agents: GeminiAgents;
  private readonly invoked = new Map<string, Call>(); // its invoke_subagent calls without a result
  private agentsTimer: NodeJS.Timeout | null = null;

  get killedBySignal(): boolean {
    return this.exitSignal !== null;
  }

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: StartOptions,
    private readonly stopGraceMs: number,
    private readonly gitFolder: string | null, // outside the chat's folder, for agy to let in
    private readonly realHome: string,
    private readonly onTier: (tier: string) => void,
    brain: string,
  ) {
    const said = (item: TranscriptItem) => {
      this.item(item);
      if (item.type === 'subagent' && item.status === 'started') this.lookAtAgents(); // also one that was woken: its end may be no line
    };
    this.agents = new GeminiAgents(brain, options.mcp.name, said, (line) => this.unreadable(line), () => this.hub.emit({ type: 'alive' }));
    this.permissionMode = options.permissionMode;
    this.instructionsPending = !options.resumeSessionId && options.instructions.trim() !== '';
    child.stderr.on('data', (d) => this.stderr.push(d));
    child.once('exit', (code, signal) => this.onExit(code, signal));
    const app = acp
      .client()
      .onNotification('session/update', ({ params }) => {
        try {
          this.onUpdate(params);
        } catch (error) {
          // An update this adapter does not understand must never reach the engine as an exception.
          this.unreadable(failedOn((params.update as Json).sessionUpdate, error));
        }
      })
      .onRequest('session/request_permission', ({ params }) => this.onPermission(params));
    this.connection = app.connect(acpStream(child));
    const decoder = new StringDecoder('utf8');
    let parts: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      const [end, ...more] = decoder.write(chunk).split('\n');
      parts.push(end!);
      if (!more.length) return;
      const lines = [parts.join(''), ...more];
      parts = [lines.pop()!];
      for (const line of lines) this.onLine(line);
    });
  }

  // The SDK drops a line that is not JSON, and an update in a form that it does not know, without a word to this adapter.
  private onLine(line: string): void {
    const m = parseLine(line);
    if (!m) return line.trim() ? this.unreadable(NOT_JSON) : undefined;
    if (m.method !== 'session/update' || this.replaying || m.params?.sessionId !== this.sessionId) return;
    const type = m.params?.update?.sessionUpdate;
    if (AGY_UPDATES.has(type)) this.arrived.push(type);
    else this.turnLines.got({ type });
  }

  private unreadable(...lines: UnreadableLine[]): void {
    if (lines.length) this.hub.emit({ type: 'unreadable', lines });
  }

  async open(): Promise<void> {
    const agent = this.connection.agent;
    const init = await agent.request('initialize', initializeParams());
    this.imageInput = init.agentCapabilities?.promptCapabilities?.image === true;
    const mcpServers: acp.McpServer[] = [
      {
        type: 'http',
        name: this.options.mcp.name,
        url: this.options.mcp.url,
        headers: Object.entries(this.options.mcp.headers).map(([name, value]) => ({ name, value })),
      },
    ];
    const more = this.gitFolder && init.agentCapabilities?.sessionCapabilities?.additionalDirectories ? { additionalDirectories: [this.gitFolder] } : {};
    let opened: { configOptions?: acp.SessionConfigOption[] | null; _meta?: Json | null };
    if (this.options.resumeSessionId) {
      if (!init.agentCapabilities?.loadSession) throw new SessionLoadError('This agy cannot continue a session (no session/load).');
      this.sessionId = this.options.resumeSessionId;
      this.replaying = true;
      try {
        opened = await agent.request('session/load', { sessionId: this.sessionId, cwd: this.options.cwd, mcpServers, ...more });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new SessionLoadError(msg);
      } finally {
        this.replaying = false;
      }
    } else {
      const created = await agent.request('session/new', { cwd: this.options.cwd, mcpServers, ...more });
      this.sessionId = created.sessionId;
      opened = created;
    }
    const tier = (opened._meta as Json | undefined)?.antigravity?.tier?.name;
    if (typeof tier === 'string') this.onTier(tier);
    this.configOptions = opened.configOptions ?? [];
    this.agents.before(this.sessionId);
    this.hub.emit({ type: 'session', sessionId: this.sessionId });
    this.hub.emit({ type: 'image_input', supported: this.imageInput });

    if (this.options.model && this.options.model !== 'default') {
      await this.setOption('model', this.options.model);
    } else {
      const current = this.configOptions.find((o) => o.id === 'model')?.currentValue;
      if (typeof current === 'string' && current) {
        this.hub.emit({ type: 'settings', model: { id: current, label: null } });
      }
    }
    if (this.options.effort) await this.setOption('thought_level', this.thoughtLevel(this.options.effort));
    await this.setOption('mode', this.agyMode());
  }

  // A reading chat stays in "default" mode whatever its permission mode: there agy asks before it edits.
  private agyMode(): string {
    return this.options.readOnly ? 'default' : agyMode(this.permissionMode);
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  // Why agy failed to open: the last lines it wrote to stderr (waits briefly for it to exit).
  async failureDetail(): Promise<string> {
    if (!this.exited) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        this.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return this.stderr.value;
  }

  prompt(text: string, images: PromptImage[] = []): void {
    if (this.inTurn) return this.sendNow(text, images);
    this.inTurn = true;
    this.canceled = false;
    this.turnLines.begins();
    this.lastTexts = [];
    this.textOpen = false;
    this.kept = [];
    this.sentDuring = false;
    this.refusalSaid = false;
    this.sum = { input: null, output: null, cacheRead: null };
    this.limitHit = false;
    this.error = null;
    this.unseen = [];
    this.setState('working');
    void this.send({ text, images });
  }

  sendNow(text: string, images: PromptImage[] = []): void {
    if (!this.inTurn) return this.prompt(text, images);
    this.queued.push({ text, images });
    this.sendQueued();
  }

  // Gives agy the messages at the head of the queue, inside the running turn. A slash command waits for the turn's end,
  // and so does what came after it; nothing goes in while a permission request waits for the user.
  private sendQueued(): void {
    if (!this.queued.length || this.permissions.size > 0 || slashName(this.queued[0]!.text) || this.commandRuns) return;
    void this.send(this.nextQueued()!);
  }

  answerQuestion(): void {
    // ACP has no questions to the user.
  }

  answerPermission(requestId: string, allow: boolean): void {
    const pending = this.permissions.get(requestId);
    if (!pending) return;
    this.permissions.delete(requestId);
    pending.resolve(choose(pending.options, allow));
    if (this.permissions.size === 0 && this.state === 'needs_permission') this.setState('working');
    this.sendQueued();
  }

  async setModel(model: string): Promise<void> {
    await this.setOption('model', model, true);
  }

  async setEffort(effort: Effort): Promise<void> {
    await this.setOption('thought_level', this.thoughtLevel(effort), true);
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (mode === 'auto' && isSecondaryGemini(this.options.account, this.realHome)) {
      if (inspectSecondaryGemini(this.options.account, this.realHome).hooksWeaker) {
        throw new Error(`Cannot switch to Auto mode on ${this.options.account.name}: its hooks.json is weaker than ~/.gemini's.`);
      }
    }
    this.permissionMode = mode;
    await this.setOption('mode', this.agyMode());
    if (mode === 'auto') {
      for (const id of [...this.permissions.keys()]) this.answerPermission(id, true);
    }
  }

  async interrupt(): Promise<string[]> {
    if (!this.inTurn) return [];
    this.canceled = true;
    const unread = [...this.unseen, ...this.queued.filter((q) => !q.byApp).map((q) => q.text)];
    this.queued = [];
    // ACP: after session/cancel the client answers open permission requests with "cancelled".
    for (const pending of this.permissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    this.permissions.clear();
    await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
    return unread;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.queued = [];
    await stopProcess(this.child, this.stopGraceMs, async () => {
      if (this.inTurn && !this.exited) await this.interrupt().catch(() => []);
      this.connection.close();
    });
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  // One session/prompt request. A turn has several open when messages came during it: it ends (one turn_end) when the
  // last is answered and nothing is queued.
  private async send(next: { text: string; images: PromptImage[] }): Promise<void> {
    this.openPrompts++;
    this.commandRuns = !!slashName(next.text);
    let body = next.text;
    // The app's instructions go with the first message that is not a slash command.
    const withInstructions = this.instructionsPending && !slashName(next.text);
    if (withInstructions) body = `${this.options.instructions.trim()}\n\n---\n\n${next.text}`;
    const prompt: acp.ContentBlock[] = [{ type: 'text', text: body }];
    if (next.images.length && this.imageInput) {
      prompt.unshift(...next.images.map((i): acp.ContentBlock => ({ type: 'image', mimeType: i.mimeType, data: i.data })));
    } else if (next.images.length) {
      this.item({ type: 'error', text: 'agy does not take images in this chat: the message went without them.' });
    }
    try {
      if (withInstructions) this.instructionsPending = false;
      const response = (await this.connection.agent.request('session/prompt', {
        sessionId: this.sessionId,
        prompt,
      })) as acp.PromptResponse & { usage?: Json };
      if (slashName(next.text) === 'usage') {
        this.flushText();
        const limits = parseAgyUsage(this.lastTexts.at(-1) ?? '');
        if (limits) this.hub.emit({ type: 'limits', ...limits });
      }
      const add = (a: number | null, b: unknown) => (num(b) === null ? a : (a ?? 0) + (b as number));
      this.sum.input = add(this.sum.input, response.usage?.inputTokens);
      this.sum.output = add(this.sum.output, response.usage?.outputTokens);
      this.sum.cacheRead = add(this.sum.cacheRead, response.usage?.cachedReadTokens);
    } catch (error) {
      if (withInstructions) this.instructionsPending = true; // agy has not taken them
      this.flushText();
      const message = error instanceof Error ? error.message : String(error);
      this.error = message;
      this.limitHit = /quota|rate.?limit|resource.?exhausted|429|limit remaining/i.test(message);
      if (!this.stopping && !this.exited) this.item({ type: 'error', text: message });
      this.queued = [];
    }
    if (--this.openPrompts > 0) return; // the turn goes on under the newest prompt
    this.flushText();
    this.commandRuns = false;
    const more = this.stopping || this.exited ? null : this.nextQueued();
    if (more) {
      void this.send(more);
      return;
    }
    this.endTurn();
  }

  private endTurn(): void {
    this.inTurn = false;
    const odd = this.turnLines.ends();
    const lost = this.arrived.splice(0); // what came in the turn, and never got to onUpdate
    if (this.exited) return;
    this.unreadable(...lost.map((type) => ({ type, why: 'an unknown form' })));
    if (!this.error && !this.canceled) this.unreadable(...odd);
    // account_limit first, so the core knows the chat is at its limit when the turn ends.
    if (this.limitHit) this.hub.emit({ type: 'account_limit', resetsAt: null });
    const usage: TurnUsage = {
      inputTokens: this.sum.input,
      outputTokens: this.sum.output,
      cacheReadTokens: this.sum.cacheRead,
      costUsd: null, // agy reports tokens, not money
      contextTokens: this.context.used,
      contextWindow: this.context.size,
    };
    const texts = [...this.kept, ...this.lastTexts];
    const earlier = this.sentDuring ? texts.slice(0, -1).join('\n\n') : '';
    this.hub.emit({ type: 'turn_end', resultText: texts.at(-1) ?? '', ...(earlier ? { earlierText: earlier } : {}), ...(this.error ? { error: this.error } : {}), usage });
    if (!this.inTurn) this.setState('idle'); // a listener may already have started the next prompt
  }

  // The messages sent during the turn, joined into one follow-up prompt; a slash command goes alone.
  private nextQueued(): Queued | null {
    if (!this.queued.length) return null;
    let n = 0;
    while (n < this.queued.length && !slashName(this.queued[n]!.text)) n++;
    const run = this.queued.splice(0, n || 1);
    this.sentDuring = true;
    this.unseen.push(...run.filter((q) => !q.byApp).map((q) => q.text));
    return { text: run.map((q) => q.text).join('\n\n'), images: run.flatMap((q) => q.images) };
  }

  private async setOption(configId: string, value: string, mustExist = false): Promise<void> {
    const option = this.configOptions.find((o) => o.id === configId);
    if (!option || option.type !== 'select') {
      if (mustExist) throw new Error(`This agy session has no "${configId}" option.`);
      return;
    }
    if (option.currentValue === value) return;
    if (!flatOptions(option).includes(value)) {
      throw new Error(`agy does not offer ${configId} "${value}" (it offers: ${flatOptions(option).join(', ')}).`);
    }
    const response = await this.connection.agent.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId,
      value,
    });
    this.configOptions = response.configOptions ?? this.configOptions;
  }

  // Effort to agy's thinking level: the same name, else the nearest level below it that the session offers.
  private thoughtLevel(effort: Effort): string {
    const option = this.configOptions.find((o) => o.id === 'thought_level');
    const offered = option ? flatOptions(option) : [];
    return nearest(effort, offered) ?? offered[0] ?? effort;
  }

  private onPermission(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> | acp.RequestPermissionResponse {
    // The app's own tools never ask (as --allowedTools does for Claude); auto mode allows everything.
    // Only agy's own tool for MCP servers can be one, called for the app's server: a title can be the text of a command, and the
    // joined name can be that of another server ("orchestrator__x"). The request may leave out what the call said before.
    const { toolCallId } = params.toolCall;
    const tool = { ...params.toolCall, name: params.toolCall.name ?? this.names.get(toolCallId) };
    const appTool = tool.name === 'call_mcp_tool' && (tool.rawInput as Json | undefined)?.ServerName === this.options.mcp.name;
    const kind = tool.kind ?? this.kinds.get(toolCallId);
    if (this.options.readOnly && !appTool && !(READER_KINDS as readonly unknown[]).includes(kind)) {
      const text =
        `Refused ${toolName(tool)}: this chat reads only, so the app lets it use only tools known to read, search, fetch, think or run a command ` +
        `(agy calls this one "${kind ?? 'unknown'}"). The task's coder changes the code.`;
      this.item({ type: 'error', text });
      this.sayRefusal(text);
      return choose(params.options, false);
    }
    if (this.permissionMode === 'auto' || appTool) return choose(params.options, true);
    this.flushText();
    const requestId = `${this.permissionPrefix}-${++this.permissionCounter}`;
    return new Promise((resolve) => {
      this.permissions.set(requestId, { options: params.options, resolve });
      this.setState('needs_permission'); // first: a listener that answers at once must find the chat waiting
      this.item({ type: 'permission_request', requestId, tool: toolName(tool), input: tool.rawInput ?? null });
    });
  }

  // agy tells the model only that its tool was refused: the app says why, once in a turn, as a message into it. After the
  // refusal itself, which agy waits for.
  private sayRefusal(text: string): void {
    // The chat goes on after this: what it wrote so far is not its last text any more, and counts all the same.
    this.flushText();
    this.kept.push(...this.lastTexts.splice(0));
    this.sentDuring = true;
    if (this.refusalSaid) return;
    this.refusalSaid = true;
    setTimeout(() => {
      if (!this.inTurn || this.stopping || this.exited) return;
      this.queued.push({ text: `[From the app] ${text} Go on without it, and say in your reply what you could not do.`, images: [], byApp: true });
      this.sendQueued();
    }, 0);
  }

  private onUpdate(params: acp.SessionNotification): void {
    if (params.sessionId !== this.sessionId) return;
    const u = params.update as Json;
    const i = this.arrived.indexOf(u.sessionUpdate);
    if (i >= 0) this.arrived.splice(i, 1);
    if (u.sessionUpdate === 'available_commands_update') return this.onCommands(u.availableCommands); // also while loading
    if (this.replaying) return;
    this.hub.emit({ type: 'alive' });
    // Not an update of a tool call: that is agy saying what the tool did.
    if (/^agent_|^tool_call$/.test(u.sessionUpdate)) {
      this.unseen = [];
      this.hub.emit({ type: 'works' });
    }
    if (typeof u.toolCallId === 'string' && typeof u.kind === 'string') this.kinds.set(u.toolCallId, u.kind);
    if (typeof u.toolCallId === 'string' && u.name && typeof u.name === 'string') this.names.set(u.toolCallId, u.name);
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        return this.appendText('assistant_text', u.messageId ?? '', u.content);
      case 'agent_thought_chunk':
        return this.appendText('thinking', u.messageId ?? '', u.content);
      case 'tool_call':
        this.flushText();
        this.toolCall(u);
        this.toolContent(u);
        if (u.status === 'completed' || u.status === 'failed') this.toolResult(u);
        return;
      case 'tool_call_update':
        this.flushText();
        if (!this.toolCalls.has(u.toolCallId) && (u.name || u.title)) this.toolCall(u);
        this.toolContent(u);
        if (u.status === 'completed' || u.status === 'failed') this.toolResult(u);
        return;
      case 'usage_update':
        this.context = { used: num(u.used), size: num(u.size) };
        return;
      case 'config_option_update':
        if (Array.isArray(u.configOptions)) this.configOptions = u.configOptions;
        return;
    }
  }

  private appendText(kind: 'assistant_text' | 'thinking', id: string, content: Json | undefined): void {
    if (content?.type !== 'text' || typeof content.text !== 'string') return;
    if (this.text.kind !== kind || this.text.id !== id) this.flushText();
    this.text = { kind, id, value: this.text.value + content.text };
    this.hub.emit({ type: 'partial', kind, text: this.text.value });
  }

  private flushText(): void {
    const { kind, value } = this.text;
    this.text = { kind: '', id: '', value: '' };
    if (!kind || !value.trim()) return;
    this.item({ type: kind, text: value });
    if (kind !== 'assistant_text') return;
    this.turnLines.said();
    this.lastTexts = this.textOpen ? [...this.lastTexts, value] : [value];
    this.textOpen = true;
  }

  private toolCall(u: Json): void {
    if (this.toolCalls.has(u.toolCallId)) return;
    this.toolCalls.add(u.toolCallId);
    this.turnLines.said();
    if (toolName(u) !== `mcp__${this.options.mcp.name}__tell`) {
      if (this.sentDuring && this.textOpen) this.kept.push(...this.lastTexts.splice(0));
      this.textOpen = false;
    }
    this.item({ type: 'tool_call', callId: u.toolCallId, name: toolName(u), input: u.rawInput ?? null, subagentOf: null });
    if (toolName(u) !== 'invoke_subagent') return;
    const call: Call = { callId: u.toolCallId, name: 'invoke_subagent', args: (u.rawInput ?? {}) as Json };
    this.invoked.set(call.callId, call);
    this.agents.called(this.sessionId, call);
    this.lookAtAgents();
  }

  // While its subagents work, or one is still to be found: a few times a second. Later one of them can be woken.
  private lookAtAgents(): void {
    this.stopLooking();
    if (this.exited) return;
    this.agentsTimer = setTimeout(() => {
      this.agents.look();
      if (this.agents.any) this.lookAtAgents();
    }, this.agents.busy ? 250 : 2_000);
    this.agentsTimer.unref();
  }

  private stopLooking(): void {
    if (this.agentsTimer) clearTimeout(this.agentsTimer);
    this.agentsTimer = null;
  }

  private onCommands(list: unknown): void {
    if (!Array.isArray(list)) return;
    const commands: SlashCommand[] = list
      .filter((c): c is Json => !!c && typeof c === 'object' && typeof c.name === 'string' && c.name !== '')
      .map((c) => ({
        name: c.name.replace(/^\//, ''),
        description: typeof c.description === 'string' ? c.description : '',
        hint: typeof c.input?.hint === 'string' ? c.input.hint : '',
      }));
    this.hub.emit({ type: 'commands', commands });
  }

  // Diffs and images a tool call carries. ACP: an update's content replaces the content before it, so the last
  // update with content counts; an image seen before in the same call reuses its file instead of a new one.
  private toolContent(u: Json): void {
    if (!Array.isArray(u.content) || this.toolResults.has(u.toolCallId)) return;
    const before = this.toolExtras.get(u.toolCallId);
    const kept = before?.kept ?? new Map<string, ImageRef | string>();
    const extras: ToolExtras = { diffs: [], images: [], notes: [], kept };
    for (const c of u.content as Json[]) {
      if (c?.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string') {
        const diff = lineDiff(c.path, typeof c.oldText === 'string' ? c.oldText : null, c.newText);
        extras.diffs = [...extras.diffs.filter((d) => d.path !== c.path), diff];
      } else if (c?.type === 'content' && c.content?.type === 'image' && typeof c.content.data === 'string') {
        const data: string = c.content.data;
        const key = createHash('sha256').update(data).digest('hex');
        let got = kept.get(key);
        if (got === undefined) {
          if (kept.size >= 8) continue;
          got = this.options.saveImage(String(c.content.mimeType ?? ''), data) ?? imageNote(data);
          kept.set(key, got);
        }
        if (typeof got === 'string') extras.notes.push(got);
        else if (!extras.images.some((i) => i.id === got.id)) extras.images.push(got);
      }
    }
    this.toolExtras.set(u.toolCallId, extras);
  }

  private toolResult(u: Json): void {
    if (this.toolResults.has(u.toolCallId)) return;
    this.toolResults.add(u.toolCallId);
    const extras = this.toolExtras.get(u.toolCallId);
    this.toolExtras.delete(u.toolCallId);
    let text = contentText(u.content) || (typeof u.rawOutput === 'string' ? u.rawOutput : u.rawOutput != null ? JSON.stringify(u.rawOutput) : '');
    const exitCode = exitCodeOf(u, text);
    const ok = u.status === 'completed' && !exitCode;
    if (extras?.notes.length) text = [text, ...extras.notes].filter(Boolean).join('\n');
    this.item({
      type: 'tool_result',
      callId: u.toolCallId,
      ok,
      text,
      ...(extras?.images.length ? { images: extras.images } : {}),
      ...(extras?.diffs.length ? { diffs: extras.diffs } : {}),
      ...(exitCode ? { exitCode } : {}),
    });
    const invoked = this.invoked.get(u.toolCallId);
    if (!invoked) return;
    this.invoked.delete(u.toolCallId);
    this.agents.started(this.sessionId, invoked, text, ok);
    this.agents.look();
  }

  private item(item: TranscriptItem): void {
    this.hub.emit({ type: 'item', item });
  }

  private setState(state: 'working' | 'needs_permission' | 'idle'): void {
    if (this.state === state) return;
    this.state = state;
    this.hub.emit({ type: 'state', state });
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitSignal = signal;
    this.stopLooking();
    this.agents.close();
    for (const pending of this.permissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    this.permissions.clear();
    this.connection.close();
    const error = this.stopping ? null : this.stderr.value || `agy exited unexpectedly (${signal ?? `code ${code}`})`;
    this.hub.emit({ type: 'exit', code, ...(signal ? { signal } : {}), error });
  }
}

// The kinds of tool a reading chat may use. The others ACP knows are edit, delete, move, switch_mode and other: "other",
// or no kind at all, can be anything, so it is refused too.
const READER_KINDS: readonly acp.ToolKind[] = ['read', 'search', 'fetch', 'think', 'execute'];

function agyMode(mode: PermissionMode): string {
  return mode === 'auto' ? 'auto' : 'default';
}

// MCP tools get the same name shape as in Claude (mcp__<server>__<tool>), so the app's tools read alike. Only agy's own tool for
// them says in its arguments which one it calls: in those of any other, the model can write what it likes.
function toolName(tool: Json): string {
  const input = tool.rawInput as Json | undefined;
  if (tool.name === 'call_mcp_tool' && input && typeof input.ServerName === 'string' && typeof input.ToolName === 'string') {
    return `mcp__${input.ServerName}__${input.ToolName}`;
  }
  return String(tool.name ?? tool.title ?? 'tool');
}

function flatOptions(option: acp.SessionConfigOption): string[] {
  if (option.type !== 'select') return [];
  return (option.options as Json[]).flatMap((o) => (Array.isArray(o.options) ? o.options.map((x: Json) => x.value) : [o.value]));
}

function choose(options: acp.PermissionOption[], allow: boolean): acp.RequestPermissionResponse {
  const kinds = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  const option = kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean);
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
}

// agy marks a shell command "completed" when it ran, whatever it exited with: a nonzero exit is a failure.
function exitCodeOf(u: Json, text: string): number {
  const code = u.rawOutput && typeof u.rawOutput === 'object' ? (u.rawOutput.exitCode ?? u.rawOutput.exit_code) : undefined;
  return typeof code === 'number' ? code : Number(/^Command exited with code (-?\d+)/.exec(text.trimStart())?.[1] ?? 0);
}
