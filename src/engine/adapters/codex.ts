// The adapter for OpenAI's Codex CLI. Built from the protocol that the CLI prints about itself (0.167) and OpenAI's
// documentation, against a fake of its server: no real chat has run yet. That is why no version counts as tested.
// Only an account that the user switched on gets here (codex-gate.ts).
//
// The steps of the first day are in docs/codex.md. To compare with the real Codex in the first hour, the ones that nothing
// works without first. Where it differs, mend the fake (__fixtures__/fake-codex.mjs) first, and the adapter after it:
//  1. thread/start takes our permission profiles from `config`, and answers with their name in activePermissionProfile.id and
//     with our approvalsReviewer. If not, no chat starts (CodexChat.open, threadConfig).
//  2. A chat cannot read a folder of StartOptions.closed, nor write where it only reads. If it can, switch Codex off.
//  3. The app's tools work, without a question, with the key of the chat (config "mcp_servers.<name>"), and that key does
//     not stand in the session file.
//  4. What needs a yes comes as a request, and never to Codex's own reviewer but for a coder in "auto". A git commit is one.
//  5. After an interrupt thread/backgroundTerminals/list still has the running command, by the id of its item, and terminate
//     ends it (CodexChat.endCommands).
//  6. A message for a running turn comes back as a userMessage item with our clientUserMessageId as clientId. If not, the
//     chat reads it twice (CodexChat.steer).
//  7. The threads of agents, also of agents of agents, tell of themselves without being asked for (codex-agents.ts).
//  8. A limit ends the turn with codexErrorInfo "usageLimitExceeded"; the windows have 300 and 10080 minutes (limitsOf).
//  9. The session files look like __fixtures__/codex-files.ts, and whoever has a thread open holds its lock or its file
//     (codex-log.ts, codex-presence.ts).
// 10. `codex resume <thread> --remote <address>` shows the app's chat. Nothing in the app needs it yet.

import fs from 'node:fs';
import os from 'node:os';
import type { Account, Effort, ModelInfo } from '../../shared/protocol.js';
import { runAuthCommand, startAuthPty } from './auth-pty.js';
import { CodexChat, codexBucket, limitsOf } from './codex-chat.js';
import { startCodexServer, type CodexClient } from './codex-client.js';
import { codexFile, codexHead, codexHome, codexThreads, readCodexTranscript } from './codex-log.js';
import { codexOpenElsewhereIds, codexOpenSessions, codexOpenSigns, codexOpenSince, type CodexPresenceOptions } from './codex-presence.js';
import { EFFORTS, chatEnv, findCli, parseVersion, pastProxy, runCommand, stopProcess, withEmptyDir, withTimeout } from './common.js';
import { SessionLoadError, type AccountProbe, type Adapter } from './types.js';

type Json = Record<string, any>;

export const TESTED_CODEX_VERSIONS: readonly string[] = []; // add one after its first day with a real sign-in

const NOT_INSTALLED = 'Codex is not installed: not on PATH and not in ~/.local/bin.';
// With one of these a chat would be paid by use, and not by the subscription that the account is signed in to.
const PAID_KEYS = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'];

export interface CodexAdapterOptions {
  command?: string;
  commandArgs?: string[]; // before the CLI's own; tests put the fake's script here
  home?: string;
  timeoutMs?: number;
  stopGraceMs?: number;
  presence?: CodexPresenceOptions;
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): Adapter {
  const home = options.home ?? os.homedir();
  const args = options.commandArgs ?? [];
  const timeoutMs = options.timeoutMs ?? 60_000;
  const stopGraceMs = options.stopGraceMs ?? 3_000;
  const command = (): string => {
    const found = findCli(options.command ?? 'codex', home);
    if (!found) throw new Error(NOT_INSTALLED);
    return found;
  };
  // Codex makes its folder when it starts: a removed account would come back empty.
  const gone = (account: Account): boolean => !!account.configDir && !fs.existsSync(codexHome(account, home));
  const envFor = (account: Account): NodeJS.ProcessEnv => {
    const env = pastProxy(chatEnv());
    for (const key of PAID_KEYS) delete env[key];
    return { ...env, CODEX_HOME: codexHome(account, home) };
  };

  // A server for one question, in an empty folder: no thread, no tokens.
  const ask = <T>(account: Account, ms: number, signal: AbortSignal | undefined, question: (client: CodexClient) => Promise<T>): Promise<T> =>
    withEmptyDir(async (dir) => {
      const { child, client } = await startCodexServer(command(), args, dir, envFor(account), ms);
      const stop = (): void => void child.kill('SIGTERM');
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      try {
        return await withTimeout(question(client), ms, 'codex');
      } finally {
        signal?.removeEventListener('abort', stop);
        await stopProcess(child, 1_000, async () => stop());
      }
    });

  return {
    provider: 'codex',

    async probe(account, opts) {
      const none = { signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, models: [], cliVersion: null, testedVersion: false };
      const codex = findCli(options.command ?? 'codex', home);
      if (!codex) return { installed: false, ...none };
      const cliVersion = await withEmptyDir((dir) => runCommand(codex, [...args, '--version'], { cwd: dir, env: envFor(account), signal: opts?.signal }))
        .then(parseVersion)
        .catch(() => null);
      const version = { cliVersion, testedVersion: cliVersion !== null && TESTED_CODEX_VERSIONS.includes(cliVersion) };
      if (gone(account)) return { installed: true, ...none, ...version };
      const unknown: AccountProbe = { installed: true, ...none, ...version, signedIn: null };
      return ask(account, Math.min(timeoutMs, 20_000), opts?.signal, async (client): Promise<AccountProbe> => {
        const { account: who, requiresOpenaiAuth } = await client.request('account/read', { refreshToken: false });
        if (!who) return requiresOpenaiAuth ? { ...unknown, signedIn: false } : unknown;
        const models = await listModels(client).catch(() => []);
        return { ...unknown, signedIn: true, plan: who.type === 'chatgpt' ? (who.planType ?? null) : 'API key, paid by use', email: who.email ?? null, models };
      }).catch(() => unknown);
    },

    async readLimits(account, opts) {
      if (gone(account)) return null;
      return ask(account, opts?.timeoutMs ?? 15_000, opts?.signal, async (client) => limitsOf(codexBucket(await client.request('account/rateLimits/read')))).catch(() => null);
    },

    async signIn(account, opts) {
      return startAuthPty(command(), [...args, 'login'], envFor(account), opts?.screen);
    },

    async signOut(account, opts) {
      const codex = command();
      await withEmptyDir(async (dir) => {
        const res = await runAuthCommand(codex, [...args, 'logout'], { cwd: dir, env: envFor(account), timeoutMs: opts?.timeoutMs ?? 30_000, signal: opts?.signal });
        if (res.spawnError) throw res.spawnError;
        if (res.timedOut) throw new Error('codex logout timed out.');
        if (res.code !== 0) throw new Error(`codex logout failed (exit ${res.code ?? 'unknown'}).`);
      });
    },

    async start(o) {
      const codex = command();
      if (gone(o.account)) throw new Error(`The folder of ${o.account.name} is gone: ${o.account.configDir}.`);
      const server = await startCodexServer(codex, args, o.cwd, envFor(o.account), timeoutMs).catch((error: Error) => {
        throw new Error(`Codex could not start: ${error.message}`);
      });
      const chat = new CodexChat(server, o, stopGraceMs);
      try {
        await withTimeout(chat.open(), timeoutMs, 'Codex');
      } catch (error) {
        await chat.stop();
        const why = server.stderr.value;
        const text = `Codex could not open the chat: ${error instanceof Error ? error.message : String(error)}${why ? ` (${why})` : ''}`;
        throw error instanceof SessionLoadError ? new SessionLoadError(text) : new Error(text);
      }
      return chat;
    },

    // From the files, as asking a server for the list would start one: threads that a person talks to, not their agents'.
    async listExisting(account) {
      const threads = await codexThreads(codexHome(account, home));
      const open = await codexOpenElsewhereIds(account, home, threads.map((t) => t.id), options.presence);
      return threads.map((t) => ({ accountId: account.id, sessionId: t.id, cwd: t.cwd, title: t.title ?? 'Untitled chat', model: t.model, lastUsedAt: t.mtime.toISOString(), openElsewhere: open.has(t.id) }));
    },

    openElsewhereIds: (account, ids, opts) => codexOpenElsewhereIds(account, home, ids, { ...options.presence, ...opts }),
    openSessions: (accounts, processes, asked) => codexOpenSessions(accounts, home, processes, options.presence, asked),
    openSigns: () => codexOpenSigns(findCli(options.command ?? 'codex', home), options.presence),
    openSince: codexOpenSince,

    async describeSession(account, { sessionId }) {
      const file = codexFile(codexHome(account, home), sessionId);
      const [head, st] = file ? await Promise.all([codexHead(file), fs.promises.stat(file).catch(() => null)]) : [null, null];
      if (!head || !st) return null;
      const about = head.title ? { title: head.title, first: head.title } : { title: 'Untitled chat', untitled: true };
      return { accountId: account.id, sessionId, cwd: head.cwd, model: head.model, lastUsedAt: st.mtime.toISOString(), openElsewhere: true, ...about };
    },

    sessionFile: (account, id) => codexFile(codexHome(account, home), id),
    readTranscript: (account, id) => readCodexTranscript(codexHome(account, home), id),
  };
}

async function listModels(client: CodexClient): Promise<ModelInfo[]> {
  const models: Json[] = [];
  let cursor: string | null = null;
  do {
    const page: Json = await client.request('model/list', { includeHidden: false, ...(cursor ? { cursor } : {}) });
    models.push(...(page.data as Json[]));
    cursor = page.nextCursor ?? null;
  } while (cursor);
  return models
    .filter((m) => !m.hidden)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault)) // the app takes the first where nothing else is set
    .map((m) => {
      const offered = ((m.supportedReasoningEfforts ?? []) as Json[]).map((e) => e.reasoningEffort);
      return { id: String(m.model), label: String(m.displayName), efforts: EFFORTS.filter((e): e is Effort => offered.includes(e)), contextWindow: null };
    });
}
