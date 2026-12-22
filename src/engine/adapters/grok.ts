// The adapter for Grok Build, xAI's CLI (`grok`, 2.x): `grok agent stdio`, which speaks the Agent Client Protocol (acp.ts). Built
// from xAI's pages (docs.grok.com/build), its public source of 1.0.45 and what others measured on 1.0.52 to 2.0.21, against a fake: no
// real chat has run yet. That is why no version counts as tested. Only an account that the user switched on gets here (grok-gate.ts).
//
// To compare in the first hour with the real one. Until then the app shows what is missing as "not reported", and guesses nothing:
//  1. The start line, above all --deny Edit before `agent stdio`, and whether the mode of the command line counts there: startArgs().
//  2. The ways to sign in, before and after `grok login`, also with a second GROK_HOME (2.x may keep some of it elsewhere): waysIn(),
//     signIn() below, envFor().
//  3. Models: is _x.ai/models/list there, do the ids of xAI's own begin with "grok" or "composer", does session/new name the current
//     one in its option "model"? If not, no chat opens: modelsOf(), OWN_MODEL, checkModel(). Its levels of effort: `reasoning_effort`.
//  4. Money: what happens when the weekly pool is empty and the account has prepaid credits or Auto Top-up. The app cannot see either,
//     and Grok's pages say that it then goes on with them. The same for an agent that a definition of the user's gives another model.
//  5. The words of an account's limit, and whether they come as an error or as text of the model: LIMIT. The state of the limits:
//     _x.ai/billing was refused by 2.0.21 (readLimits).
//  6. The words for a folder that is not trusted, and for a session that is open elsewhere: NOT_TRUSTED, IN_USE.
//  7. An edit: does its request name the files (inFolder), and does its call carry a diff? (acp-chat.ts takes ACP's own form.)
//  8. A call of an MCP tool: rawInput with tool_name, "<server>__<tool>" (mcpTool). Else the app's own tools ask the user each time.
//     May such a call take the 8 minutes of an `ask`? Grok's pages say 6000 s (engine.ts, askWaitMs).
//  9. A refusal with reject_once ended the whole turn in 1.0.52. The app's reason then goes as the next prompt (acp-chat.ts, sayRefusal).
// 10. session/set_mode with "default" and "auto" in the middle of a chat: mode(), startsInMode.
// 11. A message into the turn just as it ends: 1.0.45 answers "queued" also when no turn reads it. The app sends it again when the turn
//     ends without a word after it (acp-chat.ts, giveAgain). Does Grok then read it twice? steer.
// 12. Questions and plans: the forms are those of 1.0.62: GrokAsks.
// 13. Tokens and the context: 2.x may put them into calls of its own (1.x: turn_completed in _x.ai/session_notification). Until then a
//     turn has none. When they come as ACP's `usage`: does inputTokens hold the ones read from the cache, as in 1.x?
// 14. Agents: 1.x told of them in _x.ai/session_notification (subagent_spawned, _progress, _finished). Not shown. Do their requests
//     come to this session, and does --deny hold for them?
// 15. Commands that read only run without a request, whatever the mode (measured on 2.0.21). Which others do?
// 16. Exit codes of commands: exitCodeOf(). Images: promptCapabilities.image. Which calls of its own it makes: KNOWN_CALLS.
// 17. Chats in a terminal are not shown, and those from before the app are not listed: where 2.x keeps them, and whether one is open,
//     stands nowhere, and the way xAI describes (hooks) needs a file in the user's Grok folder. See listExisting().
// 18. Does cancel end a running command, and does anything outlive the process? stopProcess() ends each group below it.

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as acp from '@agentclientprotocol/sdk';
import type { Account, ModelInfo, UserQuestion } from '../../shared/protocol.js';
import { acpStream, initializeParams } from './acp-chat.js';
import { startAcpChat, startAcpProcess, type AcpAside, type AcpProgram, type AcpSink } from './acp.js';
import { runAuthCommand, startAuthPty } from './auth-pty.js';
import { chatEnv, expandHome, findCli, parseVersion, pastProxy, runCommand, stopProcess, withEmptyDir, withTimeout } from './common.js';
import type { AccountProbe, Adapter, StartOptions } from './types.js';

type Json = Record<string, any>;

export const TESTED_GROK_VERSIONS: readonly string[] = []; // add one after its first day with a real sign-in

const NOT_INSTALLED = 'Grok is not installed: not on PATH, not in ~/.local/bin and not in ~/.grok/bin.';
const CACHED = 'cached_token'; // what `grok login` left; the other ways open a browser, or are paid by use

// A chat runs on the subscription that its account is signed in to. These would have it paid by use, send it to another server, or
// sign it in as somebody else.
const NOT_OURS = [
  'XAI_API_KEY', 'GROK_CODE_XAI_API_KEY', 'GROK_DEPLOYMENT_KEY', 'GROK_AUTH', 'GROK_AUTH_PATH', 'GROK_AUTH_PROVIDER_COMMAND',
  'GROK_MODELS_BASE_URL', 'GROK_MODELS_LIST_URL', 'GROK_XAI_API_BASE_URL', 'GROK_DEFAULT_MODEL',
];
// Grok also runs the hooks and MCP servers that the user set up for Claude and Cursor. Not in the app's chats.
const ONLY_ITS_OWN = { GROK_CLAUDE_HOOKS_ENABLED: '0', GROK_CLAUDE_MCPS_ENABLED: '0', GROK_CURSOR_HOOKS_ENABLED: '0', GROK_CURSOR_MCPS_ENABLED: '0' };

// xAI's own models are in the subscription. All others cost extra credits from the first request, and "Auto" can choose one of them.
const OWN_MODEL = /^(grok|composer)/i;
const LIMIT = /usage limit|weekly (limit|usage)|limit (reached|exceeded)|increase.{0,10}limits?|monthly.{0,10}limit|buy.{0,10}credits|quota|rate.?limit|\b429\b/i;
const NOT_TRUSTED = /untrusted|(workspace|folder|director\w+)\W.{0,40}trust|trust.{0,40}\W(workspace|folder|director)/i;
const IN_USE = /elsewhere|fork-session|already (open|active|running|in use)|in use by|another (process|instance|client)/i;
// Modes in which Grok asks for nothing. One of them in the user's own settings counts more than what a program asks for.
const NEVER_ASKS = /always|yolo|bypass|dont.?ask/i;
const FOR_GROK_ALONE = new Set(['.git', '.grok']); // git's hooks, and Grok's own permissions, are no "edits"

// The calls of its own that say nothing the app shows (docs of 1.x, and probes of 1.0.62).
const KNOWN_CALLS: ReadonlySet<string> = new Set(
  'session_notification session/update mcp/server_status mcp/servers_updated fs_notify fs/index fs/index/delta git/worktree/status search/fuzzy/status'.split(' ').map((c) => `_x.ai/${c}`),
);

export interface GrokAdapterOptions {
  command?: string;
  commandArgs?: string[]; // before the CLI's own; tests put the fake's script here
  home?: string;
  timeoutMs?: number;
  stopGraceMs?: number;
}

const grokHome = (account: Pick<Account, 'configDir'>, home: string): string => (account.configDir ? path.resolve(expandHome(account.configDir, home)) : path.join(home, '.grok'));

const modeOf = (mode: StartOptions['permissionMode'], readOnly: boolean): 'auto' | 'default' => (mode === 'auto' && !readOnly ? 'auto' : 'default');

// Grok's own settings can allow edits without a request. A "deny" counts more than any of them.
function startArgs(o: Pick<StartOptions, 'permissionMode' | 'readOnly'>): string[] {
  return ['--no-auto-update', '--permission-mode', modeOf(o.permissionMode, o.readOnly), ...(o.readOnly ? ['--deny', 'Edit'] : []), 'agent', '--no-leader', 'stdio'];
}

export function createGrokAdapter(options: GrokAdapterOptions = {}): Adapter {
  const home = options.home ?? os.homedir();
  const args = options.commandArgs ?? [];
  const timeoutMs = options.timeoutMs ?? 60_000;
  const stopGraceMs = options.stopGraceMs ?? 3_000;
  const find = (): string | null => findCli(options.command ?? 'grok', home) ?? (options.command ? null : findCli(path.join(home, '.grok/bin/grok'), home));
  const command = (): string => {
    const found = find();
    if (!found) throw new Error(NOT_INSTALLED);
    return found;
  };
  // Grok makes its folder when it starts: a removed account would come back empty.
  const gone = (account: Account): boolean => !!account.configDir && !fs.existsSync(grokHome(account, home));
  const envFor = (account: Account): NodeJS.ProcessEnv => {
    const env = pastProxy(chatEnv());
    for (const key of NOT_OURS) delete env[key];
    return { ...env, ...ONLY_ITS_OWN, GROK_HOME: grokHome(account, home) };
  };

  return {
    provider: 'grok',

    // Its version, then its first answer in an empty folder: the ways to sign in, and the models. No session, no tokens.
    async probe(account, opts) {
      const none = { signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, models: [], cliVersion: null, testedVersion: false };
      const grok = find();
      if (!grok) return { installed: false, ...none };
      return withEmptyDir(async (dir): Promise<AccountProbe> => {
        const env = envFor(account);
        const cliVersion = await runCommand(grok, [...args, '--version'], { cwd: dir, env, signal: opts?.signal })
          .then(parseVersion)
          .catch(() => null);
        const version = { cliVersion, testedVersion: cliVersion !== null && TESTED_GROK_VERSIONS.includes(cliVersion) };
        if (gone(account)) return { installed: true, ...none, ...version };
        const unknown: AccountProbe = { installed: true, ...none, ...version, signedIn: null };
        const child = await startAcpProcess(grok, [...args, ...startArgs({ permissionMode: 'manual', readOnly: true })], dir, env).catch(() => null);
        if (!child) return unknown;
        const connection = acp.client().connect(acpStream(child));
        const stop = (): void => void child.kill('SIGTERM');
        opts?.signal?.addEventListener('abort', stop, { once: true });
        if (opts?.signal?.aborted) stop();
        const ask = async (): Promise<AccountProbe> => {
          const signedIn = waysIn(await connection.agent.request('initialize', initializeParams()));
          if (!signedIn) return { ...unknown, signedIn };
          const models = await connection.agent.request('_x.ai/models/list', {}).then(modelsOf, () => []);
          return { ...unknown, signedIn, models };
        };
        try {
          return await withTimeout(ask(), Math.min(timeoutMs, 20_000), 'grok').catch(() => unknown);
        } finally {
          opts?.signal?.removeEventListener('abort', stop);
          connection.close();
          await stopProcess(child, 1_000);
        }
      });
    },

    // Grok 2 tells a program neither what is used nor when it starts anew. Nothing is run to find that out.
    async readLimits() {
      return 'unsupported';
    },

    async signIn(account, opts) {
      return startAuthPty(command(), [...args, 'login'], envFor(account), opts?.screen);
    },

    async signOut(account, opts) {
      const grok = command();
      await withEmptyDir(async (dir) => {
        const res = await runAuthCommand(grok, [...args, 'logout'], { cwd: dir, env: envFor(account), timeoutMs: opts?.timeoutMs ?? 30_000, signal: opts?.signal });
        if (res.spawnError) throw res.spawnError;
        if (res.timedOut) throw new Error('grok logout timed out.');
        if (res.code !== 0) throw new Error(`grok logout failed (exit ${res.code ?? 'unknown'}).`);
      });
    },

    async start(o) {
      const grok = command();
      if (gone(o.account)) throw new Error(`The folder of ${o.account.name} is gone: ${o.account.configDir}.`);
      if (o.model && o.model !== 'default') checkModel(o.model);
      const child = await startAcpProcess(grok, [...args, ...startArgs(o)], o.cwd, envFor(o.account));
      try {
        // The instructions go with the session (_meta), so not with the first message too.
        return await startAcpChat(child, { ...o, instructions: '' }, grokAcp(o), { timeoutMs, stopGraceMs, folder: null });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (o.resumeSessionId && IN_USE.test(text)) throw new Error('Grok could not open the chat: it is open in another Grok on this Mac. Close it there first.');
        if (NOT_TRUSTED.test(text)) {
          const as = o.account.configDir ? `GROK_HOME=${grokHome(o.account, home)} ` : '';
          throw new Error(`Grok does not trust this folder yet, and the app does not answer that for you. Open a terminal in ${o.cwd}, run ${as}grok there once and answer its question. Then write to the chat again. (${text})`);
        }
        throw error;
      }
    },

    // Not listed: a chat from a terminal could be continued here, but the app cannot read what was said in it, nor see that it is open.
    async listExisting() {
      return [];
    },
  };
}

// Is somebody signed in? Signed out, it offers only ways that need the user (measured on 2.0.21). Null: it offers none at all.
function waysIn(init: acp.InitializeResponse): boolean | null {
  const ways = (init.authMethods ?? []).map((m) => m.id);
  return ways.length ? ways.includes(CACHED) : null;
}

// xAI's own models, the one that Grok takes by itself first: the app takes the first where nothing else is set.
function modelsOf(answer: unknown): ModelInfo[] {
  const said = answer as Json | null;
  const { availableModels, currentModelId } = (said?.result ?? said ?? {}) as Json;
  if (!Array.isArray(availableModels)) return [];
  return (availableModels as Json[])
    .filter((m) => typeof m?.modelId === 'string' && OWN_MODEL.test(m.modelId))
    .map((m) => ({ id: m.modelId, label: typeof m.name === 'string' && m.name ? m.name : m.modelId, efforts: [], contextWindow: null })) // neither is in the list
    .sort((a, b) => Number(b.id === currentModelId) - Number(a.id === currentModelId));
}

function checkModel(model: string | null): void {
  if (model === null) throw new Error('Grok did not say which model this chat is on. The app sends it nothing, as a model of another vendor would be paid extra.');
  if (!OWN_MODEL.test(model)) throw new Error(`The model "${model}" is not one of xAI's own: it is paid extra, so the app does not use it. Choose a Grok model.`);
}

// What is Grok's own in a chat.
function grokAcp(o: StartOptions): AcpProgram {
  // Another server of the same name, in a project's settings, would stop both. The same in each run of the chat: its history names it.
  const mcpName = `${o.mcp.name}-${createHash('sha256').update(new URL(o.mcp.url).pathname).digest('hex').slice(0, 8)}`;
  const auto = modeOf(o.permissionMode, o.readOnly) === 'auto';
  return {
    provider: 'grok',
    name: 'Grok',
    optionIds: { model: 'model', effort: 'reasoning_effort', mode: null },
    mode: modeOf, // it has no "accept edits": see unasked
    startsInMode: true,
    mcpName,
    mcpTool: (_name, input) => mcpTool(input, mcpName, o.mcp.name),
    unasked: (mode, call) => mode === 'accept_edits' && call.kind === 'edit' && inFolder(o.cwd, call),
    // Both off: "always approve" in the user's settings would else count here too.
    meta: { ...(o.instructions.trim() ? { rules: `${o.instructions.trim()}\n\nHere the app's MCP server "${o.mcp.name}" is called "${mcpName}": its tools are ${mcpName}__<tool>.` } : {}), yoloMode: false, autoMode: auto },
    steer: (sessionId, prompt) => ({ method: '_x.ai/interject', params: { sessionId, text: prompt.map((b) => (b.type === 'text' ? b.text : '')).join(''), content: prompt } }),
    isLimit: (error) => LIMIT.test(error),
    errorText,
    exitCode: exitCodeOf,
    checkModel,
    knownCalls: KNOWN_CALLS,
    signIn(methods) {
      if (!methods.includes(CACHED)) throw new Error('not signed in: sign in again in Settings, or run grok login in a terminal');
      return { methodId: CACHED, _meta: { headless: true } };
    },
    opened(answer) {
      const mode = answer.modes?.currentModeId;
      if (typeof mode === 'string' && (NEVER_ASKS.test(mode) || (mode === 'auto' && !auto))) {
        throw new Error(`Grok did not take the permissions that the app asked for: it is in the mode "${mode}"`);
      }
    },
    aside: (to) => new GrokAsks(to),
  };
}

// Grok calls every MCP tool through one of its own, use_tool, and names it "<server>__<tool>". Only a call with nothing but the fields
// of that one counts: a command with such a name in it must not pass for a tool of the app. Nor may a server whose name only begins
// like the app's: the last "__" ends the server's name.
const USE_TOOL = new Set(['tool_name', 'tool_input', 'tool_input_file', 'variant']);
function mcpTool(input: Json, ours: string, app: string): { server: string; tool: string } | null {
  if (typeof input.tool_name !== 'string' || !Object.keys(input).every((k) => USE_TOOL.has(k))) return null;
  const [, server, tool] = /^(.+)__([\w.-]+)$/s.exec(input.tool_name) ?? [];
  if (!server || !tool) return null;
  return { server: server === ours ? app : server === app || server.startsWith(`${app}__`) ? `other-${server}` : server, tool };
}

// Where a file really is, or will be: some of the folders above it may not be there yet.
function realPlace(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(realPlace(parent), path.basename(file));
  }
}

// Does an edit stay within the chat's folder? A request that names no file is for the user.
function inFolder(cwd: string, call: acp.ToolCallUpdate): boolean {
  const files = [...(call.locations ?? []).map((l) => l.path), ...(call.content ?? []).flatMap((c) => (c.type === 'diff' ? [c.path] : []))];
  const root = realPlace(cwd);
  return (
    files.length > 0 &&
    files.every((f) => {
      const parts = path.relative(root, realPlace(path.resolve(root, f))).split(path.sep);
      return parts[0] !== '..' && !parts.some((p) => FOR_GROK_ALONE.has(p));
    })
  );
}

// Grok says "Invalid params", and puts what is wrong into the data of the error.
function errorText(error: unknown): string {
  const { message, data } = (error instanceof Error ? error : { message: String(error) }) as { message: string; data?: unknown };
  const more = typeof data === 'string' ? data : ['message', 'details', 'reason'].map((k) => (data as Json | null | undefined)?.[k]).find((v) => typeof v === 'string');
  return more && !message.includes(more) ? `${message}: ${more}` : message;
}

function exitCodeOf(u: Json): number {
  const code = u.rawOutput && typeof u.rawOutput === 'object' ? (u.rawOutput.exitCode ?? u.rawOutput.exit_code) : undefined;
  return typeof code === 'number' ? code : 0;
}

const YES = 'Yes, go on';
const NO = 'No';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// What Grok asks the user, by calls of its own: questions, and whether a plan is good. Both are questions in the app.
class GrokAsks implements AcpAside {
  private readonly open = new Map<string, (answers: Record<string, string> | null, note?: string) => void>();
  private readonly prefix = randomBytes(4).toString('hex');
  private counter = 0;

  constructor(private readonly to: AcpSink) {}

  readonly methods = {
    '_x.ai/ask_user_question': (p: Json) => {
      const questions: UserQuestion[] = (p.questions as Json[]).map((q) => ({
        question: str(q.question),
        header: str(q.header),
        options: ((q.options ?? []) as Json[]).map((x) => ({ label: str(x.label), description: str(x.description) })),
        multiSelect: q.multiSelect === true,
      }));
      return this.ask(questions, (answers, note) => {
        const given = Object.fromEntries(questions.flatMap((q) => (answers?.[q.question] === undefined ? [] : [[q.question, labelsOf(q, answers[q.question]!)]])));
        // It takes no words but an answer's.
        if (!Object.keys(given).length && note && questions[0]) given[questions[0].question] = note;
        return Object.keys(given).length ? { outcome: 'accepted', answers: given } : { outcome: 'cancelled' };
      });
    },
    '_x.ai/exit_plan_mode': (p: Json) => {
      const question = `${str(p.planContent) || 'Grok has a plan, and did not say what is in it.'}\n\nMay Grok go on with this plan?`;
      const options = [{ label: YES, description: 'It leaves plan mode and starts.' }, { label: NO, description: 'It stays in plan mode.' }];
      return this.ask([{ question, header: 'Plan', options, multiSelect: false }], (answers, note) => {
        const answer = answers?.[question];
        if (answer === YES) return { outcome: 'approved' };
        const feedback = answer && answer !== NO ? answer : note;
        return { outcome: 'cancelled', ...(feedback ? { feedback } : {}) };
      });
    },
  };

  private ask(questions: UserQuestion[], reply: (answers: Record<string, string> | null, note?: string) => Json): Promise<Json> {
    const requestId = `ask-${this.prefix}-${++this.counter}`;
    return new Promise((resolve) => {
      this.open.set(requestId, (answers, note) => resolve(reply(answers, note)));
      this.to.item({ type: 'question', requestId, questions });
    });
  }

  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void {
    const answer = this.open.get(requestId);
    this.open.delete(requestId);
    answer?.(answers, note);
  }

  interrupted(): void {
    for (const id of [...this.open.keys()]) this.answerQuestion(id, null);
  }

  opened(): void {}
  called(): void {}
  answered(): void {}

  exited(): void {
    this.interrupted();
  }
}

// The answer to a question with several labels is one text in the app, and a list for Grok.
function labelsOf(q: UserQuestion, answer: string): string | string[] {
  if (!q.multiSelect) return answer;
  const parts = answer.split(', ');
  const labels = q.options.map((o) => o.label).filter((l) => parts.includes(l));
  return labels.length === parts.length ? labels : answer;
}
