// The Claude adapter: one `claude` process per chat, the one the user has installed. A chat has a screen of its own
// (claude-screen.ts), or runs without one: then this file drives it in stream-json mode.
//
// How the CLI behaves (claude 2.1.352, checked live):
// - `--permission-prompt-tool stdio` makes every permission question arrive as a `can_use_tool`
//   control request on stdout; without it the CLI refuses whatever would ask.
// - Mid-turn user messages are taken into the running turn at the next tool boundary;
//   a message that arrives after the last model call starts a new CLI turn with its own result.
//   --replay-user-messages echoes each message (with our uuid) when the CLI takes it, so the adapter
//   holds turn_end until every message written during the turn was taken: one turn_end per prompt().
// - set_model, apply_flag_settings {effortLevel} and set_permission_mode are live control requests;
//   there is no set_effort request.
// - A print-mode process registers itself in <config>/sessions/<pid>.json like a terminal chat does.
// - AskUserQuestion comes as a can_use_tool request too (its input: questions with options). The host answers
//   with allow and updatedInput { questions, answers: { <question text>: <label(s), comma separated> } };
//   the CLI's own schema for the tool's input describes `answers` that way. Checked with the fake CLI only.
// - --disallowedTools takes a comma separated list; those tools are not offered to the model at all.
// - The CLI ends an MCP tool call that sends no response or progress for 300 s, whatever MCP_TOOL_TIMEOUT says; it then
//   sends notifications/cancelled and keeps the HTTP connection open. A per-server "timeout" (ms) in --mcp-config
//   raises that limit, and progress notifications on an SSE answer reset it (it sends a progressToken with each call):
//   an ask held 6 min 10 s returned its answer in the call, with either one.
// - The `initialize` control request (as the SDK sends first) answers with the slash commands and their descriptions;
//   it keeps --append-system-prompt. `system/commands_changed` and the init's `slash_commands` update the list.
//   A command runs when its text ("/compact") is sent as a user message; a local one (/cost) answers with a
//   "<synthetic>" assistant message.
// - A user message may carry image blocks ({ type: 'image', source: { type: 'base64', media_type, data } }).
//   Tool results carry image blocks the same way (Read of a PNG), and the user message around an edit's result has
//   tool_use_result: Edit { filePath, structuredPatch: [{ oldStart, newStart, lines }] }, Write { type: 'create',
//   filePath, content } for a new file.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Account, Effort, ImageRef, LimitWindow, ModelInfo, PermissionMode, Provider, SlashCommand, TranscriptItem } from '../../shared/protocol.js';
import { ClaudeAppAccounts } from './claude-app-account.js';
import { wholeJson } from '../../shared/text.js';
import { claudeArgs, claudeConfigRoot, claudeEnv, cliPermissionMode, EDIT_TOOLS, epochToIso, findTranscript, forStart, hasTranscript, type Json, num, ownPids, QUESTION_TOOL, READER_SUBAGENT_HOOK, startsInMode, toolResult, toQuestions, usedBy, writeInstructions, writeMcpConfig } from './claude-common.js';
import { runAuthCommand, startAuthPty } from './auth-pty.js';
import { claudeOpenSessions, claudeOpenSigns, claudeOpenSince, claudeOutsideStatus, claudeRunningSessions, describeClaudeSession, listClaudeChats, readClaudePeers, readClaudeTranscript } from './claude-history.js';
import { HookServer, statusLineOf, writeSettings } from './claude-hooks.js';
import { SCREEN_ENV, ScreenChat } from './claude-screen.js';
import { NO_SANDBOX, UNKNOWN_SWITCH, UNSUPPORTED_CLAUDE_USAGE, isClaudeThrottle, parseClaudeLimit, parseClaudeUsageJson, parseLoneAnswer, withoutTranscripts } from './claude-usage.js';
import { EFFORTS, EventHub, StderrTail, findCli, parseVersion, killTree, removeDir, runCommand, stopProcess, withEmptyDir, parseLine } from './common.js';
import { watchGroup } from './own-group.js';
import { loadPty } from './pty-screen.js';
import {
  type AccountProbe,
  type Adapter,
  type ChatAtRest,
  type ChatProcess,
  type ChatProcessEvent,
  type LimitsRead,
  type LoneAnswer,
  type PromptImage,
  type StartOptions,
  type TurnUsage,
} from './types.js';
import { CLAUDE_STREAM_LINES, NOT_JSON, TurnLines, failedOn, type UnreadableLine } from './unreadable.js';

export const TESTED_CLAUDE_VERSIONS = ['2.1.352', '2.1.353', '2.1.354', '2.1.357', '2.1.358'];

// How the app talks to a CLI without a screen.
export const STREAM_ARGS = [
  '-p',
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--verbose',
  '--replay-user-messages',
  '--include-partial-messages',
  '--permission-prompt-tool', 'stdio',
];
const CONTROL_TIMEOUT_MS = 30_000;

export interface ClaudeAdapterOptions {
  command?: string; // default: `claude` on PATH, else ~/.local/bin/claude
  commandArgs?: string[]; // put before the CLI's own arguments (tests run a fake CLI through node)
  home?: string; // default: the user's home folder
  configDir?: string; // a folder of this adapter's own for the chats' config files; emptied when the adapter is made
  stopGraceMs?: number; // stop(): how long the CLI may take to end by itself before it is killed (default 1 s)
  authStatusTimeoutMs?: number; // how long `claude auth status` may take before giving up (default 5 s)
  authStatusGraceMs?: number; // after `initializeOnly` answers, how long to wait for a slow `auth status` (default 500 ms)
}

export const CLAUDE_MISSING = 'claude (Claude Code) is not installed: not on PATH and not in ~/.local/bin.';

export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): Adapter {
  const commandArgs = options.commandArgs ?? [];
  const home = options.home ?? os.homedir();
  // What an engine that was killed left behind.
  if (options.configDir) rmSync(options.configDir, { recursive: true, force: true });
  // Looked up on every use: a CLI installed while the app runs is found without a restart.
  const findCommand = () => findCli(options.command ?? 'claude', home);
  const newDir = () => {
    if (options.configDir) mkdirSync(options.configDir, { recursive: true, mode: 0o700 });
    return mkdtempSync(options.configDir ? path.join(options.configDir, 'chat-') : path.join(os.tmpdir(), 'orchestrator-chat-')); // only the user can read it
  };
  const hooks = new HookServer();
  // The slash commands of a folder, for the map's "/" menu: a CLI with a screen does not list them, so one without is asked.
  const commandLists = new Map<string, Promise<SlashCommand[]>>();
  // The accounts whose limits are asked the plain way: next, since the light way said nothing, and for good. missed: how often in a row
  // the plain way knew what the light one did not say.
  const asks = new Map<string, { plain: boolean; next: boolean; missed: number }>();

  const configRootOf = (account: Account) => claudeConfigRoot(account, home);

  const appAccounts = new ClaudeAppAccounts();

  async function startOnScreen(command: string, o: StartOptions, sessionId: string, size: { cols: number; rows: number }): Promise<ChatProcess> {
    const { spawn: spawnPty } = loadPty();
    const env: NodeJS.ProcessEnv = { ...claudeEnv(o.account, home), ...SCREEN_ENV, LANG: process.env.LANG || 'en_US.UTF-8' };
    const configRoot = configRootOf(o.account);
    const dir = forStart(newDir);
    const url = await hooks.url();
    let chat: ScreenChat | undefined;
    const { secret, remove } = hooks.add((call) => (chat ? chat.onHook(call) : call.reply()));
    const onExit = () => {
      remove();
      removeDir(dir);
    };
    try {
      const statusLine = statusLineOf(o.cwd, configRoot);
      const settings = forStart(() => writeSettings(dir, url, secret, statusLine, o.readOnly, o.forbids?.auto));
      const files = forStart(() => [writeMcpConfig(o, dir), writeInstructions(o, dir)] as const);
      const args = [...commandArgs, ...claudeArgs(o, sessionId, ...files), '--settings', settings];
      const startedAt = Date.now();
      const pty = spawnPty(command, args, { name: 'xterm-256color', cwd: o.cwd, env, ...size });
      const key = `${configRoot}\n${o.cwd}`;
      chat = new ScreenChat({
        pty,
        sessionId,
        resumed: !!o.resumeSessionId,
        forkSession: !!o.forkSession,
        moved: o.forkSession && o.movedHere ? { login: o.account.email } : null,
        configRoot,
        cwd: o.cwd,
        startedAt,
        dir,
        permissionMode: o.permissionMode,
        costSoFar: o.resumeSessionId ? (o.sessionCostUsd ?? null) : 0,
        stopGraceMs: options.stopGraceMs ?? 1_000,
        saveImage: o.saveImage,
        nudge: o.nudge,
        mayStartAgent: o.mayStartAgent,
        answersChat: o.answersChat,
        folderTrust: o.folderTrust,
        commands: () => {
          const list = commandLists.get(key) ?? initializeOnly(command, commandArgs, claudeEnv(o.account, home), o.cwd).then((r) => toCommands(r.commands) ?? []);
          commandLists.set(key, list);
          list.catch(() => commandLists.delete(key));
          return list;
        },
        onExit,
      });
      return chat;
    } catch (err) {
      onExit();
      throw err;
    }
  }

  return {
    provider: 'claude',

    async probe(account, probeOpts) {
      const command = findCommand();
      if (!command) {
        return { installed: false, signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, models: [], cliVersion: null, testedVersion: false };
      }
      const env = claudeEnv(account, home);
      const cliVersion = await runCommand(command, [...commandArgs, '--version'], { env, signal: probeOpts?.signal })
        .then(parseVersion)
        .catch(() => null);
      const testedVersion = cliVersion !== null && TESTED_CLAUDE_VERSIONS.includes(cliVersion);
      return withEmptyDir(async (dir) => {
        const statusAc = new AbortController();
        const initAc = new AbortController();
        const onOuterAbort = () => {
          statusAc.abort();
          initAc.abort();
        };
        if (probeOpts?.signal?.aborted) onOuterAbort();
        else probeOpts?.signal?.addEventListener('abort', onOuterAbort, { once: true });

        const statusTimeoutMs = options.authStatusTimeoutMs ?? 5_000;
        const statusGraceMs = options.authStatusGraceMs ?? 500;
        let statusSettled = false;
        const statusP = readClaudeAuthStatus(command, commandArgs, env, dir, { signal: statusAc.signal, timeoutMs: statusTimeoutMs })
          .catch(() => null)
          .then((s) => {
            statusSettled = true;
            if (s && s.loggedIn === false) initAc.abort();
            return s;
          });
        const initP = initializeOnly(command, commandArgs, env, dir, initAc.signal).catch(() => null);

        try {
          // Run `auth status` and `initializeOnly` side by side so a slow `auth status` never stalls probing.
          const init = await initP;
          let status: Json | null;
          if (statusSettled) {
            status = await statusP;
          } else if (init) {
            let graceTimer: NodeJS.Timeout | undefined;
            status = await Promise.race([
              statusP,
              new Promise<null>((resolve) => {
                graceTimer = setTimeout(() => {
                  statusAc.abort();
                  resolve(null);
                }, statusGraceMs);
                graceTimer.unref();
              }),
            ]);
            clearTimeout(graceTimer);
          } else {
            status = await statusP;
          }

          if (status && status.loggedIn === false) {
            appAccounts.checked(account.id, status, { signedIn: false, email: null, plan: null });
            return { installed: true, signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, models: [], cliVersion, testedVersion } satisfies AccountProbe;
          }
          const info = (init?.account ?? null) as Json | null;
          // Signed out only when the CLI says so (no token); a CLI that failed or said nothing leaves it unknown (null).
          const signedIn = status
            ? true
            : info?.tokenSource === 'none'
              ? false
              : info && (info.email || info.subscriptionType || info.organization || info.tokenSource)
                ? true
                : null;
          const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
          const plan = signedIn ? (str(info?.subscriptionType) ?? str(status?.subscriptionType)) : null;
          const email = signedIn ? (str(status?.email) ?? str(info?.email)) : null;
          appAccounts.checked(account.id, status, { signedIn, email, plan });
          return {
            installed: true,
            signedIn,
            plan,
            email,
            orgName: signedIn ? (str(status?.orgName) ?? str(info?.organization)) : null,
            loginExpiresAt: signedIn ? normalizeIsoTime(status?.loginExpiresAt) : null,
            models: Array.isArray(init?.models) ? init.models.map(toModelInfo) : [],
            cliVersion,
            testedVersion,
          } satisfies AccountProbe;
        } finally {
          statusAc.abort();
          initAc.abort();
          probeOpts?.signal?.removeEventListener('abort', onOuterAbort);
          await Promise.all([statusP, initP]);
        }
      });
    },

    async signIn(account, opts) {
      const command = findCommand();
      if (!command) throw new Error(CLAUDE_MISSING);
      const args = [...commandArgs, 'auth', 'login', ...(opts?.method ? [`--${opts.method}`] : [])];
      return startAuthPty(command, args, claudeEnv(account, home), opts?.screen);
    },

    async signOut(account, opts) {
      const command = findCommand();
      if (!command) throw new Error(CLAUDE_MISSING);
      const env = claudeEnv(account, home);
      await withEmptyDir(async (dir) => {
        const res = await runAuthCommand(command, [...commandArgs, 'auth', 'logout'], {
          cwd: dir,
          env,
          timeoutMs: opts?.timeoutMs ?? 30_000,
          signal: opts?.signal,
        });
        if (res.spawnError) throw res.spawnError;
        if (res.timedOut) throw new Error('claude auth logout timed out.');
        if (res.code !== 0) throw new Error(`claude auth logout failed (exit ${res.code ?? 'unknown'}).`);
      });
    },

    // Reads the account's limits via `/usage` in an empty folder: no model call, no session file.
    // Never keeps or logs any advice text from the CLI's answer.
    async readLimits(account, opts): Promise<LimitsRead> {
      const command = findCommand();
      if (!command) return null;
      const env = claudeEnv(account, home);
      const ask = (light: boolean) =>
        withEmptyDir(async (dir): Promise<LimitsRead | 'refused'> => {
          const args = [...commandArgs, '-p', '--output-format', 'json', '--tools', '', '--no-session-persistence'];
          const [run, runArgs] = light ? withoutTranscripts(path.join(claudeConfigRoot(account, home), 'projects'), command, [...args, '--safe-mode', '--strict-mcp-config', '--no-chrome']) : [command, args];
          try {
            const read = parseClaudeUsageJson(await runCommand(run, runArgs, { cwd: dir, env, timeoutMs: opts?.timeoutMs ?? 15_000, signal: opts?.signal, input: '/usage\n' }));
            return light && read === 'unsupported' ? 'refused' : read;
          } catch (error) {
            if (opts?.signal?.aborted) return null;
            const message = error instanceof Error ? error.message : String(error);
            const said = message.slice(message.indexOf(' failed: ')); // before that stands how it was called
            if (light && (UNKNOWN_SWITCH.test(said) || UNSUPPORTED_CLAUDE_USAGE.test(said) || NO_SANDBOX.test(said))) return 'refused';
            return UNSUPPORTED_CLAUDE_USAGE.test(message) ? 'unsupported' : null;
          }
        });
      const way = asks.get(account.id) ?? { plain: false, next: false, missed: 0 };
      asks.set(account.id, way);
      if (!way.plain && !way.next) {
        const read = await ask(true);
        if (read !== 'refused') {
          if (read) way.missed = 0;
          else way.next = !opts?.signal?.aborted;
          return read;
        }
        way.plain = true;
      }
      const read = await ask(false);
      if (read === 'refused') return null;
      // Once can be a network that was away for a moment.
      if (way.next && read && read !== 'unsupported') way.plain = ++way.missed > 1;
      way.next = false;
      return read;
    },

    async askAlone(account, { model, effort, system, text }, opts): Promise<LoneAnswer> {
      const command = findCommand();
      if (!command) return { why: 'cli' };
      const args = [
        ...['-p', '--output-format', 'json', '--no-session-persistence', '--model', model, '--effort', effort],
        ...['--tools', '', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--system-prompt', system],
      ];
      return withEmptyDir((dir) => runCommand(command, [...commandArgs, ...args], { cwd: dir, env: claudeEnv(account, home), timeoutMs: opts?.timeoutMs ?? 120_000, signal: opts?.signal, input: text })).then(
        (out) => parseLoneAnswer(out),
        (error: unknown) => parseLoneAnswer(String(error).split(' failed: ').slice(1).join(' failed: '), true),
      );
    },

    async start(wanted) {
      const command = findCommand();
      if (!command) throw new Error(CLAUDE_MISSING);
      const sessionId = wanted.resumeSessionId ?? randomUUID();
      // A session without a turn yet starts under its id. One that cost something, and lost its transcript, fails and says so.
      const resumes = (!!wanted.sessionCostUsd && !wanted.forkSession) || hasTranscript(configRootOf(wanted.account), sessionId);
      const resumeSessionId = resumes ? wanted.resumeSessionId : null;
      const startOptions = { ...wanted, resumeSessionId, forkSession: !!resumeSessionId && !!wanted.forkSession };
      if (startOptions.screen) return startOnScreen(command, startOptions, sessionId, startOptions.screen);
      const dir = forStart(newDir);
      const cleanup = () => removeDir(dir);
      let child: ChildProcessWithoutNullStreams;
      try {
        const files = forStart(() => [writeMcpConfig(startOptions, dir), writeInstructions(startOptions, dir)] as const);
        const args = [...commandArgs, ...STREAM_ARGS, ...claudeArgs(startOptions, sessionId, ...files)];
        if (startOptions.readOnly) args.push('--settings', JSON.stringify({ hooks: { SubagentStart: [{ hooks: [READER_SUBAGENT_HOOK] }] } }));
        child = spawn(command, args, {
          cwd: startOptions.cwd,
          env: claudeEnv(startOptions.account, home),
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: true, // its own process group, so stop() also ends what the CLI started
        });
      } catch (err) {
        cleanup();
        throw err;
      }
      void watchGroup(child);
      child.once('exit', cleanup);
      child.once('error', cleanup);
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      const costSoFar = startOptions.resumeSessionId ? (startOptions.sessionCostUsd ?? 0) : 0;
      return new ClaudeChat(child, sessionId, options.stopGraceMs ?? 1_000, startOptions.saveImage, costSoFar, startOptions.forkSession ? sessionId : null);
    },

    listExisting(account) {
      return listClaudeChats(account, home, ownPids);
    },

    openElsewhereIds(account, sessionIds, opts) {
      return claudeRunningSessions(account, home, ownPids, new Set(sessionIds), opts?.look);
    },

    async openSessions(accounts, processes) {
      const open = await claudeOpenSessions(accounts, home, ownPids, processes);
      for (const s of open) {
        if (s.where !== 'claude_app') continue;
        const folderOf = accounts.find((a) => a.id === s.accountId);
        const file = folderOf && s.sessionId ? findTranscript(configRootOf(folderOf), s.sessionId, s.cwd)?.file : undefined;
        s.runsOn = file ? await appAccounts.accountOf(accounts, file, s.sessionId!).catch(() => null) : null;
      }
      return open;
    },

    async ranOn(accounts, account, sessionId, cwd) {
      const file = findTranscript(configRootOf(account), sessionId, cwd)?.file;
      return file && (await appAccounts.wroteLast(file)) ? appAccounts.accountOf(accounts, file, sessionId) : undefined;
    },

    openSigns: (accounts) => claudeOpenSigns(accounts, home, ownPids),

    describeSession: (account, session) => describeClaudeSession(account, home, session),

    peerLines: (account, sessionId, since) => readClaudePeers(account, home, sessionId, since),

    outsideStatus: claudeOutsideStatus,

    openSince: claudeOpenSince,

    sessionFile(account, sessionId, cwd) {
      return findTranscript(configRootOf(account), sessionId, cwd)?.file ?? null;
    },

    readTranscript(account, sessionId) {
      return readClaudeTranscript(account, home, sessionId);
    },
  };
}

// Reads `claude auth status` JSON (loggedIn, authMethod, email, orgId, orgName, loginExpiresAt, configDirectory).
// May exit non-zero when logged out while still printing valid JSON on stdout. Returns null when not supported or unreadable.
async function readClaudeAuthStatus(
  command: string,
  commandArgs: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Json | null> {
  const res = await runAuthCommand(command, [...commandArgs, 'auth', 'status'], {
    cwd,
    env,
    timeoutMs: opts.timeoutMs ?? 5_000,
    killGraceMs: 200,
    signal: opts.signal,
  });
  const parsed = parseLine(res.stdout.trim());
  return parsed && typeof parsed.loggedIn === 'boolean' ? parsed : null;
}

function normalizeIsoTime(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return null;
}

// Asks a short-lived CLI for its `initialize` answer: account, plan, models and commands. No model call;
// --no-session-persistence keeps it out of the chat list.
function initializeOnly(command: string, commandArgs: string[], env: NodeJS.ProcessEnv, cwd: string, signal?: AbortSignal): Promise<Json> {
  if (signal?.aborted) return Promise.reject(new Error('aborted'));
  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      [...commandArgs, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    child.stdin.on('error', () => {}); // a write after exit; the exit event reports it
    const stderr = new StderrTail();
    child.stderr.on('data', (d) => stderr.push(d));
    const done = (error: Error | null, value?: Json) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      child.stdin.end();
      child.kill(error ? 'SIGKILL' : 'SIGTERM');
      if (error) reject(error);
      else resolve(value ?? {});
    };
    const onAbort = () => done(new Error('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => done(new Error('claude did not answer initialize in time')), CONTROL_TIMEOUT_MS);
    child.once('error', (e) => done(e));
    child.once('exit', (code) => done(new Error(`claude exited (${code}) before answering initialize: ${stderr.value}`)));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const m = parseLine(line);
      if (m?.type === 'control_response' && m.response?.request_id === 'probe') {
        if (m.response.subtype === 'success') done(null, m.response.response);
        else done(new Error(String(m.response.error ?? 'initialize failed')));
      }
    });
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'probe', request: { subtype: 'initialize' } }) + '\n');
  });
}

// Some CLIs name a model "Sonnet" and give the version only in the description ("Sonnet 5.5 · Most efficient…"),
// others name it "Sonnet 5.5": the description's first part is the label when it starts with the name.
function modelLabel(m: Json): string {
  const name = String(m.displayName ?? m.value);
  const head = typeof m.description === 'string' ? m.description.split(' · ')[0]!.trim() : '';
  return head.length > name.length && head.startsWith(name) && m.description.includes(' · ') ? head : name;
}

function toModelInfo(m: Json): ModelInfo {
  const levels: unknown[] = m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []);
  return {
    id: String(m.value),
    label: modelLabel(m),
    efforts: levels.filter((e): e is Effort => EFFORTS.includes(e as Effort)),
    contextWindow: null, // the CLI reports it per turn (modelUsage), not in the model list
  };
}

function toWindow(w: Json | undefined): LimitWindow | null {
  if (!w || typeof w.utilization !== 'number') return null;
  return { usedPct: Math.round(w.utilization * 1000) / 10, resetsAt: epochToIso(w.resetsAt ?? w.resets_at) };
}

// The command list of initialize or commands_changed: [{ name, description, argumentHint, descriptionEnding? }].
function toCommands(list: unknown): SlashCommand[] | null {
  if (!Array.isArray(list)) return null;
  return list
    .filter((c): c is Json => !!c && typeof c === 'object' && typeof c.name === 'string' && c.name !== '')
    .map((c) => {
      let description = typeof c.description === 'string' ? c.description : '';
      if (typeof c.descriptionEnding === 'string' && c.descriptionEnding && description.endsWith(c.descriptionEnding)) {
        description = description.slice(0, -c.descriptionEnding.length);
      }
      const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a: unknown): a is string => typeof a === 'string' && a !== '') : [];
      return { name: c.name, description, hint: typeof c.argumentHint === 'string' ? c.argumentHint : '', ...(aliases.length ? { aliases } : {}) };
    });
}

interface PendingControl {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface ClaudeChatOptions {
  provider?: Provider;
  noCost?: boolean;
  noLimits?: boolean;
  noEffort?: boolean;
  forbidAuto?: boolean;
  restartOnModelChange?: boolean;
  resolveContextWindow?: (model: string | null) => number | null;
  onWorks?: () => void;
}

export class ClaudeChat implements ChatProcess {
  readonly provider: Provider;
  private readonly hub = new EventHub();
  private readonly stderr = new StderrTail();
  private readonly controls = new Map<string, PendingControl>();
  private readonly permissions = new Map<string, { input: unknown; agent: string | null; question?: true }>(); // by request id; agent: whose it is
  // By task id. foreground: the call that started it has no result until it ends. An end is told whatever was told before.
  private readonly subagentTasks = new Map<string, { callId: string; foreground: boolean; parent: string | null; working: boolean }>();
  private readonly tasks = new Set<string>(); // the other ones: commands and the like that run behind the turn
  private mode: string | null = null; // the permission mode that it last named; null: the one it started with
  private beforePlan: string | null = null; // and the one before it went into plan mode
  private leavesPlan = ''; // the call that asks to
  private readonly wokenBy = new Map<string, string>(); // a later call that woke an agent -> the call that started it
  private readonly edits = new Map<string, { name: string; input: Json }>(); // edit tool calls waiting for their result
  private commands: SlashCommand[] = [];
  private reportedSessionId: string | null = null;
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private lastModel: string | null = null;
  private lastContextTokens: number | null = null;
  private limitResetsAt: string | null | undefined = undefined; // set when the account or model refused this turn
  private limitType: string | null = null; // rateLimitType of the rejection (e.g. seven_day_overage_included)
  private syntheticTexts: string[] = []; // <synthetic> assistant texts: flushed on success (/cost), dropped on error/limit
  private turnOpen = false; // between prompt() and its one turn_end
  private ownTurn = false; // the CLI went on by itself, with what an agent brought back for example
  private interrupted = false;
  private readonly untaken = new Map<string, string>(); // user messages the CLI has not echoed yet: uuid -> text
  private unseen: string[] = []; // those it took since the model's last word
  private partial = ''; // the block of the reply that the CLI is sending now
  private lastReply: string | null = null; // id of the model's last reply: it comes in several messages, a block each
  private earlier: string[] = []; // results of this turn from before a message that the CLI ran after them
  private promptUuid = '';
  private echoes = false; // this CLI says when it takes a message
  private turn = { input: null as number | null, output: null as number | null, cacheRead: null as number | null, cost: null as number | null, rejected429: false, replies: new Set<string>() };
  private readonly turnLines = new TurnLines(CLAUDE_STREAM_LINES);
  private stopping = false;
  private exited = false;
  private controlCounter = 0;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    sessionId: string,
    private readonly stopGraceMs: number,
    private readonly saveImage: (mimeType: string, base64: string) => ImageRef | null,
    private costSoFar: number, // the last total_cost_usd reported for this session
    // When forking (--fork-session), wait for the CLI's new session_id instead of reporting the source id.
    private readonly forkFrom: string | null = null,
    private readonly chatOptions: ClaudeChatOptions = {},
  ) {
    this.provider = chatOptions.provider ?? 'claude';
    if (child.pid) ownPids.add(child.pid);
    if (!this.forkFrom) this.reportSession(sessionId);
    child.stderr.on('data', (d) => this.stderr.push(d));
    child.on('error', (e) => this.stderr.push(`\n${e.message}`));
    child.stdin.on('error', () => {}); // a write after exit; the exit event reports it
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const m = parseLine(line);
        if (m) this.handle(m);
        else if (line.trim() && !child.stdout.readableEnded) this.unreadable(NOT_JSON); // the end may have cut its last one
      } catch (error) {
        // A line this adapter does not understand must never reach the engine as an exception.
        this.unreadable(failedOn(parseLine(line)?.type, error));
      }
    });
    child.once('exit', (code, signal) => this.onExit(code, signal));
    // As the SDK does first: the answer lists the slash commands, with descriptions, before the first turn.
    this.control({ subtype: 'initialize' }).then(
      (response) => this.setCommands(toCommands(response.commands)),
      () => {}, // an older CLI without initialize still reports its commands in each turn's init
    );
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  prompt(text: string, images: PromptImage[] = []): void {
    this.turnOpen = true;
    this.turnLines.begins();
    this.interrupted = false;
    this.earlier = [];
    this.unseen = [];
    this.turn = { input: null, output: null, cacheRead: null, cost: null, rejected429: false, replies: new Set() };
    this.limitResetsAt = undefined;
    this.limitType = null;
    this.syntheticTexts = [];
    this.promptUuid = this.writeUser(text, images);
    this.setState('working');
  }

  sendNow(text: string, images: PromptImage[] = []): void {
    if (!this.turnOpen) return this.prompt(text, images);
    // Part of the running turn: the CLI takes it at the next tool boundary, or runs it right after.
    this.writeUser(text, images);
  }

  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void {
    if (!this.permissions.has(requestId)) return;
    const input = (this.permissions.get(requestId)?.input ?? {}) as Json;
    this.permissions.delete(requestId);
    const response = answers
      ? { behavior: 'allow', updatedInput: { ...input, answers } }
      : { behavior: 'deny', message: note ?? 'The user skipped this question.' };
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  answerPermission(requestId: string, allow: boolean): void {
    if (!this.permissions.has(requestId)) return;
    const input = this.permissions.get(requestId)?.input;
    this.permissions.delete(requestId);
    const response = allow
      ? { behavior: 'allow', updatedInput: input ?? {} }
      : { behavior: 'deny', message: 'The user refused this in Flockwork.' };
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.askedNoMore();
  }

  private askedNoMore(): void {
    if (this.permissions.size === 0 && this.state === 'needs_permission') this.setState(this.turnOpen || this.ownTurn ? 'working' : 'idle'); // of an agent that works on after the turn
  }

  // The CLI needs no answer to this request any more: a hook of the user's own gave it, for example.
  private withdrawn(requestId: string): void {
    if (!this.permissions.delete(requestId)) return;
    this.emit({ type: 'request_closed', requestId });
    this.askedNoMore();
  }

  async setModel(model: string): Promise<void | 'restart'> {
    if (this.chatOptions.restartOnModelChange) return 'restart';
    await this.control({ subtype: 'set_model', model });
  }

  async setEffort(effort: Effort): Promise<void> {
    if (this.chatOptions.noEffort) throw new Error('This account does not offer effort levels.');
    await this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } });
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (this.chatOptions.forbidAuto && mode === 'auto') throw new Error('Local accounts do not support Auto mode.');
    await this.control({ subtype: 'set_permission_mode', mode: cliPermissionMode(mode) });
    this.mode = cliPermissionMode(mode);
  }

  // It does not say which prompts it has planned for later.
  canSleep({ permissionMode, scheduled }: ChatAtRest): boolean {
    if (this.mode && !startsInMode(this.mode, permissionMode)) return false;
    const works = this.turnOpen || this.ownTurn || this.state !== 'idle' || [...this.subagentTasks.values()].some((t) => t.working);
    return !works && !this.tasks.size && !this.permissions.size && !this.controls.size && !scheduled();
  }

  async interrupt(): Promise<string[]> {
    this.interrupted = true; // the next result ends the turn
    this.permissions.clear(); // the CLI withdraws its open requests
    // The CLI would run a message it has not taken yet as a turn of its own right after the interrupt: withdraw it.
    const unread = [...this.untaken].filter(([uuid]) => uuid !== this.promptUuid);
    const withdrawn = unread.map(([uuid, text]) =>
      this.control({ subtype: 'cancel_async_message', message_uuid: uuid }).then(
        (r) => (r.cancelled ? [text] : []),
        () => [],
      ),
    );
    await this.control({ subtype: 'interrupt' });
    return [...this.unseen, ...(await Promise.all(withdrawn)).flat()];
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    this.stopping = true;
    // With stdin closed the CLI would first finish its turn, with the command in it.
    await stopProcess(this.child, this.stopGraceMs, this.turnOpen ? () => this.interrupt() : undefined);
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  private write(message: Json): void {
    if (this.exited || !this.child.stdin.writable) return;
    this.child.stdin.write(wholeJson(message) + '\n');
  }

  private writeUser(text: string, images: PromptImage[] = []): string {
    const uuid = randomUUID();
    this.untaken.set(uuid, text);
    const content = images.length
      ? [
          ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType, data: i.data } })),
          ...(text ? [{ type: 'text', text }] : []),
        ]
      : text;
    this.write({ type: 'user', uuid, message: { role: 'user', content } });
    return uuid;
  }

  private setCommands(commands: SlashCommand[] | null): void {
    if (!commands) return;
    const same = commands.length === this.commands.length && commands.every((c, i) => JSON.stringify(c) === JSON.stringify(this.commands[i]));
    if (same) return;
    this.commands = commands;
    this.emit({ type: 'commands', commands });
  }

  private control(request: Json): Promise<Json> {
    if (this.exited) return Promise.reject(new Error('The chat process has exited.'));
    const requestId = `orch-${++this.controlCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.controls.delete(requestId);
        reject(new Error(`claude did not answer ${request.subtype} in time`));
      }, CONTROL_TIMEOUT_MS);
      this.controls.set(requestId, { resolve, reject, timer });
      this.write({ type: 'control_request', request_id: requestId, request });
    });
  }

  private emit(event: ChatProcessEvent): void {
    this.hub.emit(event);
  }

  private item(item: TranscriptItem): void {
    this.emit({ type: 'item', item });
  }

  private setState(state: 'working' | 'needs_permission' | 'idle'): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: 'state', state });
  }

  private reportSession(sessionId: string): void {
    if (sessionId === this.reportedSessionId) return;
    this.reportedSessionId = sessionId;
    this.emit({ type: 'session', sessionId });
  }

  private unreadable(...lines: UnreadableLine[]): void {
    if (lines.length) this.emit({ type: 'unreadable', lines });
  }

  private handle(m: Json): void {
    this.emit({ type: 'alive' });
    this.turnLines.got(m);
    if (typeof m.session_id === 'string' && m.session_id !== this.forkFrom) this.reportSession(m.session_id);
    switch (m.type) {
      case 'control_response':
        return this.onControlResponse(m.response ?? {});
      case 'control_request':
        return this.onControlRequest(m);
      case 'control_cancel_request':
        return this.withdrawn(String(m.request_id));
      case 'assistant':
        return this.onAssistant(m);
      case 'stream_event':
        return this.onPartial(m);
      case 'user':
        return this.onUser(m);
      case 'system':
        return this.onSystem(m);
      case 'rate_limit_event':
        return this.onRateLimit(m.rate_limit_info ?? {});
      case 'result':
        return this.onResult(m);
    }
  }

  private onControlResponse(response: Json): void {
    const pending = this.controls.get(response.request_id);
    if (!pending) return;
    this.controls.delete(response.request_id);
    clearTimeout(pending.timer);
    if (response.subtype === 'success') pending.resolve(response.response ?? {});
    else pending.reject(new Error(String(response.error ?? 'control request failed')));
  }

  private onControlRequest(m: Json): void {
    const request = m.request ?? {};
    if (request.subtype === 'can_use_tool' && request.tool_name === QUESTION_TOOL) {
      // A question for the user, not a permission: it is asked in every mode, also auto.
      this.permissions.set(m.request_id, { input: request.input, agent: request.agent_id ?? null, question: true });
      const questions = toQuestions(request.input);
      // One it cannot read still shows, raw, so the user can skip it: the CLI waits for an answer.
      this.item({ type: 'question', requestId: m.request_id, questions, ...(questions.length ? {} : { raw: JSON.stringify(request.input ?? null, null, 1) }) });
      return;
    }
    if (request.subtype === 'can_use_tool') {
      this.permissions.set(m.request_id, { input: request.input, agent: request.agent_id ?? null });
      // State first: a listener that answers at once must find the chat waiting.
      this.setState('needs_permission');
      const sent = [...this.untaken].flatMap(([uuid, text]) => (uuid === this.promptUuid ? [] : [text]));
      const unread = this.echoes ? { waits: [...this.unseen, ...sent] } : { waits: this.unseen, unsure: sent }; // without an echo it can have read them
      this.emit({ type: 'item', item: { type: 'permission_request', requestId: m.request_id, tool: String(request.tool_name), input: request.input }, call: { ...(request.agent_id ? { byAgent: true, agentId: String(request.agent_id) } : {}), ...unread } });
      return;
    }
    // Nothing else is registered by this host (no hooks, no SDK MCP servers): say so instead of hanging.
    this.write({
      type: 'control_response',
      response: { subtype: 'error', request_id: m.request_id, error: `Flockwork does not handle ${request.subtype}` },
    });
  }

  private onAssistant(m: Json): void {
    const message = m.message ?? {};
    const by: string | null = m.parent_tool_use_id ?? null;
    const parent = by && (this.wokenBy.get(by) ?? by);
    if (!parent && !this.turnOpen) this.ownTurn = true;
    if (this.state === 'idle' && !parent) this.setState('working'); // a queued message, or what an agent brought back, started a new turn
    // '<synthetic>' is the CLI's own text: an error, a limit, or a local command (/cost). Hold its text until result
    // so limits and errors are shown once (as an error item), while non-error commands still show as assistant_text.
    const synthetic = message.model === '<synthetic>';
    if (!parent && !synthetic) {
      for (const s of this.syntheticTexts.splice(0)) this.item({ type: 'assistant_text', text: s });
      if (!message.id || message.id !== this.lastReply) {
        this.lastReply = message.id ?? null;
        this.unseen = [];
        this.chatOptions.onWorks?.();
        this.emit({ type: 'works' });
      }
    }
    if (!parent) {
      if (typeof message.model === 'string' && !synthetic) this.lastModel = message.model;
      const u = message.usage;
      if (u && message.id) this.turn.replies.add(String(message.id));
      const used = this.turnOpen && usedBy(message, new Date().toISOString());
      if (used) this.emit({ type: 'used', by: [used] });
      if (u) {
        this.lastContextTokens =
          (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
      }
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use') {
        if (EDIT_TOOLS.includes(String(block.name)) && block.input && typeof block.input === 'object') {
          this.edits.set(String(block.id), { name: String(block.name), input: block.input });
        }
        if (!parent) this.turnLines.said();
        if (!parent) this.planMode(String(block.name), String(block.id));
        this.item({ type: 'tool_call', callId: String(block.id), name: String(block.name), input: block.input, subagentOf: parent });
      } else if (parent) {
        continue; // a subagent's own words stay inside the subagent; its tool calls are shown
      } else if (block.type === 'text' && block.text) {
        this.turnLines.said();
        if (synthetic) this.syntheticTexts.push(block.text);
        else this.item({ type: 'assistant_text', text: block.text });
      } else if (block.type === 'thinking' && block.thinking) {
        this.item({ type: 'thinking', text: block.thinking });
      }
    }
  }

  // The CLI streams only the main model's reply (2.1.352, seen with a subagent at work and with an API error). A
  // subagent's would carry its parent.
  private onPartial(m: Json): void {
    const e = m.event ?? {};
    if (m.parent_tool_use_id) return;
    if (e.type === 'content_block_start') this.partial = '';
    if (e.type !== 'content_block_delta') return;
    const kind = e.delta?.type === 'text_delta' ? 'assistant_text' : e.delta?.type === 'thinking_delta' ? 'thinking' : null;
    const more = kind && (kind === 'thinking' ? e.delta.thinking : e.delta.text);
    if (!kind || typeof more !== 'string' || !more) return;
    this.partial += more;
    this.emit({ type: 'partial', kind, text: this.partial });
  }

  private onUser(m: Json): void {
    if (m.isReplay) {
      // The CLI has taken this message.
      this.echoes ||= this.untaken.has(m.uuid);
      if (m.uuid !== this.promptUuid) this.unseen.push(...[this.untaken.get(m.uuid) ?? []].flat());
      this.untaken.delete(m.uuid);
      return;
    }
    const content = m.message?.content;
    if (!Array.isArray(content)) return;
    const results = content.filter((b) => b?.type === 'tool_result');
    for (const block of results) {
      const edit = this.edits.get(String(block.tool_use_id));
      this.edits.delete(String(block.tool_use_id));
      if (this.leavesPlan === block.tool_use_id && this.mode === 'plan' && !block.is_error) this.mode = this.beforePlan;
      // tool_use_result describes the message's one result.
      this.item(toolResult(block, edit, results.length === 1 ? m.tool_use_result : undefined, this.saveImage));
    }
  }

  // The model goes into plan mode by itself, and out of it with the user's yes. The CLI names the mode at the next turn.
  private planMode(tool: string, callId: string): void {
    if (tool === 'EnterPlanMode' && this.mode !== 'plan') [this.beforePlan, this.mode] = [this.mode, 'plan'];
    if (tool === 'ExitPlanMode') this.leavesPlan = callId;
  }

  private onSystem(m: Json): void {
    if (typeof m.permissionMode === 'string') this.mode = m.permissionMode;
    if (m.subtype === 'compact_boundary') {
      this.lastContextTokens = num(m.compact_metadata?.post_tokens);
      return this.emit({ type: 'compacted', contextTokens: this.lastContextTokens });
    }
    if (m.subtype === 'commands_changed') return this.setCommands(toCommands(m.commands));
    if (m.subtype === 'init' && Array.isArray(m.slash_commands)) {
      // Names only (some of them aliases): keep what is already known about each command, once.
      const known = new Map(this.commands.flatMap((c) => [c.name, ...(c.aliases ?? [])].map((n) => [n, c] as const)));
      const names = (m.slash_commands as unknown[]).filter((n): n is string => typeof n === 'string' && n !== '');
      const list = names.map((name) => known.get(name) ?? { name, description: '', hint: '' });
      return this.setCommands(list.filter((c, i) => list.findIndex((x) => x.name === c.name) === i));
    }
    if (m.subtype === 'background_tasks_changed' && Array.isArray(m.tasks)) {
      this.tasks.clear(); // it names all that run now
      for (const t of m.tasks) this.tasks.add(String(t?.task_id));
      return;
    }
    const isSubagent = (m.task_type && /agent/.test(String(m.task_type))) || m.subagent_type != null;
    const callId = String(m.tool_use_id ?? m.task_id);
    const task = this.subagentTasks.get(m.task_id);
    if (!isSubagent && !task && (m.subtype === 'task_started' ? m.is_backgrounded !== false : m.subtype === 'task_updated' && m.patch?.is_backgrounded)) this.tasks.add(String(m.task_id));
    if (m.subtype === 'task_notification') this.tasks.delete(String(m.task_id));
    if (m.subtype === 'task_notification' && !task) this.emit({ type: 'command_over', task: String(m.task_id) });
    if (m.subtype === 'task_started' && isSubagent) {
      if (task && task.callId !== callId) this.wokenBy.set(callId, task.callId);
      const now = { callId: task?.callId ?? callId, foreground: m.is_backgrounded === false, parent: m.parent_task_id == null ? null : String(m.parent_task_id), working: true };
      this.subagentTasks.set(m.task_id, now);
      this.item({ type: 'subagent', callId: now.callId, status: 'started', description: String(m.description ?? ''), agentId: String(m.task_id), kind: String(m.subagent_type ?? '') });
    } else if (m.subtype === 'task_updated' && m.patch?.is_backgrounded === true && task) {
      task.foreground = false;
    } else if (m.subtype === 'task_progress' && task) {
      this.item({ type: 'subagent', callId: task.callId, status: 'progress', description: String(m.description ?? '') });
    } else if (m.subtype === 'task_notification' && task) {
      task.working = false;
      for (const [id, p] of this.permissions) if (p.agent === String(m.task_id)) this.withdrawn(id);
      const done = m.status === undefined || m.status === 'completed';
      const text = typeof m.handback_report?.text === 'string' ? m.handback_report.text : '';
      this.item({ type: 'subagent', callId: task.callId, status: done ? 'done' : 'failed', description: String(m.description ?? m.summary ?? ''), ...(done && text ? { text } : {}), ...(/^(stopped|killed)$/.test(String(m.status)) ? { stopped: true } : {}) });
    }
  }

  private onRateLimit(info: Json): void {
    if (this.chatOptions.noLimits) return;
    const windows = info.unifiedWindows ?? {};
    let fiveHour = toWindow(windows.five_hour);
    let weekly = toWindow(windows.seven_day);
    if (!windows.five_hour && !windows.seven_day && typeof info.utilization === 'number') {
      const single = toWindow(info);
      if (info.rateLimitType === 'five_hour') fiveHour = single;
      if (info.rateLimitType === 'seven_day') weekly = single;
    }
    if (fiveHour || weekly) this.emit({ type: 'limits', fiveHour, weekly });
    // Paid extra usage goes on where the plan's limit ends.
    const paid = info.isUsingOverage === true || info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning';
    if (info.status === 'rejected' && !paid) {
      this.limitResetsAt = epochToIso(info.resetsAt);
      this.limitType = typeof info.rateLimitType === 'string' ? info.rateLimitType : null;
    }
  }

  private onResult(m: Json): void {
    // What the turn waited for is over with it, e.g. when the user stopped it.
    const waitedFor = (id: string | null): boolean => {
      const t = id === null ? undefined : this.subagentTasks.get(id);
      return id === null || (!!t?.foreground && waitedFor(t.parent));
    };
    for (const task of [...this.subagentTasks].flatMap(([id, t]) => (t.working && waitedFor(id) ? [t] : []))) {
      task.working = false;
      this.item({ type: 'subagent', callId: task.callId, status: 'failed', description: '', ...(this.interrupted ? { stopped: true } : {}) });
    }
    const u = m.usage ?? {};
    const add = (a: number | null, b: unknown) => (num(b) === null ? a : (a ?? 0) + (b as number));
    this.turn.input = add(this.turn.input, num(u.input_tokens) === null ? null : (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
    this.turn.output = add(this.turn.output, u.output_tokens);
    this.turn.cacheRead = add(this.turn.cacheRead, u.cache_read_input_tokens);
    // total_cost_usd is a running total, not this result's cost: the session's, also across a --resume.
    // A total below the last one means the CLI counted from zero again: then all of it is this turn's.
    if (!this.chatOptions.noCost) {
      const total = num(m.total_cost_usd);
      if (total !== null) {
        this.turn.cost = (this.turn.cost ?? 0) + (total >= this.costSoFar ? total - this.costSoFar : total);
        this.costSoFar = total;
      }
    }
    const text = typeof m.result === 'string' ? m.result : '';
    if (!this.chatOptions.noLimits && m.is_error && m.api_error_status === 429 && !isClaudeThrottle(text)) this.turn.rejected429 = true;
    const autoModeOnly =
      this.chatOptions.forbidAuto &&
      m.is_error &&
      text.length > 0 &&
      Array.isArray(m.permission_denials) &&
      m.permission_denials.length > 0 &&
      m.permission_denials.every((d: unknown) => !!d && typeof d === 'object' && /auto_mode_unchecked/.test(JSON.stringify(d)));
    const isError = m.is_error && !autoModeOnly;
    const resultText = isError ? '' : text; // an error comes as the result's text too
    if (isError) {
      this.syntheticTexts = [];
    } else {
      for (const s of this.syntheticTexts.splice(0)) this.item({ type: 'assistant_text', text: s });
      if (autoModeOnly) this.item({ type: 'note', text: 'Auto mode is not supported on local models; kept the reply.' });
    }
    let error: string | undefined;
    if (isError && !this.interrupted) {
      error = text || (Array.isArray(m.errors) ? m.errors.join('\n') : '') || `The turn ended with ${m.subtype ?? 'an error'}.`;
      this.item({ type: 'error', text: error });
    }
    // The prompt came while the CLI went on by itself: that is over now, and the prompt runs next.
    if (this.ownTurn && this.turnOpen && this.echoes && this.untaken.has(this.promptUuid) && !this.interrupted) {
      this.ownTurn = false;
      return;
    }
    // A message written during this turn that the CLI has not taken yet runs as another CLI turn:
    // it belongs to this prompt, so its result ends it.
    // If even the prompt itself was never echoed, this CLI does not replay messages: do not wait.
    const replays = !this.untaken.has(this.promptUuid);
    if (this.untaken.size > 0 && replays && !this.interrupted) {
      if (resultText) this.earlier.push(resultText);
      if (!isError) this.emit({ type: 'answered', waits: [...this.unseen, ...this.untaken.values()] });
      return;
    }
    this.untaken.clear();
    this.ownTurn = false;
    if (!this.turnOpen) {
      this.setState('idle'); // work nobody prompted for (a message the CLI ran after an interrupt)
      return;
    }
    const models: Json = m.modelUsage ?? {};
    const mainModel = (this.lastModel && models[this.lastModel]) || Object.values(models)[0];
    const resolvedWindow = this.chatOptions.resolveContextWindow
      ? this.chatOptions.resolveContextWindow(this.lastModel)
      : num(mainModel?.contextWindow);
    const usage: TurnUsage = {
      inputTokens: this.turn.input,
      outputTokens: this.turn.output,
      cacheReadTokens: this.turn.cacheRead,
      costUsd: this.chatOptions.noCost ? null : this.turn.cost,
      sessionCostUsd: this.chatOptions.noCost ? null : this.costSoFar,
      contextTokens: this.lastContextTokens,
      contextWindow: resolvedWindow,
      ...(this.turn.replies.size ? { replies: [...this.turn.replies] } : {}),
    };
    this.turnOpen = false;
    const odd = this.turnLines.ends();
    if (!isError && !this.interrupted) this.unreadable(...odd);
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    const limit = m.is_error && !this.chatOptions.noLimits && (this.limitResetsAt !== undefined || this.turn.rejected429);
    // Only an agent that works on still waits for an answer.
    for (const [id, p] of this.permissions) if (limit || !p.agent || this.subagentTasks.get(p.agent)?.working === false) this.permissions.delete(id);
    const open = [...this.permissions.keys()];
    if (limit) {
      const parsed = parseClaudeLimit(this.limitType, text);
      const resetsAt = this.limitResetsAt ?? parsed.resetsAt;
      this.emit({ type: 'account_limit', resetsAt, ...(parsed.model ? { model: parsed.model } : {}) });
    }
    this.limitResetsAt = undefined;
    this.limitType = null;
    this.emit({ type: 'turn_end', resultText, ...(this.earlier.length ? { earlierText: this.earlier.join('\n\n') } : {}), ...(error ? { error } : {}), ...(open.length ? { open } : {}), usage });
    if (!this.turnOpen) this.setState([...this.permissions.values()].some((p) => !p.question) ? 'needs_permission' : 'idle'); // a listener may already have started the next prompt
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    if (this.child.pid) ownPids.delete(this.child.pid);
    for (const pending of this.controls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('The chat process has exited.'));
    }
    this.controls.clear();
    const error = this.stopping
      ? null
      : this.stderr.value || `claude exited unexpectedly (${signal ?? `code ${code}`})`;
    this.emit({ type: 'exit', code, ...(signal ? { signal } : {}), error });
  }
}
