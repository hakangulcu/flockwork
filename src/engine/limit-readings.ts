// What is known of each account's limits: what its CLI says, at the start, after a turn and on a timer, and what a refused
// turn showed. Kept over restarts. Which chats a limit holds, and what goes on when there is room, is for limits.ts: it
// hears of each reading (host.read).
import { modelResetsAt } from '../shared/models.js';
import type { Account, AccountLimits, EngineEvent, Id, IsoTime, LimitWindow, ModelLimit } from '../shared/protocol.js';
import type { Adapter, LimitsRead } from './adapters/types.js';
import { isAccountFull, isModelFull } from './handover.js';
import { Paces } from './pace.js';
import type { Store } from './store.js';

// How often a CLI with standalone limit checks (agy usage --json) is asked: every 5 min (well inside the window's
// 15-min "as of" threshold), 5 s after a turn ends (coalescing bursts), with a 15 s timeout so a slow CLI never sticks.
export const LIMITS_POLL = { intervalMs: 5 * 60_000, afterTurnMs: 5_000, timeoutMs: 15_000 };
const SAME_RESET = 15 * 60_000; // two CLI words on one reset may differ by this

export interface ReadingsHost {
  store: Pick<Store, 'putLimits' | 'deleteLimits' | 'setting' | 'putSetting'>;
  limitRetryMs: number; // how long an account counts as full when nothing says when it resets
  quitting: AbortSignal;
  now(): number;
  closing(): boolean;
  account(id: Id): Account | undefined;
  adapterOf(account: Account): Adapter | undefined;
  emit(event: EngineEvent): void;
  // An account was read. clears: it was full and has room again; models: those that have. atStart: its first reading since
  // the app started, which may be hours after its last one.
  read(accountId: Id, clears: boolean, models: ReadonlySet<string>, atStart: boolean): void;
}

export class LimitReadings {
  readonly poll: typeof LIMITS_POLL;
  readonly paces: Paces;
  private readonly reads = new Map<Id, { run: Promise<void>; stop: AbortController; gen: number }>(); // one standalone readLimits in flight per account
  private readonly gens = new Map<Id, number>(); // bumped on sign-out/remove so stale readings never write back
  private readonly timers = new Map<Id, { timer: NodeJS.Timeout; kind: 'poll' | 'turn' }>();
  private readonly asked = new Map<Id, number>(); // when a CLI last answered, or failed to
  private readonly rerun = new Set<Id>(); // a turn ended while a read was in flight
  private readonly unsupported = new Set<Id>(); // CLI cannot report limits at all; cleared on rescan
  private readonly guesses = new Set<IsoTime>(); // resets that nobody has said: until then the app counts an account as full (blockedGuess)
  private readonly atStart: Set<Id>; // accounts not probed since the app started: room they have then may be hours old

  constructor(
    private readonly limits: Map<Id, AccountLimits>, // the last known ones; only these methods change them
    accounts: Iterable<Id>,
    private readonly host: ReadingsHost,
    poll: Partial<typeof LIMITS_POLL> = {},
  ) {
    this.atStart = new Set(accounts);
    this.poll = { ...LIMITS_POLL, ...poll };
    this.paces = new Paces(host.store);
  }

  // What was stored of an account before the app started.
  load(limits: AccountLimits): void {
    this.limits.set(limits.accountId, limits);
    for (const l of [limits, ...Object.values(limits.models ?? {})]) if (l.blockedGuess && l.blockedUntil) this.guessed(l.blockedUntil);
  }

  accountFull(accountId: Id): { full: boolean; resetsAt: string | null } {
    return isAccountFull(this.limits.get(accountId), this.host.now());
  }

  modelFull(accountId: Id, model: string | null): { full: boolean; resetsAt: string | null } {
    return isModelFull(this.limits.get(accountId), model, this.host.now());
  }

  // Does a reading say so of this model, not only a refused turn?
  readsFull(accountId: Id, model: string): boolean {
    const m = this.limits.get(accountId)?.models?.[model];
    return (m?.usedPct ?? 0) >= 100 && (!m!.resetsAt || Date.parse(m!.resetsAt) > this.host.now());
  }

  // When its CLI was last asked. Only that says what is left of each model: what comes with a turn does not.
  askedAt(accountId: Id): number {
    return this.asked.get(accountId) ?? 0;
  }

  // The readings in flight.
  running(): Promise<void>[] {
    return [...this.reads.values()].map((l) => l.run);
  }

  // An account was probed: its CLI may be able to report limits now. Null: chats on it cannot run.
  probed(account: Account): { read: Promise<void>; atStart: boolean } | null {
    this.unsupported.delete(account.id);
    const atStart = this.atStart.delete(account.id);
    if (account.installed !== false && account.signedIn !== false) return { read: this.refreshLimits(account, atStart), atStart };
    this.clearLimitsTimer(account.id);
    return null;
  }

  // Turn readings are the main source for Claude: they push back the standalone poll timer.
  turnRead(account: Account, fiveHour: LimitWindow | null, weekly: LimitWindow | null): void {
    this.recordLimits(account.id, fiveHour, weekly, this.host.now(), false);
    if (this.host.adapterOf(account)?.readLimits && !this.unsupported.has(account.id)) this.armLimitsTimer(account.id, 'poll', this.poll.intervalMs);
  }

  // A turn has ended. asked: it hit a limit without a reset time, so a reading that is on its way was asked for that.
  turnOver(accountId: Id, asked: boolean): void {
    if (!(asked && this.reads.has(accountId))) this.scheduleLimitsRefresh(accountId);
  }

  // The account is signed out, gone or another one: nothing is known of its limits, and a reading that is on its way ends.
  forget(accountId: Id): void {
    void this.abort(accountId);
    this.gens.set(accountId, (this.gens.get(accountId) ?? 0) + 1);
    this.clearLimitsTimer(accountId);
    this.rerun.delete(accountId);
    this.unsupported.delete(accountId);
    this.limits.delete(accountId);
    this.paces.forget(accountId);
    this.host.store.deleteLimits(accountId);
  }

  // Ends the reading that is on its way, if there is one: its end.
  abort(accountId: Id): Promise<void> | null {
    const read = this.reads.get(accountId);
    read?.stop.abort();
    return read?.run ?? null;
  }

  shutdown(): void {
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.rerun.clear();
  }

  // readAt: when the reading began. asked: the CLI was asked for it, it did not come with a turn.
  private recordLimits(accountId: Id, fiveHour: LimitWindow | null, weekly: LimitWindow | null, readAt: number, asked: boolean, incomingModels?: Record<string, LimitWindow>, atStart = false): void {
    this.unsupported.delete(accountId);
    const prev = this.limits.get(accountId);
    const now = this.host.now();
    const prevBlocked = prev?.blockedUntil && Date.parse(prev.blockedUntil) > now ? prev.blockedUntil : null;
    const prevBlockedAt = prev?.blockedAt ?? null;
    const blockedAtMs = prevBlockedAt ? Date.parse(prevBlockedAt) : prevBlocked ? Date.parse(prev!.updatedAt) : 0;
    // A CLI may name one window only: what is known of the other one stands until that resets.
    const known = { fiveHour: fiveHour ?? this.unreset(prev?.fiveHour), weekly: weekly ?? this.unreset(prev?.weekly) };
    // A fresh reading started AFTER the rejection that shows room in both windows wins (handles early resets),
    // while an in-flight reading started before the rejection must never reopen a blocked account.
    const hasRoom = (fiveHour !== null || weekly !== null) && (!fiveHour || fiveHour.usedPct < 100) && (!weekly || weekly.usedPct < 100);
    // A reading of one window says so only where the other one is not known, and the block came from this one.
    const only = !weekly ? 'fiveHour' : !fiveHour ? 'weekly' : null;
    const saysAll = !only || (!known[only === 'weekly' ? 'fiveHour' : 'weekly'] && this.blockedBy(prev, only, known[only]));
    const clearsBlock = !!prevBlocked && hasRoom && readAt > blockedAtMs && saysAll;

    // Merge per-model limits: keep active model blocks when a reading omits models (normal turn rate_limit_event),
    // and clear a model block only on a fresh reading started AFTER that model's rejection showing usedPct < 100.
    const nextModels: Record<string, ModelLimit> = {};
    const clearedModels = new Set<string>();
    const modelKeys = new Set([...Object.keys(prev?.models ?? {}), ...Object.keys(incomingModels ?? {})]);
    for (const key of modelKeys) {
      const prevM = prev?.models?.[key];
      const incM = incomingModels?.[key];
      const prevMB = prevM?.blockedUntil && Date.parse(prevM.blockedUntil) > now ? prevM.blockedUntil : null;
      const prevMBAt = prevM?.blockedAt ?? null;
      const prevMBAtMs = prevMBAt ? Date.parse(prevMBAt) : prevMB ? Date.parse(prev!.updatedAt) : 0;
      const clearsModel = !!prevMB && !!incM && incM.usedPct < 100 && readAt > prevMBAtMs;
      if (clearsModel) clearedModels.add(key);
      if (incM) {
        const entry: ModelLimit = {
          usedPct: incM.usedPct,
          resetsAt: incM.resetsAt,
          ...(prevMB && !clearsModel ? { blockedUntil: prevMB, ...(prevMBAt ? { blockedAt: prevMBAt } : {}) } : {}),
        };
        if (incM.usedPct >= 100 && incM.resetsAt && Date.parse(incM.resetsAt) > now) {
          if (!entry.blockedUntil || Date.parse(incM.resetsAt) > Date.parse(entry.blockedUntil)) {
            entry.blockedUntil = incM.resetsAt;
            entry.blockedAt ??= this.iso();
          }
        }
        nextModels[key] = this.marked(entry);
      } else if (prevM) {
        const prevResetFuture = prevM.resetsAt && Date.parse(prevM.resetsAt) > now;
        if (prevMB || (prevM.usedPct != null && (prevM.usedPct < 100 || prevResetFuture))) {
          nextModels[key] = this.marked({
            ...(prevM.usedPct != null ? { usedPct: prevM.usedPct } : {}),
            resetsAt: prevM.resetsAt,
            ...(prevMB ? { blockedUntil: prevMB, ...(prevMBAt ? { blockedAt: prevMBAt } : {}) } : {}),
          });
        }
      }
    }

    const limits: AccountLimits = {
      accountId,
      ...known,
      updatedAt: this.iso(),
      reported: true,
      ...(prevBlocked && !clearsBlock ? { blockedUntil: prevBlocked, ...(prevBlockedAt ? { blockedAt: prevBlockedAt } : {}) } : {}),
      ...(Object.keys(nextModels).length ? { models: nextModels } : {}),
    };
    this.limits.set(accountId, limits);
    const reset = this.knownLimitReset(accountId);
    if (reset && (!limits.blockedUntil || Date.parse(reset) > Date.parse(limits.blockedUntil))) {
      limits.blockedUntil = reset;
      limits.blockedAt ??= this.iso();
    }
    this.marked(limits);
    // The pace is of what was read now: a window that only stands is no new reading.
    const pace = this.paces.read({ ...limits, fiveHour, weekly }, incomingModels ?? {}, now, asked).filter((p) => !limits.blockedUntil && !(p.model && limits.models?.[p.model]?.blockedUntil));
    if (pace.length) limits.pace = pace;
    this.host.store.putLimits(limits);
    this.host.emit({ type: 'limits', limits });
    this.host.read(accountId, clearsBlock, clearedModels, atStart);
  }

  // A window as it was last read, while it has not reset.
  private unreset(w: LimitWindow | null | undefined): LimitWindow | null {
    return w?.resetsAt && Date.parse(w.resetsAt) > this.host.now() ? w : null;
  }

  // Does the account's block come from this window, which now reads w? Then its end is the reset of that. Where its end is a
  // guess, the window has to be known since before the block. In doubt it does not, and the block lasts until its end.
  private blockedBy(prev: AccountLimits | undefined, window: 'fiveHour' | 'weekly', w: LimitWindow | null): boolean {
    if (!prev?.blockedUntil) return false;
    const was = prev[window];
    if (this.isGuess(prev.blockedUntil)) return !!was && !!prev.blockedAt && Date.parse(prev.updatedAt) <= Date.parse(prev.blockedAt);
    const end = Date.parse(prev.blockedUntil);
    return [was, w].some((x) => !!x?.resetsAt && Math.abs(Date.parse(x.resetsAt) - end) <= SAME_RESET);
  }

  // Marks an account as full until resetsAt (or now + limitRetryMs when unknown), persisted across restarts.
  recordBlocked(accountId: Id, resetsAt: string | null): void {
    const now = this.host.now();
    const until = resetsAt && Date.parse(resetsAt) > now ? resetsAt : this.guess(now);
    const prev = this.limits.get(accountId);
    const existing = prev?.blockedUntil && Date.parse(prev.blockedUntil) > now ? prev.blockedUntil : null;
    const blockedUntil = existing && Date.parse(existing) > Date.parse(until) ? existing : until;
    const blockedAt = this.iso();
    const limits: AccountLimits = this.marked(
      prev ? { ...prev, blockedUntil, blockedAt, pace: undefined } : { accountId, fiveHour: null, weekly: null, updatedAt: blockedAt, blockedUntil, blockedAt },
    );
    this.limits.set(accountId, limits);
    this.host.store.putLimits(limits);
    this.host.emit({ type: 'limits', limits });
  }

  // Marks a single model family as full on this account without marking the whole account full.
  recordModelBlocked(accountId: Id, modelKey: string, resetsAt: string | null): void {
    const now = this.host.now();
    const until = resetsAt && Date.parse(resetsAt) > now ? resetsAt : this.guess(now);
    const prev = this.limits.get(accountId);
    const prevEntry = prev?.models?.[modelKey];
    const existing = prevEntry?.blockedUntil && Date.parse(prevEntry.blockedUntil) > now ? prevEntry.blockedUntil : null;
    const blockedUntil = existing && Date.parse(existing) > Date.parse(until) ? existing : until;
    const blockedAt = this.iso();
    const entry: ModelLimit = this.marked({
      ...(prevEntry?.usedPct != null ? { usedPct: prevEntry.usedPct } : {}),
      resetsAt: resetsAt ?? prevEntry?.resetsAt ?? null,
      blockedUntil,
      blockedAt,
    });
    const models = { ...(prev?.models ?? {}), [modelKey]: entry };
    const limits: AccountLimits = prev
      ? { ...prev, models, pace: prev.pace?.filter((p) => p.model !== modelKey) }
      : { accountId, fiveHour: null, weekly: null, updatedAt: blockedAt, models };
    this.limits.set(accountId, limits);
    this.host.store.putLimits(limits);
    this.host.emit({ type: 'limits', limits });
  }

  private guess(now: number): IsoTime {
    for (const at of this.guesses) if (Date.parse(at) <= now) this.guesses.delete(at);
    const at = new Date(now + this.host.limitRetryMs).toISOString();
    this.guesses.add(at);
    return at;
  }

  // Says beside the end of a block whether it is such a guess: for the window, and for the next start of the app.
  private marked<T extends { blockedUntil?: IsoTime | null; blockedGuess?: true }>(limit: T): T {
    if (limit.blockedUntil && this.isGuess(limit.blockedUntil)) limit.blockedGuess = true;
    else delete limit.blockedGuess;
    return limit;
  }

  // It was one before the app started.
  guessed(resetsAt: IsoTime): void {
    this.guesses.add(resetsAt);
  }

  // Is this reset such a guess? No text may name it as a fact.
  isGuess(resetsAt: IsoTime): boolean {
    return this.guesses.has(resetsAt);
  }

  // The reset time of an already-known exhausted window for this account (or for one model when `model` is set),
  // as long as it is still in the future.
  knownLimitReset(accountId: Id, model?: string | null): string | null {
    const l = this.limits.get(accountId);
    if (!l) return null;
    const now = this.host.now();
    if (model) return modelResetsAt(l.models?.[model], now);
    const full = [l.fiveHour, l.weekly]
      .filter((w): w is LimitWindow & { resetsAt: string } => !!w && w.usedPct >= 100 && !!w.resetsAt && Date.parse(w.resetsAt) > now)
      .sort((a, b) => Date.parse(a.resetsAt) - Date.parse(b.resetsAt));
    return full.at(-1)?.resetsAt ?? null;
  }

  private clearLimitsTimer(accountId: Id): void {
    const pending = this.timers.get(accountId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.timers.delete(accountId);
  }

  private armLimitsTimer(accountId: Id, kind: 'poll' | 'turn', delayMs: number): void {
    this.clearLimitsTimer(accountId);
    // Turns put a poll off, but not for ever where the limits of models are known.
    if (kind === 'poll' && this.limits.get(accountId)?.models) delayMs = Math.min(delayMs, Math.max(0, this.askedAt(accountId) + delayMs - this.host.now()));
    const timer = setTimeout(() => {
      this.timers.delete(accountId);
      const current = this.host.account(accountId);
      if (current) void this.refreshLimits(current);
    }, delayMs);
    timer.unref();
    this.timers.set(accountId, { timer, kind });
  }

  // Coalesces post-turn limit refreshes for providers that do not report limits with a turn (Gemini).
  // Claude and Codex report limits with each turn; Claude's standalone /usage runs at start, before picking, on unknown-reset limits, and on the poll timer.
  private scheduleLimitsRefresh(accountId: Id): void {
    if (this.host.closing() || this.unsupported.has(accountId)) return;
    const account = this.host.account(accountId);
    if (!account || account.provider === 'claude' || account.provider === 'codex' || !this.host.adapterOf(account)?.readLimits) return;
    if (account.installed === false || account.signedIn === false) return;
    if (this.reads.has(accountId)) {
      this.rerun.add(accountId);
      return;
    }
    if (this.timers.get(accountId)?.kind === 'turn') return;
    this.armLimitsTimer(accountId, 'turn', this.poll.afterTurnMs);
  }

  // Asks an account's CLI for its limits without a chat, at most one question in flight per account.
  // A failed, slow or signed-out answer is silent and keeps the last reading with its "as of" time.
  refreshLimits(account: Account, atStart = false): Promise<void> {
    if (this.host.closing() || this.unsupported.has(account.id)) return Promise.resolve();
    const adapter = this.host.adapterOf(account);
    if (!adapter?.readLimits || account.installed === false || account.signedIn === false || account.auth?.kind === 'signing_out') return Promise.resolve();
    const running = this.reads.get(account.id);
    if (running && !running.stop.signal.aborted) return running.run; // one that was ended says nothing of the account of now
    this.clearLimitsTimer(account.id);
    const startedAt = this.host.now();
    const gen = (this.gens.get(account.id) ?? 0) + 1;
    this.gens.set(account.id, gen);
    const stop = new AbortController();
    const onQuit = () => stop.abort();
    if (this.host.quitting.aborted) stop.abort();
    else this.host.quitting.addEventListener('abort', onQuit, { once: true });

    const run = (async () => {
      let result: LimitsRead;
      try {
        result = await adapter.readLimits!(account, { signal: stop.signal, timeoutMs: this.poll.timeoutMs });
      } catch {
        return;
      }
      if (
        this.host.closing() ||
        stop.signal.aborted ||
        this.gens.get(account.id) !== gen ||
        !this.host.account(account.id) ||
        account.auth?.kind === 'signing_out' ||
        account.signedIn === false
      ) {
        return;
      }
      if (result === 'unsupported') {
        this.unsupported.add(account.id);
        if (!this.limits.has(account.id)) {
          const limits: AccountLimits = { accountId: account.id, fiveHour: null, weekly: null, updatedAt: this.iso(), reported: false };
          this.limits.set(account.id, limits);
          this.host.emit({ type: 'limits', limits });
        }
        return;
      }
      if (!result || (!result.fiveHour && !result.weekly)) return;
      this.recordLimits(account.id, result.fiveHour, result.weekly, startedAt, true, result.models, atStart);
    })().finally(() => {
      this.asked.set(account.id, this.host.now());
      this.host.quitting.removeEventListener('abort', onQuit);
      if (this.reads.get(account.id)?.gen === gen) this.reads.delete(account.id);
      if (this.host.closing() || stop.signal.aborted || this.gens.get(account.id) !== gen || this.unsupported.has(account.id)) return;
      const current = this.host.account(account.id);
      if (!current || current.installed === false || current.signedIn === false || current.auth?.kind === 'signing_out') return;
      if (this.rerun.delete(account.id)) this.armLimitsTimer(account.id, 'turn', this.poll.afterTurnMs);
      else this.armLimitsTimer(account.id, 'poll', this.poll.intervalMs);
    });
    this.reads.set(account.id, { run, stop, gen });
    return run;
  }

  // The time of this model's limit on the account is over, or a turn on it worked before that. False: it had none.
  clearModel(accountId: Id, model: string): boolean {
    const prev = this.limits.get(accountId);
    if (!prev?.models?.[model]) return false;
    this.putModels(prev, Object.entries(prev.models).filter(([key]) => key !== model));
    return true;
  }

  // Prune expired per-model blocks on this account so snapshots reflect the reset cleanly.
  dropExpired(accountId: Id): void {
    const prev = this.limits.get(accountId);
    if (!prev?.models) return;
    const kept = Object.entries(prev.models).filter(([key, m]) => this.modelFull(accountId, key).full || !m.blockedUntil);
    if (kept.length < Object.keys(prev.models).length) this.putModels(prev, kept);
  }

  private putModels(prev: AccountLimits, models: [string, ModelLimit][]): void {
    const limits: AccountLimits = { ...prev, models: Object.fromEntries(models) };
    if (!models.length) delete limits.models;
    this.limits.set(prev.accountId, limits);
    this.host.store.putLimits(limits);
    this.host.emit({ type: 'limits', limits });
  }

  private iso(): IsoTime {
    return new Date(this.host.now()).toISOString();
  }
}
