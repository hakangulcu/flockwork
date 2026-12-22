// Account sign-in, sign-out, add, restore and remove orchestration for the engine.
// Only reachable from window commands (never from chat tools or MCP).
// Never reads, stores or logs credentials, tokens, codes or PTY output.

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { accountProblem, type Account, type Chat, type EngineEvent, type Id, type IsoTime, type LocalAccountConfig, type Provider, type RemovedAccount } from '../shared/protocol.js';
import { claudeAccountSlug, codexAccountSlug, geminiAccountSlug, grokAccountSlug, localAccountSlug } from '../shared/slug.js';
import { fold } from '../shared/text.js';
import { createClaudeAccountFolder, createCodexAccountFolder, createGeminiAccountFolder, createGrokAccountFolder, createLocalAccountFolder, normalizeLocalConfig, pickNewAccountLook, sameAccount, type AccountEntry } from './accounts.js';
import { geminiHome, readManagedManifestState, writeManagedManifest } from './adapters/gemini-common.js';
import type { Adapter, AuthProcess, ChatScreen, SignInMethod } from './adapters/types.js';
import { nameKey, nameProblem } from './letters.js';
import { applySharing, planSharing } from './sharing.js';
import type { Viewer } from './screens.js';

const AUTH_TIMEOUT_MS = 5 * 60_000;
const SIGN_OUT_TIMEOUT_MS = 30_000;
const POST_AUTH_PROBE_TIMEOUT_MS = 20_000;
const BATCH_MS = 8;
const TOO_MUCH = 4_000_000;
const CAUGHT_UP = 200_000;
const RETRY_MS = 200;
const DEFAULT_SIZE = { cols: 100, rows: 24 };
const clamp = (n: unknown, min: number, max: number): number => Math.min(max, Math.max(min, Math.floor(Number(n)) || min));

// Streams the PTY output of an active sign-in only to windows that opened "Show CLI".
// Dropped from memory as soon as the sign-in process ends.
export class AuthScreens {
  size = DEFAULT_SIZE;
  private readonly running = new Map<Id, { screen: ChatScreen; drawn: string[] }>();
  private readonly viewers = new Map<Id, Map<Viewer, 'live' | 'behind'>>();
  private timer: NodeJS.Timeout | null = null;

  started(accountId: Id, screen: ChatScreen): void {
    const now = { screen, drawn: [] as string[] };
    this.running.set(accountId, now);
    screen.onData((data) => {
      if (!this.viewers.get(accountId)?.size || this.running.get(accountId) !== now) return;
      now.drawn.push(data);
      this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
    });
    for (const viewer of this.viewers.get(accountId)?.keys() ?? []) this.show(accountId, viewer);
  }

  ended(accountId: Id): void {
    this.flush();
    this.running.delete(accountId);
  }

  open(accountId: Id, viewer: Viewer): void {
    const open = this.viewers.get(accountId) ?? new Map<Viewer, 'live' | 'behind'>();
    this.viewers.set(accountId, open.set(viewer, 'live'));
    this.show(accountId, viewer);
  }

  close(accountId: Id, viewer: Viewer): void {
    this.viewers.get(accountId)?.delete(viewer);
  }

  left(viewer: Viewer): void {
    for (const open of this.viewers.values()) open.delete(viewer);
  }

  type(accountId: Id, data: string): void {
    const now = this.running.get(accountId);
    if (!now) throw new Error('No sign-in is running for that account.');
    now.screen.type(data);
  }

  resize(accountId: Id, cols: unknown, rows: unknown): void {
    this.size = { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200) };
    this.running.get(accountId)?.screen.resize(this.size.cols, this.size.rows);
  }

  private show(accountId: Id, viewer: Viewer): void {
    const now = this.running.get(accountId);
    if (!now) return;
    this.flush();
    viewer.send({ type: 'auth_screen', accountId, data: now.screen.text, start: now.screen.size });
    now.screen.repaint();
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let behind = false;
    for (const [accountId, now] of this.running) {
      const data = now.drawn.splice(0).join('');
      for (const [viewer, state] of this.viewers.get(accountId) ?? []) {
        if (state === 'live' && viewer.waiting() <= TOO_MUCH) {
          if (data) viewer.send({ type: 'auth_screen', accountId, data });
        } else if (viewer.waiting() < CAUGHT_UP) {
          this.viewers.get(accountId)!.set(viewer, 'live');
          viewer.send({ type: 'auth_screen', accountId, data: now.screen.text, start: now.screen.size });
          now.screen.repaint();
        } else {
          this.viewers.get(accountId)!.set(viewer, 'behind');
          behind = true;
        }
      }
    }
    if (behind) this.timer ??= setTimeout(() => this.flush(), RETRY_MS);
  }
}

export interface AccountAuthHost {
  readonly home: string;
  readonly quittingSignal: AbortSignal;
  closing(): boolean;
  iso(): IsoTime;
  getAccount(accountId: Id): Account | undefined;
  allAccounts(): Account[];
  removedAccounts(): RemovedAccount[];
  adapterOf(provider: Provider): Adapter | undefined;
  probeAccount(account: Account, opts?: { force?: boolean; signal?: AbortSignal }): Promise<void>;
  bumpProbeGen(accountId: Id): void;
  runningChatsFor(accountId: Id): Chat[];
  liveChatsFor(accountId: Id): Chat[];
  stopChat(chat: Chat, why: string): Promise<void>;
  signsOut(account: Account, stopped: Chat[]): void; // what waits in the chats that this is about to stop
  abortAccountWork(accountId: Id): Promise<void>;
  clearAccountLimits(accountId: Id): void;
  onSignedIn(account: Account): void;
  addManagedAccount(entry: AccountEntry): Account;
  restoreManagedAccount(removed: RemovedAccount, overrides?: { name?: string; local?: LocalAccountConfig }): Account;
  removeManagedAccount(account: Account): void;
  emit(event: EngineEvent): void;
  log(line: string): void;
}

interface AuthJob {
  kind: 'signing_in' | 'signing_out';
  cancelled: boolean;
  timedOut: boolean;
  cancel(): Promise<void>;
  finished: Promise<void>;
}

// On Google OAuth links, ask Google to show the account picker so a second sign-in does not silently reuse the active browser session.
export function formatSignInUrl(url: string): string {
  if (!url.startsWith('https://accounts.google.com/')) return url;
  return url.replace(/(^|[?&])prompt=consent(?=&|$)/, '$1prompt=select_account%20consent');
}

const SIGN_IN_METHODS: readonly SignInMethod[] = ['claudeai', 'console', 'sso'];

// A folder is called after the Latin letters of a name only, so "Клиент API" and "Проект API" both get ~/.claude-api. The second
// must not get the sign-in that the first one left there.
const lettersOf = (name: string): string => fold(name).replace(/^(?:claude|gemini|grok|codex|local)(?=[\s-])/, '').replace(/[\s\p{P}]+/gu, '');
function assertSameName(removed: { name: string }, name: string, folder: string): void {
  if (lettersOf(removed.name) !== lettersOf(name)) throw new Error(`${folder} belongs to "${removed.name}", which you removed. Add that one back, or choose another name.`);
}

export class AccountAuth {
  readonly screens = new AuthScreens();
  private readonly jobs = new Map<Id, AuthJob>();
  private readonly expiredProbes = new Map<Id, Promise<void>>();
  private readonly timeoutMs: number;
  private readonly signOutTimeoutMs: number;

  constructor(
    private readonly host: AccountAuthHost,
    options: { authTimeoutMs?: number; signOutTimeoutMs?: number } = {},
  ) {
    this.timeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
    this.signOutTimeoutMs = options.signOutTimeoutMs ?? SIGN_OUT_TIMEOUT_MS;
  }

  stateOf(accountId: Id): 'signing_in' | 'signing_out' | null {
    return this.jobs.get(accountId)?.kind ?? null;
  }

  async addAccount(cmd: {
    provider: Provider;
    name: string;
    shareSettings: boolean;
    sharing?: { settings: boolean; tools: boolean; sessions?: boolean };
    signIn: boolean;
    local?: LocalAccountConfig;
  }): Promise<Account> {
    const name = cmd.name.trim();
    if (!name || name.length > 60) throw new Error('An account needs a name of 1 to 60 characters.');
    const badName = nameProblem(name);
    if (badName) throw new Error(badName);
    const clash = this.host.allAccounts().find((a) => nameKey(a.name) === nameKey(name));
    if (clash) throw new Error(`Another account is already called "${clash.name}".`);

    const removed = this.host.removedAccounts();
    if (cmd.provider === 'local') {
      const local = normalizeLocalConfig(cmd.local);
      const folderSlug = localAccountSlug(name);
      const dir = path.join(this.host.home, `.claude-local-${folderSlug}`);
      const same = this.host.allAccounts().find((a) => sameAccount(a, { provider: 'local', configDir: dir }, this.host.home));
      if (same) throw new Error(`Another account ("${same.name}") already uses ~/.claude-local-${folderSlug}.`);

      const removedSame = removed.find((r) => sameAccount(r, { provider: 'local', configDir: dir }, this.host.home));
      if (removedSame) {
        assertSameName(removedSame, name, `~/.claude-local-${folderSlug}`);
        const account = this.host.restoreManagedAccount(removedSame, { name, local });
        this.host.log(`restored local account ${account.name} (${local.kind})`);
        await this.host.probeAccount(account);
        return account;
      }

      const { created, configDir } = createLocalAccountFolder(dir, this.host.home);
      const look = pickNewAccountLook('local', configDir, this.host.allAccounts());
      const entry: AccountEntry = { name, provider: 'local', configDir, look, local };
      const account = this.host.addManagedAccount(entry);
      this.host.log(`added local account ${account.name} (${local.kind}, ${created ? 'new folder' : 'existing folder'})`);
      await this.host.probeAccount(account);
      return account;
    }

    const isGemini = cmd.provider === 'gemini';

    // If the user removed the default account (~/.claude or default Gemini) and adds it back by its default or old name,
    // restore it with configDir: null and its original id instead of creating ~/.claude-claude or ~/.gemini-gemini.
    const defaultWord = cmd.provider;
    const removedDefault = removed.find(
      (r) =>
        r.provider === cmd.provider &&
        r.configDir === null &&
        (nameKey(name) === defaultWord || nameKey(r.name) === nameKey(name)),
    );
    if (removedDefault && !this.host.allAccounts().some((a) => sameAccount(a, removedDefault, this.host.home))) {
      const account = this.host.restoreManagedAccount(removedDefault, { name });
      this.host.log(`restored account ${account.name}`);
      await this.host.probeAccount(account);
      if (cmd.signIn && account.installed !== false && account.signedIn !== true && !this.host.closing()) {
        await this.signIn(account.id);
      }
      return account;
    }

    const isGrok = cmd.provider === 'grok';
    const isCodex = cmd.provider === 'codex';
    const folderSlug = isGemini ? geminiAccountSlug(name) : isGrok ? grokAccountSlug(name) : isCodex ? codexAccountSlug(name) : claudeAccountSlug(name);
    const prefix = `.${cmd.provider}-`;
    const dir = path.join(this.host.home, `${prefix}${folderSlug}`);
    const same = this.host.allAccounts().find((a) => sameAccount(a, { provider: cmd.provider, configDir: dir }, this.host.home));
    if (same) throw new Error(`Another account ("${same.name}") already uses ~/${prefix}${folderSlug}.`);

    // If a removed account used this same folder (including "~/" or case variants), reuse its id and original configDir.
    const removedSame = removed.find((r) => sameAccount(r, { provider: cmd.provider, configDir: dir }, this.host.home));
    if (removedSame) {
      assertSameName(removedSame, name, `~/${prefix}${folderSlug}`);
      if (isGemini && removedSame.configDir) {
        const realDir = geminiHome(removedSame, this.host.home);
        const shareRules = cmd.sharing ? cmd.sharing.settings === true : cmd.shareSettings;
        const shareTools = cmd.sharing ? cmd.sharing.tools === true : cmd.shareSettings;
        // What is not shared any more leaves room for the account's own files, which sharing had set aside. Nobody has
        // reviewed this, so nothing else is moved or cut: then the files wait for a review, as they did.
        const undo = planSharing(removedSame, { settings: shareRules, tools: shareTools, sessions: false, separate: false }, this.host.home);
        if (undo.ops.some((op) => op.kind === 'restore') && !undo.ops.some((op) => op.kind === 'set_aside' || (op.kind === 'unlink' && op.unclaimed))) {
          applySharing(undo, this.host.home);
        }
        const existingManifest = readManagedManifestState(realDir);
        const shareSettings = shareRules || shareTools;
        if (existingManifest.status === 'missing') {
          writeManagedManifest(realDir, { shareSettings, shareRules, shareTools, hashes: {} });
        } else if (existingManifest.status === 'ok') {
          const prev = existingManifest.manifest;
          if (prev.shareSettings !== shareSettings || prev.shareRules !== shareRules || prev.shareTools !== shareTools) {
            writeManagedManifest(realDir, { ...prev, shareSettings, shareRules, shareTools });
          }
        }
      }
      const account = this.host.restoreManagedAccount(removedSame, { name });
      this.host.log(`restored account ${account.name}`);
      await this.host.probeAccount(account);
      if (cmd.signIn && account.installed !== false && account.signedIn !== true && !this.host.closing()) {
        await this.signIn(account.id);
      }
      return account;
    }

    const shareArg = cmd.sharing ?? cmd.shareSettings;
    // Nothing looks for a Grok or a Codex account by itself: one that is called just "Grok" or "Codex" is the one of the user's own terminal.
    const own = (isGrok || isCodex) && nameKey(name) === cmd.provider && !this.host.allAccounts().some((a) => sameAccount(a, { provider: cmd.provider, configDir: null }, this.host.home));
    const { created, configDir } = own
      ? { created: false, configDir: null }
      : isGemini
        ? createGeminiAccountFolder(dir, this.host.home, shareArg)
        : isGrok
          ? createGrokAccountFolder(dir, this.host.home)
          : isCodex
            ? createCodexAccountFolder(dir, this.host.home)
            : createClaudeAccountFolder(dir, this.host.home, shareArg);
    const look = pickNewAccountLook(cmd.provider, configDir, this.host.allAccounts());
    const entry: AccountEntry = { name, provider: cmd.provider, configDir, look };
    const account = this.host.addManagedAccount(entry);
    this.host.log(`added account ${account.name} (${created ? 'new folder' : `existing ${isGemini ? 'Gemini' : isGrok ? 'Grok' : isCodex ? 'Codex' : 'Claude'} folder`})`);

    await this.host.probeAccount(account);
    if (cmd.signIn && account.installed !== false && account.signedIn !== true && !this.host.closing()) {
      await this.signIn(account.id);
    }
    return account;
  }

  async restoreAccount(accountId: Id): Promise<Account> {
    const removed = this.host.removedAccounts().find((r) => r.id === accountId);
    if (!removed) throw new Error(`No removed account ${accountId}`);
    const same = this.host.allAccounts().find((a) => sameAccount(a, removed, this.host.home));
    if (same) throw new Error(`Another account ("${same.name}") already uses that folder.`);
    let name = removed.name;
    for (let n = 2; this.host.allAccounts().some((a) => nameKey(a.name) === nameKey(name)); n++) {
      name = `${removed.name} ${n}`;
    }
    const account = this.host.restoreManagedAccount(removed, { name });
    this.host.log(`restored account ${account.name}`);
    await this.host.probeAccount(account);
    return account;
  }

  async signIn(accountId: Id, method?: SignInMethod): Promise<Account> {
    if (method !== undefined && !SIGN_IN_METHODS.includes(method)) throw new Error('Unknown sign-in method.');
    const account = this.host.getAccount(accountId);
    if (!account) throw new Error(`No account ${accountId}`);
    const active = this.jobs.get(accountId);
    if (active) throw new Error(`${account.name} is already ${active.kind === 'signing_in' ? 'signing in' : 'signing out'}.`);
    const adapter = this.host.adapterOf(account.provider);
    if (!adapter?.signIn) throw new Error(`Sign-in is not available for ${account.name}.`);
    if (account.installed === false) {
      const problem = accountProblem(account);
      throw new Error(problem ? `${problem.what}. ${problem.fix}` : `${account.name}'s CLI is not installed.`);
    }

    const before = { signedIn: account.signedIn, email: account.email, loginExpiresAt: account.loginExpiresAt };

    // Register the job synchronously BEFORE awaiting adapter.signIn so two commands in the same tick cannot both start.
    let proc: AuthProcess | null = null;
    const probeAc = new AbortController();
    let cancelProbe!: () => void;
    const probeCancelled = new Promise<void>((r) => (cancelProbe = r));
    let doneResolve!: () => void;
    const finished = new Promise<void>((r) => (doneResolve = r));
    const job: AuthJob = {
      kind: 'signing_in',
      cancelled: false,
      timedOut: false,
      cancel: async () => {
        job.cancelled = true;
        probeAc.abort();
        cancelProbe();
        if (proc) await proc.cancel();
      },
      finished,
    };
    this.jobs.set(accountId, job);
    account.auth = { kind: 'signing_in', startedAt: this.host.iso() };
    this.host.emit({ type: 'account', account });

    try {
      proc = await adapter.signIn(account, { method, screen: this.screens.size });
    } catch (err) {
      if (this.jobs.get(accountId) === job) this.jobs.delete(accountId);
      account.auth = null;
      this.host.emit({ type: 'account', account });
      this.host.log(`${account.name}: sign-in failed to start`);
      doneResolve();
      throw err;
    }

    // Cancelled or shutting down while adapter.signIn was starting.
    if (job.cancelled || this.host.closing()) {
      await proc.cancel().catch(() => {});
      if (this.jobs.get(accountId) === job) this.jobs.delete(accountId);
      account.auth = null;
      this.host.emit({ type: 'account', account });
      if (!this.host.closing()) {
        this.host.log(`${account.name}: sign-in cancelled`);
        this.host.emit({ type: 'account_auth_done', accountId, kind: 'sign_in', ok: false, message: 'Sign-in cancelled.' });
      }
      doneResolve();
      return account;
    }

    this.host.log(`${account.name}: sign-in started`);
    this.screens.started(accountId, proc.screen);

    // Watch PTY output in memory for the sign-in URL so Setup can offer "Copy sign-in link".
    // Never logged, never stored, wiped when the process ends.
    let urlBuf = '';
    let emittedUrl = '';
    let urlTimer: NodeJS.Timeout | undefined;
    const emitUrl = (raw: string) => {
      const cleaned = formatSignInUrl(raw.replace(/[.,;:]+$/, ''));
      if (!cleaned || cleaned === emittedUrl || job.cancelled || this.host.closing()) return;
      emittedUrl = cleaned;
      this.host.emit({ type: 'auth_url', accountId, url: cleaned });
    };
    const pickAuthUrl = (urls: string[]): string =>
      urls.findLast((u) => /accounts\.google\.|oauth|authorize|\/auth\b|login/i.test(u)) ?? urls.at(-1) ?? '';
    const scanUrl = (chunk: string) => {
      if (!chunk || job.cancelled || this.host.closing()) return;
      urlBuf = (urlBuf + stripVTControlCharacters(chunk)).slice(-16_384);
      const completed = [...urlBuf.matchAll(/(https:\/\/[^\s"'<>)\]]+)(?=[\s\r\n])/g)].map((m) => m[1]!);
      if (completed.length) {
        clearTimeout(urlTimer);
        urlTimer = undefined;
        emitUrl(pickAuthUrl(completed));
        return;
      }
      const trailing = /(https:\/\/[^\s"'<>)\]]+)$/.exec(urlBuf);
      if (trailing?.[1]) {
        clearTimeout(urlTimer);
        const candidate = trailing[1];
        urlTimer = setTimeout(() => emitUrl(candidate), 120);
        urlTimer.unref();
      }
    };
    proc.screen.onData(scanUrl);
    if (proc.screen.text) scanUrl(proc.screen.text);

    const timer = setTimeout(() => {
      if (this.jobs.get(accountId) !== job) return;
      job.timedOut = true;
      void proc!.cancel();
    }, this.timeoutMs);
    timer.unref();

    void proc.done
      .catch(() => ({ code: null as number | null }))
      .then(async ({ code }) => {
        clearTimeout(timer);
        clearTimeout(urlTimer);
        urlBuf = '';
        emittedUrl = '';
        this.screens.ended(accountId);
        let ok = false;
        let message = '';
        let shouldEmit = false;
        try {
          if (this.host.closing()) return;
          // Keep the job registered during the post-sign-in probe so Cancel works and no concurrent auth job starts.
          if (!job.cancelled) {
            let probeTimer: NodeJS.Timeout | undefined;
            const probeTimeout = new Promise<void>((r) => {
              probeTimer = setTimeout(() => {
                probeAc.abort();
                r();
              }, POST_AUTH_PROBE_TIMEOUT_MS);
              probeTimer.unref();
            });
            try {
              await Promise.race([this.host.probeAccount(account, { force: true, signal: probeAc.signal }), probeCancelled, probeTimeout]);
            } finally {
              clearTimeout(probeTimer);
            }
          }
          if (this.host.closing()) return;

          // Status decides, never the CLI exit code alone. A login that was there before says nothing about this sign-in:
          // then it counts if the CLI ended well or the login is another one now.
          const isNew = before.signedIn !== true || code === 0 || account.email !== before.email || account.loginExpiresAt !== before.loginExpiresAt;
          const expired = !!account.loginExpiresAt && Date.parse(account.loginExpiresAt) <= Date.parse(this.host.iso());
          if (job.cancelled) {
            ok = false;
            message = 'Sign-in cancelled.';
          } else if (job.timedOut) {
            ok = false;
            message = 'Sign-in timed out after 5 minutes.';
          } else if (account.signedIn === true && (!isNew || expired)) {
            ok = false;
            message = `Sign-in did not finish for ${account.name}. ${expired ? 'Its login has expired.' : 'The login from before is still there.'}`;
          } else if (account.signedIn === true) {
            ok = true;
            const dupes = account.email
              ? this.host
                  .allAccounts()
                  .filter(
                    (o) =>
                      o.id !== account.id &&
                      o.provider === account.provider &&
                      o.signedIn === true &&
                      o.email?.toLowerCase() === account.email!.toLowerCase() &&
                      (account.provider === 'gemini' || o.orgName === account.orgName), // one Claude login can be in several organisations
                  )
              : [];
            if (dupes.length > 0) {
              const gemini = account.provider === 'gemini';
              const next = gemini ? 'Use Sign in with another account in Settings.' : 'To use another one, sign out here, then sign in with it.';
              message = `${account.name} is signed in as ${account.email}, the same ${gemini ? 'Google account' : 'account'} as ${dupes.map((d) => d.name).join(', ')}. ${next}`;
            } else {
              message = account.email ? `Signed in to ${account.name} as ${account.email}.` : `Signed in to ${account.name}.`;
            }
          } else if (account.signedIn === false) {
            ok = false;
            message = `Sign-in did not finish for ${account.name}.`;
          } else {
            ok = false;
            message = `Could not confirm sign-in for ${account.name}. Press Rescan to check again.`;
          }
          if (account.signedIn === true && !job.cancelled) this.host.onSignedIn(account);
          const outcome = ok ? 'succeeded' : job.cancelled ? 'cancelled' : job.timedOut ? 'timed out' : 'did not finish';
          this.host.log(`${account.name}: sign-in ${outcome} (exit ${code ?? 'none'})`);
          shouldEmit = true;
        } finally {
          if (this.jobs.get(accountId) === job) this.jobs.delete(accountId);
          account.auth = null;
          this.host.emit({ type: 'account', account });
          if (shouldEmit && !this.host.closing()) {
            this.host.emit({ type: 'account_auth_done', accountId, kind: 'sign_in', ok, message });
          }
          doneResolve();
        }
      });

    return account;
  }

  async cancelAuth(accountId: Id): Promise<void> {
    const job = this.jobs.get(accountId);
    if (!job) return;
    if (job.kind !== 'signing_in') {
      const name = this.host.getAccount(accountId)?.name ?? accountId;
      throw new Error(`Cannot cancel sign-out for ${name}.`);
    }
    job.cancelled = true;
    await job.cancel();
    await job.finished;
  }

  async signOut(accountId: Id, stopRunning: boolean): Promise<Account> {
    const account = this.host.getAccount(accountId);
    if (!account) throw new Error(`No account ${accountId}`);
    const active = this.jobs.get(accountId);
    if (active) throw new Error(`${account.name} is already ${active.kind === 'signing_in' ? 'signing in' : 'signing out'}.`);
    const adapter = this.host.adapterOf(account.provider);
    if (!adapter?.signOut) throw new Error(`Sign-out is not available for ${account.name}.`);

    const running = this.host.runningChatsFor(accountId);
    if (running.length > 0 && !stopRunning) {
      throw new Error(`Cannot sign out of ${account.name} while chats are running: ${running.map((c) => c.name).join(', ')}.`);
    }

    // Remember any sibling Gemini account sharing this email so we can re-probe it after `agy logout`.
    const sharedEmailSiblings =
      account.provider === 'gemini' && account.email
        ? this.host
            .allAccounts()
            .filter((o) => o.id !== account.id && o.provider === 'gemini' && o.signedIn === true && o.email?.toLowerCase() === account.email!.toLowerCase())
        : [];

    // Mark signing_out and invalidate any older in-flight probe synchronously before any await.
    this.host.bumpProbeGen(accountId);
    account.auth = { kind: 'signing_out', startedAt: this.host.iso() };
    let doneResolve!: () => void;
    const finished = new Promise<void>((r) => (doneResolve = r));
    const job: AuthJob = {
      kind: 'signing_out',
      cancelled: false,
      timedOut: false,
      cancel: async () => {},
      finished,
    };
    this.jobs.set(accountId, job);
    this.host.emit({ type: 'account', account });
    this.host.log(`${account.name}: sign-out started`);

    let ok = false;
    let message = '';
    try {
      const toStop = this.host.runningChatsFor(accountId);
      this.host.signsOut(account, toStop);
      // Stop running chats AND abort/await any in-flight /usage or probe CLIs before logout runs.
      await Promise.all([
        ...toStop.map((c) => this.host.stopChat(c, `Signed out of ${account.name}.`)),
        this.host.abortAccountWork(accountId),
      ]);
      let logoutErr: string | null = null;
      try {
        await adapter.signOut(account, { signal: this.host.quittingSignal, timeoutMs: this.signOutTimeoutMs });
      } catch (err) {
        logoutErr = err instanceof Error ? err.message : 'Sign-out failed.';
      }
      this.host.clearAccountLimits(accountId);
      if (!this.host.closing()) {
        const probeAc = new AbortController();
        let probeTimer: NodeJS.Timeout | undefined;
        const probeTimeout = new Promise<void>((r) => {
          probeTimer = setTimeout(() => {
            probeAc.abort();
            r();
          }, POST_AUTH_PROBE_TIMEOUT_MS);
          probeTimer.unref();
        });
        try {
          await Promise.race([this.host.probeAccount(account, { force: true, signal: probeAc.signal }), probeTimeout]);
        } finally {
          clearTimeout(probeTimer);
        }
        if (sharedEmailSiblings.length > 0 && !this.host.closing()) {
          void Promise.all(sharedEmailSiblings.map((s) => this.host.probeAccount(s, { force: true }).catch(() => {})));
        }
        if (account.signedIn === false) {
          ok = true;
          message = `Signed out of ${account.name}.`;
        } else if (logoutErr) {
          ok = false;
          message = `Sign-out failed for ${account.name}: ${logoutErr}`;
        } else {
          ok = false;
          message = `Could not confirm sign-out for ${account.name}. Press Rescan to check again.`;
        }
        this.host.log(`${account.name}: sign-out ${ok ? 'succeeded' : 'failed'}`);
      }
    } finally {
      if (this.jobs.get(accountId) === job) this.jobs.delete(accountId);
      account.auth = null;
      this.host.emit({ type: 'account', account });
      doneResolve();
    }

    if (!this.host.closing()) {
      this.host.emit({ type: 'account_auth_done', accountId, kind: 'sign_out', ok, message });
    }
    return account;
  }

  removeAccount(accountId: Id): void {
    const account = this.host.getAccount(accountId);
    if (!account) throw new Error(`No account ${accountId}`);
    const active = this.jobs.get(accountId);
    if (active) {
      throw new Error(active.kind === 'signing_in' ? `${account.name} is signing in: cancel it first.` : `${account.name} is signing out.`);
    }
    const live = this.host.liveChatsFor(accountId);
    if (live.length > 0) {
      throw new Error(`Stop and remove its ${live.length} ${live.length === 1 ? 'chat' : 'chats'} first, or sign out instead.`);
    }
    this.host.removeManagedAccount(account);
    this.host.log(`${account.name}: removed from Orchestrator`);
  }

  // Triggered when a chat hits an expired/revoked OAuth error mid-turn or at start:
  // re-probes the account (coalesced) so signedIn flips to false and surfaces Sign in, keeping chats resumable.
  onAuthError(chat: Chat): void {
    if (this.host.closing()) return;
    const account = this.host.getAccount(chat.accountId);
    if (!account || this.jobs.has(account.id) || this.expiredProbes.has(account.id)) return;
    const wasSignedIn = account.signedIn !== false;
    const run = this.host
      .probeAccount(account)
      .then(() => {
        if (this.host.closing()) return;
        if (wasSignedIn && account.signedIn === false) {
          this.host.emit({
            type: 'notify',
            chatId: chat.id,
            title: `${account.name} sign-in expired`,
            body: `${account.name}'s sign-in expired. Open Settings and press Sign in; your chats can continue once you are signed in.`,
          });
        }
      })
      .finally(() => {
        this.expiredProbes.delete(account.id);
      });
    this.expiredProbes.set(account.id, run);
  }

  async shutdown(): Promise<void> {
    const active = [...this.jobs.values()];
    await Promise.all(
      active.map(async (job) => {
        job.cancelled = true;
        await job.cancel().catch(() => {});
        await Promise.race([job.finished, new Promise<void>((r) => setTimeout(r, 2_000).unref())]);
      }),
    );
  }
}
