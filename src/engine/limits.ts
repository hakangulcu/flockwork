// A chat whose account, or its model there, is full: is it, where may the chat go, what holds it, when is it tried again, what
// goes on by itself, and what a message that cannot go in is told. The engine asks this and tells it what happened; the move
// itself, with the session, is its own (moveChatAccount). This starts paid turns by itself: read the table and the Brake in
// limit-state.ts first.
//
// Two things let work go on by itself: the user's rule "When an account is used up, its chats", and Night mode. Only the rule
// lets a chat move (handoverEnabled). Night mode has what waits go on where it is, on its own account (goesOn), in the same way and
// under the same Brake.
//
// Each chat has one LimitState. `to` is the one place that changes it, and writes one line in the log.
import { appError } from '../shared/clean.js';
import type { Account, AccountLimits, Chat, Id } from '../shared/protocol.js';
import { onlyAnswers } from '../shared/ranks.js';
import type { Adapter } from './adapters/types.js';
import type { AskRec, Delivery, Runtime, TurnFor } from './engine.js';
import { claudeModelKey, earliestReset, handoverTakers, modelLimitLabel, pickHandoverAccount, type PickHandoverInput } from './handover.js';
import type { LimitReadings } from './limit-readings.js';
import { Brake, changed, errandOf, inWords, NONE, partsOf, type HeldTurn, type Hit, type LimitState, type Look, type Move, type Wait } from './limit-state.js';
import { noManager } from './ranks.js';
import { accountRefusal, type MergedRules } from './rules.js';
import { isText, listOf, saved } from './saved.js';
import { dayClock } from './times.js';
import type { Store } from './store.js';

// Work that waited at a limit and goes on by itself. `to`: on which account; null when that failed.
interface GoesOn {
  chat: Chat;
  what: string;
  model: string | null;
  to: Promise<Account | null>;
}

// Work that waits at a limit whose time is over, and starts nothing: the user has to write.
type WaitsOn = Omit<GoesOn, 'to'> & { account: string };

// Why a chat takes no message now. full: a limit alone is in the way, and a tell can wait for its end (keepTell).
export interface Refusal {
  why: string;
  full: boolean;
}

interface Turn {
  given: readonly Id[]; // the messages it began with
  cut: boolean; // a cut one waited then
}

interface ChatAtLimit {
  state: LimitState;
  turn: Turn; // the last one
  hit: Hit | null; // belongs to the running turn, whatever state the chat was in when it began
  waiters: (() => void)[]; // messages that wait for the end of a move (moveSettled)
  goingOn: boolean; // a move that then starts what waits in it is under way, also after a stop, until its look has ended
  told: boolean; // the user knows of a limit that the app cannot say the end of: the tries that hit it again are no news
  heard: string | null; // the last limit that the user has heard of (limitKey): the same one is no news either
  cutWaits: boolean; // the app told it to go on with a turn that a limit cut, and it has not yet
  // At this limit, by the readings, what the user writes is tried here all the same. open: and goes in at once, as the last try
  // was not refused. The user reads that once for each limit.
  userTry: { until: number; model: string | null; open: boolean } | null;
  brake: Brake;
}

export interface LimitsHost {
  store: Store;
  limitRetryMs: number; // how often a chat at a limit without a reset time may try again
  chats: ReadonlyMap<Id, Chat>; // the chats in the app
  accounts: ReadonlyMap<Id, Account>;
  limits: ReadonlyMap<Id, AccountLimits>;
  readings: LimitReadings;
  now(): number;
  closing(): boolean;
  runtime(chatId: Id): Runtime;
  accountOf(chat: Chat): Account; // throws when it is gone
  adapterOf(account: Account): Adapter | undefined;
  rulesFor(chat: Chat): MergedRules;
  night(): boolean; // Night mode is on
  doneText(chat: Chat, readers?: Iterable<Chat>): string | null; // why it gets no turn any more; readers: the chats that may read it
  heldByMerge(chat: Chat): boolean;
  atWork(r: Runtime): boolean;
  manages(chat: Chat): boolean;
  cannotRun(account: Account): string | null;
  separate(accountId: Id): boolean;
  canMove(from: Id, to: Id): boolean; // no wall between the two accounts
  companyForbids(from: Id, to: Id): string | null; // why, where nothing but the company's rules stands between them
  assertMayWrite(by: Chat, chat: Chat): void;
  who(chatId: Id): string; // for the log
  log(line: string): void;
  saveChat(chat: Chat): void;
  notify(chat: Chat, title: string, body: string): void;
  note(chat: Chat, text: string): void;
  clearPermissions(r: Runtime, why: string): void;
  betweenTurns(chat: Chat, r: Runtime): void;
  restore(chat: Chat): void; // what it has not read goes in front of its next turn
  waiting(chatId: Id): Delivery[];
  queued(messageId: Id | null): void; // it is not read yet after all
  run(chat: Chat): void; // its next turn, in its CLI or a new one
  failAsk(rec: AskRec, reason: string): void;
  failPending(chatId: Id, reason: string): void;
  move(chat: Chat, to: Account, opts: { limitModel: string | null; quiet?: boolean }): Promise<unknown>;
  within(readings: Promise<unknown>): Promise<unknown>; // not longer than a reading may take
}

export class AtLimit {
  private readonly all = new Map<Id, ChatAtLimit>();
  private readonly cutChats: Set<Id>; // chats held at a limit in the middle of a turn, kept for the next start
  // Messages of turns that were interrupted or stopped, kept for the next start. They go in front of the chat's next turn, but
  // start none and are not named as waiting, until a turn takes them up again.
  private readonly ended: Set<Id>;
  private readonly dropped = new Map<Id, { cut: boolean; who: string; turn: Turn }>(); // the start of the app took them off their limit (drop)

  constructor(private readonly host: LimitsHost) {
    this.cutChats = new Set(listOf(saved(host.store, 'limitCuts'), isText));
    this.ended = new Set(listOf(saved(host.store, 'limitEnded'), isText));
  }

  private of(chatId: Id): ChatAtLimit {
    let c = this.all.get(chatId);
    if (!c) {
      const brake = new Brake(this.host.limitRetryMs, () => this.host.now());
      this.all.set(chatId, (c = { state: NONE, turn: { given: [], cut: false }, hit: null, waiters: [], goingOn: false, told: false, heard: null, cutWaits: false, userTry: null, brake }));
    }
    return c;
  }

  private to(chatId: Id, state: LimitState): void {
    const c = this.of(chatId);
    const [was, is] = [partsOf(c.state).wait, partsOf(state).wait];
    const [before, after] = [inWords(c.state), inWords(state)];
    c.state = state;
    if (was && was.timer !== is?.timer) clearTimeout(was.timer);
    if (was !== is) this.keepCut(chatId, !!is?.cut);
    if (before !== after) this.host.log(`limits: ${this.host.who(chatId)}: ${before} -> ${after}`);
  }

  private change(chatId: Id, part: Parameters<typeof changed>[1]): void {
    this.to(chatId, changed(this.of(chatId).state, part));
  }

  private wait(chatId: Id): Wait | null {
    return partsOf(this.of(chatId).state).wait;
  }

  private look(chatId: Id): Look | null {
    return partsOf(this.of(chatId).state).errand?.look ?? null;
  }

  // The turn that a limit cut, while the app looks for an account for it or moves it.
  cutTurn(chatId: Id): HeldTurn | null {
    return partsOf(this.of(chatId).state).errand?.cut ?? null;
  }

  private keepCut(chatId: Id, cut: boolean): void {
    if (this.cutChats.has(chatId) === cut) return;
    if (cut) this.cutChats.add(chatId);
    else this.cutChats.delete(chatId);
    this.host.store.putSetting('limitCuts', JSON.stringify([...this.cutChats]));
  }

  private endWork(messageIds: readonly Id[]): void {
    for (const id of messageIds) this.ended.add(id);
    for (const id of this.ended) if (this.host.store.getMessage(id)?.status !== 'queued') this.ended.delete(id); // it was read
    this.host.store.putSetting('limitEnded', JSON.stringify([...this.ended]));
  }

  // A turn has these messages, or the user gives them to a chat once more.
  givenAgain(messageIds: readonly (Id | null)[]): void {
    const any = messageIds.filter((id) => id && this.ended.delete(id)).length > 0;
    if (any) this.host.store.putSetting('limitEnded', JSON.stringify([...this.ended]));
  }

  private who(chat: Chat): string {
    return this.host.who(chat.id);
  }

  private accountName(chat: Chat, unknown: string): string {
    return this.host.accounts.get(chat.accountId)?.name ?? unknown;
  }

  /* ---------- what the engine asks ---------- */

  isMoving(chatId: Id): boolean {
    return this.of(chatId).state.kind === 'moving';
  }

  // No CLI starts and no turn begins: the end of a move starts what waits, a cut turn first.
  holdsStart(chatId: Id): boolean {
    return this.isMoving(chatId) || !!this.cutTurn(chatId);
  }

  // Does it have a limit, also while the app looks for an account for it?
  isAtLimit(chatId: Id): boolean {
    return !!this.wait(chatId);
  }

  // The same by the clock: not one whose time has passed.
  isLimited(chat: Chat): boolean {
    const wait = this.wait(chat.id);
    return chat.state === 'account_limit' || (!!wait && wait.until > this.host.now());
  }

  // Is a move to another account under way that a message must wait for? Also while the app still looks for an account for
  // a cut turn. Not a lazy move: who comes during one shares it (tryLazyHandover).
  inMove(chatId: Id): boolean {
    return !this.host.closing() && (!!this.cutTurn(chatId) || (this.isMoving(chatId) && !this.look(chatId)));
  }

  /* ---------- what the engine tells ---------- */

  // The app starts.
  load(chat: Chat): void {
    const { limitResetsAt: resetsAt, limitModel = null } = chat;
    if (!resetsAt) return;
    if (chat.limitGuess) this.host.readings.guessed(resetsAt);
    this.of(chat.id).heard = this.limitKey(chat, resetsAt, limitModel);
    this.holdAtLimit(chat, resetsAt, this.cutChats.has(chat.id), limitModel, { missed: Date.parse(resetsAt) <= this.host.now() });
  }

  // The same, for a chat at a limit without a reset time. That is not kept: the next turn finds out again. What waits in the
  // chat starts nothing, and the user hears so, once: it is stored as at no limit from here on.
  drop(chat: Chat): void {
    if (!this.dropped.size) setTimeout(() => this.tellDropped(), 1_000).unref(); // all of them are loaded by then
    this.dropped.set(chat.id, { cut: this.cutChats.has(chat.id), who: this.whatIsFull(chat, chat.limitModel ?? null), turn: this.of(chat.id).turn });
    this.keepCut(chat.id, false);
  }

  // It has no turn, and none is about to begin: also where its CLI was started again at the limit, by a new setting or the user.
  private rests(chat: Chat): boolean {
    const r = this.host.runtime(chat.id);
    return chat.state === 'account_limit' || (['idle', 'finished_unread', 'starting'].includes(chat.state) && !r.inTurn && r.queue.every((d) => d.restored));
  }

  // The same, no turn began since that one, and the user's word would start one.
  private restsSince(chat: Chat, turn: Turn): boolean {
    return this.rests(chat) && this.of(chat.id).turn === turn && !chat.openElsewhere && !this.host.doneText(chat);
  }

  private tellDropped(): void {
    const waits = new Map<string, Chat[]>();
    for (const [id, { cut, who, turn }] of this.dropped) {
      const chat = this.host.chats.get(id);
      if (chat && this.restsSince(chat, turn) && (cut || this.hasWork(null, this.host.runtime(id)))) waits.set(who, [...(waits.get(who) ?? []), chat]);
    }
    this.dropped.clear();
    if (!this.host.closing()) for (const [who, chats] of waits) this.tellNoReset(who, chats);
  }

  closes(chatId: Id): void {
    clearTimeout(this.wait(chatId)?.timer); // it would write to a store that is closed by then
    this.moveOver(chatId);
  }

  forget(chatId: Id): void {
    this.all.delete(chatId);
  }

  // Does it stand at a limit, also when its CLI was started again there?
  stands(chatId: Id): boolean {
    return !!this.wait(chatId);
  }

  // Its CLI says that the account, or one model on it, is full.
  hit(chat: Chat, r: Runtime, event: { resetsAt: string | null; model?: string | null }): void {
    const c = this.of(chat.id);
    const { readings } = this.host;
    const model = event.model ?? null;
    if (c.userTry) c.userTry.open = false;
    const resetsAt = event.resetsAt ?? readings.knownLimitReset(chat.accountId, model);
    if (c.brake.refused(chat.accountId, resetsAt)) this.isNews(c);
    if (model) readings.recordModelBlocked(chat.accountId, model, resetsAt);
    else readings.recordBlocked(chat.accountId, resetsAt);
    if (!resetsAt) {
      const account = this.host.accounts.get(chat.accountId);
      if (account) void readings.refreshLimits(account);
    }
    const cut = (r.inTurn && !r.given && !r.interrupting) || !!this.cutTurn(chat.id)?.cut; // an interrupted turn does not go on; one that was cut before it still does
    const goesOn = !r.stopping && !r.interrupting && chat.state !== 'stopped' && !chat.openElsewhere && !this.host.doneText(chat) && this.goesOn(chat);
    if (goesOn && this.host.heldByMerge(chat)) {
      this.host.failPending(chat.id, this.waitForMerge(chat, r, { resetsAt, model, cut }));
    } else if (r.inTurn && goesOn) {
      // Hold waiters until turn_end so the chat can move, or wait for room here, without prematurely failing asks.
      c.hit = { resetsAt, model, cut: !r.given, given: r.given ? [...r.given] : null };
    } else {
      // Nothing goes on by itself (or it is not eligible): everything waiting on this chat is answered now, not when the limit resets.
      this.setLimit(chat, r, resetsAt, cut, undefined, model);
      this.host.failPending(chat.id, this.atLimitText(chat, { resetsAt, model }));
      this.limitText(chat); // the reset that it names may have passed already: what waits is named then
    }
  }

  // The turn that ends now, was it a limit that cut it (turn_end.cut)?
  cutsTurn(chat: Chat): boolean {
    return !!this.of(chat.id).hit || chat.state === 'account_limit';
  }

  // The turn has ended, or its CLI: did it hit a limit that has the chat move (turnCut)?
  takeHit(chatId: Id): Hit | null {
    const c = this.of(chatId);
    const { hit } = c;
    c.hit = null;
    return hit;
  }

  // A turn begins with these messages.
  turnBegins(chatId: Id, given: readonly Id[]): void {
    this.of(chatId).turn = { given, cut: !!this.wait(chatId)?.cut };
    this.givenAgain(given);
  }

  // Its master ends the running turn for good: whatever limit it hit or still hits, it does not go on. What else waits does.
  interrupted(chatId: Id): void {
    const c = this.of(chatId);
    c.hit = null;
    if (!this.cutTurn(chatId)) c.cutWaits = false; // it was this turn that went on with a cut one
    this.endWork([...c.turn.given, ...(this.host.runtime(chatId).given ?? [])]);
    this.endCut(chatId, c.turn.cut);
  }

  private endCut(chatId: Id, cut = false): void {
    const wait = this.wait(chatId);
    if (wait && wait.cut !== cut) this.change(chatId, { wait: { ...wait, cut } });
  }

  // Such a turn is over: all that waits on it waits for the chat to go on elsewhere.
  turnCut(chat: Chat, r: Runtime, hit: Hit): void {
    const activeJobs = r.jobs.filter((j) => j.active);
    for (const j of activeJobs) j.active = false;
    let held: HeldTurn = {
      ...hit,
      turnWaiters: r.turnWaiters.splice(0),
      questions: r.questions.splice(0),
      during: r.during.splice(0),
      sentNow: r.sentNow.splice(0),
      activeJobs,
      turnFor: r.turnFor,
      fromAccountName: this.host.accountOf(chat).name,
    };
    r.given = null;
    // The user wrote on its screen during the look for a turn that was cut before: from here on the two are one.
    const before = this.cutTurn(chat.id);
    if (before) {
      if (!before.given !== !held.given) this.of(chat.id).cutWaits = true; // one of them had begun its work, and goes on with it
      held = before.joined = bothCut(before, held);
    }
    this.change(chat.id, { errand: errandOf(held, this.look(chat.id)) });
    this.host.saveChat(chat);
    r.turnEnded?.();
    void this.handoverAfterCut(chat, held).catch((err: unknown) => this.handoverBroke(chat, held, err));
  }

  // Any other turn has ended. worked: without an error. Does the chat stand at a limit now?
  turnEnded(chat: Chat, worked: boolean): boolean {
    const limited = this.limitText(chat) !== null;
    if (!limited) this.isNews(this.of(chat.id));
    if (worked && !limited && !this.of(chat.id).userTry?.open) {
      // A successful turn with this model ends its model-only limit on this account that a refusal has set. Not the user's try,
      // nor where a reading says 100 %: such a turn may have run on paid extra usage, which starts no other chat.
      const model = this.chatModelKey(chat);
      const { readings } = this.host;
      if (model && readings.modelFull(chat.accountId, model).full && !readings.readsFull(chat.accountId, model)) this.clearModelBlocked(chat.accountId, model);
    }
    this.host.readings.turnOver(chat.accountId, limited && !chat.limitResetsAt);
    return limited;
  }

  // The chat's model went on after what it was given.
  worked(chatId: Id): void {
    const c = this.of(chatId);
    c.brake.worked();
    c.cutWaits = false;
    if (!this.wait(chatId)) c.heard = null; // a limit that cuts this work is news, also the same one as before
  }

  // The user wrote to it, moved it or changed its model: what limits did to it before counts no more.
  freshTry(chatId: Id): void {
    const c = this.of(chatId);
    c.brake.fresh();
    if (!this.cutTurn(chatId)) c.cutWaits = false; // else it goes on where that turn does
  }

  // Neither its turn nor what waits in it starts by itself any more.
  stopped(chatId: Id): void {
    const c = this.of(chatId);
    c.hit = null;
    c.cutWaits = false;
    if (c.userTry) c.userTry.open = false;
    this.endWork(this.host.store.queuedTo(chatId).map((m) => m.id));
    this.endCut(chatId);
    const { errand, wait } = partsOf(c.state);
    // It does not move any more: a later message begins its own look.
    this.change(chatId, { errand: errandOf(errand?.cut ?? null, null), wait: wait?.afterMerge ? { ...wait, afterMerge: false } : wait });
  }

  moveBegins(chatId: Id, why: Move['why'], to: Account): void {
    this.change(chatId, { move: { why, to } });
  }

  // It is on another account now, and at no limit there. Part of the store's transaction that moves it.
  moved(chat: Chat): void {
    this.of(chat.id).userTry = null;
    if (this.wait(chat.id)) this.change(chat.id, { wait: null });
    this.isNews(this.of(chat.id));
    this.setReset(chat, null);
    chat.limitModel = null;
  }

  // The move is over, on whatever account. When the user moved it while the app looked for an account for its cut turn, that
  // goes on there: their choice ends the look. So does a tell that waited in it, where the rules let work go on by itself.
  moveEnds(chatId: Id): void {
    const { move, errand } = partsOf(this.of(chatId).state);
    const chat = this.host.chats.get(chatId);
    this.change(chatId, { move: null });
    if (move?.why === 'limit') return this.moveOver(chatId);
    if (errand?.cut && move?.why === 'user' && chat?.accountId === move.to.id && !this.host.closing()) {
      try {
        this.goOnWith(chat, errand.cut, move);
      } catch (err) {
        this.handoverBroke(chat, errand.cut, err);
      }
    } else if (move?.why === 'user' && chat?.accountId === move.to.id && this.tellGoesIn(chat)) this.host.run(chat);
    this.wake(chatId);
  }

  // Nothing more comes of its cut turn: who waits on it.
  dropCut(chatId: Id, reason: string): AskRec[] {
    const held = this.cutTurn(chatId);
    if (!held) return [];
    held.failed = reason;
    this.change(chatId, { errand: errandOf(null, this.look(chatId)) });
    const r = this.host.runtime(chatId);
    r.jobs = r.jobs.filter((j) => !held.activeJobs.includes(j));
    return [...held.turnWaiters, ...held.questions, ...held.during.map((x) => x.rec), ...held.activeJobs.flatMap((j) => j.askers)];
  }

  // Lets go who waits for the end of a move, if none is under way any more.
  moveOver(chatId: Id): void {
    if (!this.inMove(chatId)) this.wake(chatId);
  }

  private wake(chatId: Id): void {
    for (const goOn of this.of(chatId).waiters.splice(0)) goOn();
  }

  private woken(chatId: Id): Promise<void> {
    return new Promise((goOn) => this.of(chatId).waiters.push(goOn));
  }

  // The end of a move that the user began while the app looked for an account.
  private async theirMove(chatId: Id): Promise<void> {
    while (this.isMoving(chatId) && !this.host.closing()) await this.woken(chatId);
  }

  // Waits until the chat is in no such move. Returns why a cut turn did not move, or null.
  async moveSettled(chat: Chat): Promise<string | null> {
    let held: HeldTurn | null = null;
    while (this.inMove(chat.id)) {
      held = this.cutTurn(chat.id);
      await this.woken(chat.id);
    }
    while (held?.joined) held = held.joined;
    return held?.failed ?? null;
  }

  /* ---------- at the limit ---------- */

  // `until`: when its time is over, if that is not the reset.
  private holdAtLimit(chat: Chat, resetsAt: string | null, cut: boolean, model: string | null = null, { until, missed = false }: { until?: number; missed?: boolean } = {}): void {
    const c = this.of(chat.id);
    const now = this.host.now();
    const reset = resetsAt ? Date.parse(resetsAt) : null;
    until ??= reset ?? now + this.host.limitRetryMs;
    const timer = setTimeout(() => this.limitOver(chat), Math.min(Math.max(until - now, 0) + (until === reset ? 1_000 : 0), 2 ** 31 - 1));
    timer.unref();
    this.change(chat.id, { wait: { resetsAt, until, cut: cut || c.cutWaits, model, missed, afterMerge: !!this.wait(chat.id)?.afterMerge, timer } });
    if (reset === null || reset > now || until <= now || chat.limitResetsAt !== resetsAt) return;
    this.setReset(chat, null); // it waits on though that time has passed: its card does not name it any more
    this.host.saveChat(chat);
  }

  // What the window shows as the end of its limit, or as the app's next try where nobody has said the end.
  private setReset(chat: Chat, resetsAt: string | null): void {
    chat.limitResetsAt = resetsAt;
    if (resetsAt && this.host.readings.isGuess(resetsAt)) chat.limitGuess = true;
    else delete chat.limitGuess;
  }

  private setLimit(chat: Chat, r: Runtime, resetsAt: string | null, cut: boolean, body?: string, model: string | null = null, until?: number): void {
    this.holdAtLimit(chat, resetsAt, cut, model, { until });
    this.host.clearPermissions(r, model ? `${modelLimitLabel(model)} hit its limit` : 'Your account hit its limit');
    chat.state = 'account_limit';
    chat.waitingFor = null;
    this.setReset(chat, resetsAt);
    chat.limitModel = model;
    this.host.saveChat(chat);
    const c = this.of(chat.id);
    const limit = this.limitKey(chat, resetsAt, model);
    if (c.told || c.heard === limit) return;
    c.told = !resetsAt;
    c.heard = limit;
    const account = this.accountName(chat, 'Its account');
    const named = this.named(resetsAt);
    const when = named ? clock(Date.parse(named)) : null;
    if (model) {
      const label = modelLimitLabel(model);
      this.host.log(`${this.who(chat)} hit the ${label} limit on ${account}, ${when ? `until ${when}` : 'it does not say until when'}`);
      this.host.notify(
        chat,
        `${chat.name} hit the ${label} limit`,
        body ?? `${label} on ${account} is at its limit${when ? ` until ${when}` : ''}.${this.handoverEnabled(chat) || !this.goesOn(chat) ? ' Switch to another model or account to continue.' : ''}`,
      );
      return;
    }
    this.host.log(`${this.who(chat)} is at its account's limit, ${when ? `until ${when}` : 'it does not say until when'}`);
    this.host.notify(chat, `${chat.name} hit the account limit`, body ?? `${account} is at its limit${when ? ` until ${when}` : ''}.`);
  }

  private limitKey(chat: Chat, resetsAt: string | null, model: string | null): string {
    return [chat.accountId, model, this.named(resetsAt)].join();
  }

  // From here on the user hears of a limit of this chat again, also of the same one.
  private isNews(c: ChatAtLimit): void {
    c.told = false;
    c.heard = null;
  }

  // The reset time as a text may name it: not one that has passed, nor one that nobody but the app has said.
  private named(resetsAt: string | null): string | null {
    return resetsAt && Date.parse(resetsAt) > this.host.now() && !this.host.readings.isGuess(resetsAt) ? resetsAt : null;
  }

  clearLimit(chat: Chat, r: Runtime): void {
    if (!this.wait(chat.id) && !chat.limitModel && !chat.limitResetsAt) return;
    this.change(chat.id, { wait: null });
    this.setReset(chat, null);
    chat.limitModel = null;
    if (chat.state === 'account_limit') {
      chat.state = r.inTurn ? 'working' : 'idle';
      this.host.saveChat(chat);
      if (!r.inTurn) this.host.betweenTurns(chat, r);
    } else {
      this.host.saveChat(chat);
    }
  }

  // A merge holds the coder where it is: it moves when that is over (mergeOver). Returns what is said of it.
  private waitForMerge(chat: Chat, r: Runtime, { resetsAt, model, cut }: { resetsAt: string | null; model: string | null; cut: boolean }): string {
    if (!this.handoverEnabled(chat)) {
      this.setLimit(chat, r, resetsAt, cut, undefined, model);
      this.moveAfterMerge(chat);
      return this.atLimitText(chat, { resetsAt, model });
    }
    const why = `The branch is being merged: "${chat.name}" waits to move until the merge is done.`;
    this.setLimit(chat, r, resetsAt, cut, why, model);
    this.moveAfterMerge(chat);
    this.host.note(chat, 'The branch is being merged; waiting to move to another account until the merge is done.');
    return why;
  }

  private moveAfterMerge(chat: Chat): void {
    const wait = this.wait(chat.id);
    if (wait && !wait.afterMerge) this.change(chat.id, { wait: { ...wait, afterMerge: true } });
  }

  // The merge of the coder's task has ended. False: it did not wait for that at a limit.
  mergeOver(chat: Chat, r: Runtime): boolean {
    const wait = this.wait(chat.id);
    if (!wait?.afterMerge) return false;
    this.change(chat.id, { wait: { ...wait, afterMerge: false } });
    if (chat.state === 'account_limit' && !r.stopping && !this.host.closing() && this.goesOn(chat)) {
      this.roomAgain();
      // Nothing waits in it, or no account has room by what is known: this looks again.
      if (this.handoverEnabled(chat) && !this.of(chat.id).brake.holds()) void this.lazyHandoverAndRun(chat, this.goesOnAlone(chat, r));
    }
    return true;
  }

  /* ---------- room again ---------- */

  // An account was read (LimitReadings): who waited for its room, or for the time of its reset.
  read(accountId: Id, clears: boolean, models: ReadonlySet<string>, atStart: boolean): void {
    const held = (chat: Chat) => chat.accountId === accountId && chat.state === 'account_limit';
    const waits: WaitsOn[] = [];
    for (const frees of [(m?: string | null) => !m && clears, (m?: string | null) => !!m && models.has(m)]) {
      for (const chat of this.host.chats.values()) {
        if (!held(chat) || !frees(chat.limitModel)) continue;
        if (!this.wait(chat.id)?.missed && !this.goesOnAlone(chat, this.host.runtime(chat.id))) this.lift(chat, waits); // limitOver and roomAgain see to those
      }
    }
    void this.tellRoom([], waits);
    // Fill missing reset times for chats waiting on this account or on one of its models.
    for (const chat of this.host.chats.values()) {
      if (!held(chat) || chat.limitResetsAt) continue;
      const fill = this.host.readings.knownLimitReset(accountId, chat.limitModel);
      if (!fill) continue;
      this.holdAtLimit(chat, fill, !!this.wait(chat.id)?.cut, chat.limitModel ?? null);
      Object.assign(this.of(chat.id), { told: false, heard: this.limitKey(chat, fill, chat.limitModel ?? null) }); // the card names it now
      this.setReset(chat, fill);
      this.host.saveChat(chat);
    }
    this.roomAgain(atStart);
  }

  // Clears a single model's block on this account (e.g. after a turn with that model succeeded early) and frees chats waiting on it.
  // Not while work waits for that model that would go on by itself: only the reset or a reading says that it has room for that.
  private clearModelBlocked(accountId: Id, model: string): void {
    if ([...this.host.chats.values()].some((c) => this.wait(c.id)?.model === model && this.goesOnAlone(c, this.host.runtime(c.id)))) return;
    if (!this.host.readings.clearModel(accountId, model)) return;
    const waits: WaitsOn[] = [];
    for (const chat of this.host.chats.values()) {
      if (chat.accountId !== accountId || chat.state !== 'account_limit' || chat.limitModel !== model) continue;
      if (!this.goesOnAlone(chat, this.host.runtime(chat.id))) this.lift(chat, waits);
    }
    void this.tellRoom([], waits);
    this.roomAgain();
  }

  // An account was signed in, and read: wakes chats stuck at account_limit ("no allowed account has limit left") once it has room.
  accountBack(account: Account, atStart: boolean): void {
    const { host } = this;
    if (host.closing() || host.accounts.get(account.id) !== account) return;
    if (host.cannotRun(account) || host.readings.accountFull(account.id).full) return;
    this.roomAgain(atStart);
    const waits: WaitsOn[] = [];
    for (const chat of host.chats.values()) {
      if (chat.state !== 'account_limit' || host.doneText(chat) || host.heldByMerge(chat)) continue;
      const r = host.runtime(chat.id);
      if (this.holdsStart(chat.id) || r.stopping || host.atWork(r) || r.interrupting) continue;
      if (this.wait(chat.id)?.missed || this.goesOnAlone(chat, r)) continue; // limitOver and roomAgain see to those
      if (chat.accountId === account.id) {
        if (!chat.limitModel || !host.readings.modelFull(account.id, chat.limitModel).full) this.lift(chat, waits);
        continue;
      }
      const rules = host.rulesFor(chat);
      if (!rules.handover || rules.handover.mode === 'off' || !rules.handover.accounts.includes(account.id)) continue;
      if (accountRefusal(rules, account)) continue;
      this.of(chat.id).brake.tried.delete(account.id);
      void this.lazyHandoverAndRun(chat);
    }
    void this.tellRoom([], waits);
  }

  // Takes a chat off its limit where the rules do not let the app go on with what waits in it: `waits` tells the user. Not
  // while something else is full for it here, and no other account has room.
  private lift(chat: Chat, waits: WaitsOn[]): void {
    const r = this.host.runtime(chat.id);
    const wait = this.wait(chat.id);
    const room = wait && this.handoverEnabled(chat) ? this.roomFor(chat, wait.model) : null;
    const still = room ? null : this.fullHere(chat);
    if (wait && still) {
      // That limit is over, but another one there is not: it waits on for that.
      this.holdAtLimit(chat, still.resetsAt, wait.cut, still.model);
      this.setReset(chat, still.resetsAt);
      chat.limitModel = still.model;
      return this.host.saveChat(chat);
    }
    if (wait && this.rests(chat) && this.hasWork(wait, r)) {
      waits.push({ chat, what: this.waitsIn(chat, r), model: wait.model, account: room?.name ?? this.accountName(chat, 'The account') });
    }
    this.isNews(this.of(chat.id));
    this.clearLimit(chat, r);
  }

  // The user signs this account out, which stops these chats. What waited in them does not go on, and is not done.
  signsOut(account: Account, stopped: Chat[]): void {
    const waits = stopped.filter((c) => c.state === 'account_limit' && this.hasWork(this.wait(c.id), this.host.runtime(c.id)));
    if (!waits.length) return;
    const them = waits.length > 1 ? 'them' : 'it';
    this.host.notify(
      waits[0]!,
      `Signing out of ${account.name} stopped ${waits.length} chat${waits.length > 1 ? 's' : ''} with work waiting`,
      `Not done yet: ${waits.map((c) => this.waitsIn(c, this.host.runtime(c.id))).join(', ')}. Sign in to ${account.name} again or move ${them} to another account, then write to ${them} to go on.`,
    );
  }

  // The app goes on with what waits in this chat at its limit (goesOn), and nothing but the limit is in the way.
  goesOnAlone(chat: Chat, r: Runtime): boolean {
    const wait = this.wait(chat.id);
    if (chat.state !== 'account_limit' || !wait || wait.missed || !this.hasWork(wait, r)) return false;
    return !r.stopping && !chat.openElsewhere && !r.needsPermission && !r.userQuestions.size && !this.host.doneText(chat) && this.goesOn(chat);
  }

  private hasWork(wait: Wait | null, r: Runtime): boolean {
    return !!wait?.cut || r.queue.some(this.isWork);
  }

  private readonly isWork = (d: Delivery): boolean => !d.shell && !d.quiet && !(d.messageId && this.ended.has(d.messageId));

  // Where the work that waits in this chat could go on now: on its own account if that has room, else on the one the rules
  // pick. After a try of the app's own that hit a limit again, the accounts that have not refused the chat come first.
  private roomFor(chat: Chat, model: string | null): Account | null {
    const own = this.host.accounts.get(chat.accountId);
    if (!own) return null;
    const { readings } = this.host;
    const { brake } = this.of(chat.id);
    const full = readings.accountFull(own.id).full || [model, this.chatModelKey(chat)].some((m) => readings.modelFull(own.id, m).full);
    const free = !full && this.canServe(chat, own);
    for (const tried of brake.trying() ? [brake.tried, new Set<Id>()] : [new Set<Id>()]) {
      if (free && !tried.has(own.id)) return own;
      const other = this.pickAccount(chat, tried, model);
      if (other) return other;
    }
    return null;
  }

  // An account may have room again: a limit's time has passed, a reading came, or an account was signed in. The one place
  // that lets waiting work go on by itself: each chat once, as notBefore then lies ahead. Without `over` the user is told here.
  // atStart: the app has just started, and starts nothing by itself; the user hears what waits.
  private roomAgain(atStart = false, over?: GoesOn[]): void {
    const { host } = this;
    if (host.closing()) return;
    const on: GoesOn[] = over ?? [];
    let missed: Chat | null = null;
    for (const chat of host.chats.values()) {
      const wait = this.wait(chat.id);
      if (!wait) continue;
      const c = this.of(chat.id);
      const r = host.runtime(chat.id);
      if (!this.goesOnAlone(chat, r)) continue;
      const { resetsAt, cut, model, until } = wait;
      const merging = host.heldByMerge(chat);
      if (merging) this.moveAfterMerge(chat);
      if (merging || host.atWork(r) || r.starting || r.interrupting || c.goingOn || c.state.kind !== 'waits') {
        if (until <= host.now()) this.holdAtLimit(chat, resetsAt, cut, model, { until: host.now() + host.limitRetryMs });
        continue;
      }
      const to = c.brake.holds() ? null : this.roomFor(chat, model);
      if (!to) this.holdForRoom(chat);
      else if (atStart) {
        this.holdAtLimit(chat, resetsAt ?? new Date(host.now()).toISOString(), cut, model, { until: host.now(), missed: true });
        missed ??= chat;
      } else {
        const what = this.waitsIn(chat, r);
        // A try the user need not hear of: they know of this limit, and no reset time has passed since.
        const quiet = c.told && to.id === chat.accountId && !c.brake.resetPassed();
        const went = this.goOnAt(chat, r, to, quiet);
        if (!quiet) on.push({ chat, what, model, to: went });
      }
    }
    if (missed) this.limitOver(missed);
    if (!over) void this.tellRoom(on, []);
  }

  private async goOnAt(chat: Chat, r: Runtime, to: Account, quiet: boolean): Promise<Account | null> {
    const c = this.of(chat.id);
    const own = this.host.accountOf(chat);
    const { cut, model } = this.wait(chat.id)!;
    const takeBack = c.brake.starts(to.id);
    if (!quiet) this.isNews(c);
    try {
      if (to.id === own.id) {
        this.clearLimit(chat, r);
        const who = model ? `${modelLimitLabel(model)} on ${own.name}` : `Your account (${own.name})`;
        this.runHeld(chat, r, cut ? { ...goOnPrompt(`${who} hit its limit in the middle of your turn, and has room again.`, r.turnFor), shown: quiet } : null);
        return own;
      }
      this.holdForRoom(chat); // until it has moved
      const [what, { turn }] = [this.waitsIn(chat, r), c];
      if (await this.lazyHandoverAndRun(chat, true, true)) return this.host.accounts.get(chat.accountId) ?? null;
      if (chat.accountId !== own.id) {
        // The user moved it meanwhile, or the account that it moved to was signed out just then: nothing has started.
        if (this.restsSince(chat, turn) && c.state.kind === 'none') this.host.notify(chat, `${chat.name} did not go on by itself`, writeTo([what]));
        return null;
      }
      if (this.goesOnAlone(chat, r) && !this.roomFor(chat, model)) {
        takeBack(); // that account turned out to be full: nothing was started
        this.holdForRoom(chat);
      }
    } catch (err) {
      this.host.log(`${this.who(chat)} could not go on after its limit: ${appError(err)}`);
    }
    return null;
  }

  // It waits on at its limit: until an account the rules allow has room, but not less than its last try asks for.
  private holdForRoom(chat: Chat): void {
    const wait = this.wait(chat.id);
    if (!wait) return;
    const { cut, model } = wait;
    const known = wait.resetsAt && Date.parse(wait.resetsAt) > this.host.now() ? wait.resetsAt : null;
    const reset = this.nextReset(chat, model) ?? known;
    this.holdAtLimit(chat, reset, cut, model, { until: this.nextTry(chat, reset, model) });
    if (chat.limitResetsAt === reset) return;
    this.setReset(chat, reset);
    this.host.saveChat(chat);
  }

  // When the first account that its limit asks for has room: one that may never take the chat says nothing of that. Which model
  // the chat has does not count here, as the user can change it while the chat waits.
  private nextReset(chat: Chat, model: string | null): string | null {
    const { host } = this;
    const own = host.accounts.get(chat.accountId);
    if (!own) return null; // gone from accounts.json: it goes on nowhere
    const others = host.separate(own.id) ? [] : handoverTakers(this.toPick(chat, new Set(), model)).map((t) => t.account.id);
    return earliestReset(this.canServe(chat, own) ? [own.id, ...others] : others, host.limits, host.now(), model);
  }

  // May it work on its own account, once that has room?
  private canServe(chat: Chat, own: Account): boolean {
    return !this.host.cannotRun(own) && !accountRefusal(this.host.rulesFor(chat), own);
  }

  private nextTry(chat: Chat, reset: string | null, model: string | null): number {
    const { brake } = this.of(chat.id);
    // At least a moment: what is refused now hears of the limit first.
    if (this.roomFor(chat, model)) return Math.max(brake.notBefore(), this.host.now() + Math.min(1_000, this.host.limitRetryMs));
    return brake.noRoom(reset);
  }

  private waitsIn(chat: Chat, r: Runtime): string {
    const n = r.queue.filter(this.isWork).length;
    return `${chat.name} (${n ? `${n} message${n > 1 ? 's' : ''}` : 'cut off in its turn'})`;
  }

  private whatIsFull(chat: Chat, model: string | null): string {
    const account = this.accountName(chat, 'Its account');
    return model ? `${modelLimitLabel(model)} on ${account}` : account;
  }

  // Work waits at a limit that does not say its end, and nothing starts it but the user.
  private tellNoReset(who: string, chats: Chat[]): void {
    const title = chats.length > 1 ? `${chats.length} chats wait at their limit` : `${chats[0]!.name} waits at its limit`;
    const what = chats.map((c) => this.waitsIn(c, this.host.runtime(c.id)));
    this.host.notify(chats[0]!, title, `${who} does not say when it can work again. ${writeTo(what)}`);
  }

  // One notification for all that an account's room did: who goes on by itself and where, and whose work waits for the user.
  private async tellRoom(on: GoesOn[], waits: WaitsOn[]): Promise<void> {
    const to = await Promise.all(on.map((g) => g.to));
    // Not one that stands at a limit again by now, or could not start, or was stopped: the user has heard of that.
    const went = on.flatMap((g, i): WaitsOn[] => (to[i] && !['account_limit', 'crashed', 'stopped'].includes(g.chat.state) ? [{ ...g, account: to[i].name }] : []));
    const all = [...went, ...waits];
    if (!all.length || this.host.closing()) return;
    const accounts = [...new Set(all.map((w) => w.account))];
    const models = [...new Set(all.map((w) => w.model))];
    const where = accounts.join(' and ');
    const goOn = [...new Set(went.map((w) => w.account))].map((account) => {
      const chats = went.filter((w) => w.account === account).map((w) => w.what);
      return `${chats.join(', ')} ${chats.length > 1 ? 'go on by themselves' : 'goes on by itself'} on ${account}.`;
    });
    const wait = waits.length ? [writeTo(waits.map((w) => w.what))] : [];
    this.host.notify(all[0]!.chat, `${models.length === 1 && models[0] ? `${modelLimitLabel(models[0])} on ${where}` : where} can work again`, [...goOn, ...wait].join(' '));
  }

  // The limit's time has passed. Where the rules let the app go on, waiting work goes on by itself (roomAgain). Else one that
  // has reset starts nothing: the user hears which chats of the account have work waiting. Without a reset time nobody knows:
  // a chat with messages waiting tries again. A cut turn does not, nor a tell that came during the wait: the user hears that it
  // waits. One without either waits for new work.
  private limitOver(chat: Chat): void {
    const { host } = this;
    const r = host.runtime(chat.id);
    const wait = this.wait(chat.id);
    if (!wait || host.closing()) return;
    if (!wait.resetsAt && !this.goesOnAlone(chat, r)) {
      const tries = chat.state === 'account_limit' && r.queue.some((d) => this.isWork(d) && r.toldBy.get(d.messageId!) !== 'limit');
      if (!tries && this.hasWork(wait, r) && (chat.state === 'account_limit' || this.rests(chat))) this.tellNoReset(this.whatIsFull(chat, wait.model), [chat]);
      if (!tries) return;
      this.clearLimit(chat, r);
      r.queue.findLast(this.isWork)!.restored = false;
      host.run(chat);
      return;
    }
    const now = host.now();
    host.readings.dropExpired(chat.accountId);
    const on: GoesOn[] = [];
    this.roomAgain(wait.missed, on); // missed: the app has just started
    const waits: WaitsOn[] = [];
    for (const c of host.chats.values()) {
      const limit = this.wait(c.id);
      if (c.accountId === chat.accountId && limit?.resetsAt && limit.until <= now) this.lift(c, waits);
    }
    // Its timer was early: the clock was set back, or the reset is further away than a timer can go.
    if (this.wait(chat.id) === wait && wait.until > now) this.holdAtLimit(chat, wait.resetsAt, wait.cut, wait.model, wait);
    void this.tellRoom(on, waits);
  }

  /* ---------- is it full, and where may it go ---------- */

  // Why nothing can be delivered to this chat now, or null. Clears a limit whose time has passed.
  limitText(chat: Chat): string | null {
    let wait = this.wait(chat.id);
    if (wait && wait.until <= this.host.now()) {
      const r = this.host.runtime(chat.id);
      if (wait.resetsAt || this.goesOnAlone(chat, r)) this.limitOver(chat);
      wait = this.wait(chat.id);
      if (!wait || wait.until <= this.host.now()) {
        this.clearLimit(chat, r); // what asks now is the try
        return null;
      }
    }
    return wait && this.atLimitText(chat, wait);
  }

  private atLimitText(chat: Chat, limit: { resetsAt: string | null; model: string | null }): string {
    return `${this.limitWords(chat, limit)}. ${limit.model ? 'Ask another chat or switch models.' : 'Ask another chat.'}`;
  }

  // What each chat that writes to this one is told of its limit, whatever becomes of the message.
  private limitWords(chat: Chat, { resetsAt, model }: { resetsAt: string | null; model: string | null }): string {
    const { readings } = this.host;
    const account = this.accountName(chat, 'unknown');
    const at = this.named(resetsAt);
    const own = readings.modelFull(chat.accountId, model).resetsAt ?? readings.accountFull(chat.accountId).resetsAt;
    // With the rules on it waits for the first of several accounts.
    const other = at && own && own !== at && this.handoverEnabled(chat);
    const when = !at ? '; when it resets is not known' : other ? `; the first account that it may use has room again at ${at}` : ` until ${at}`;
    return `${chat.name}'s ${model ? `model (${modelLimitLabel(model)}) on ${account}` : `account (${account})`} is at its limit${when}`;
  }

  // The rules let the app move it to another account, and go on there or here with what waits.
  private handoverEnabled(chat: Chat): boolean {
    const h = this.host.rulesFor(chat).handover;
    return !!h && h.mode !== 'off' && h.accounts.length > 0;
  }

  // The app goes on with what waits in it: by the rules, or in Night mode, and then only here. Not on a local model for that.
  private goesOn(chat: Chat): boolean {
    return this.handoverEnabled(chat) || (this.host.night() && !onlyAnswers(this.host.accounts.get(chat.accountId)));
  }

  // Whose room its work waits for.
  private whoseRoom(chat: Chat): string {
    return this.handoverEnabled(chat) ? 'an account' : 'its account';
  }

  private chatModelKey(chat: Chat): string | null {
    const account = this.host.accounts.get(chat.accountId);
    if (!account || account.provider !== 'claude') return null;
    return claudeModelKey(chat.model, account.models);
  }

  // True when this chat is held at a limit, its account is full, OR its own model family is known full on this account.
  private chatLimitBlock(chat: Chat): { blocked: boolean; resetsAt: string | null; model: string | null } {
    if (this.limitText(chat) !== null) {
      const wait = this.wait(chat.id);
      return { blocked: true, resetsAt: wait?.resetsAt ?? null, model: wait?.model ?? null };
    }
    const full = this.fullHere(chat);
    return full ? { blocked: true, ...full } : { blocked: false, resetsAt: null, model: null };
  }

  // What is full for it on its own account, by what is known: all of it, or its model.
  private fullHere(chat: Chat): { resetsAt: string | null; model: string | null } | null {
    const { readings } = this.host;
    const account = readings.accountFull(chat.accountId);
    if (account.full) return { resetsAt: account.resetsAt, model: null };
    const model = this.chatModelKey(chat);
    const full = readings.modelFull(chat.accountId, model);
    return full.full ? { resetsAt: full.resetsAt, model } : null;
  }

  // Refreshes stale standalone limit readings (e.g. Gemini's agy usage or Claude /usage) for candidate accounts, then picks the next account.
  private async pickNextAccount(chat: Chat, limitModel: string | null = null): Promise<Account | null> {
    const { host } = this;
    const { tried } = this.of(chat.id).brake;
    const rules = host.rulesFor(chat);
    const handover = rules.handover;
    if (!handover || handover.mode === 'off' || handover.accounts.length === 0) return null;
    if (host.separate(chat.accountId)) return null;
    const staleMs = 60_000;
    const fromAccount = this.host.accountOf(chat);
    const toRefresh = [...new Set(handover.accounts)]
      .map((id) => host.accounts.get(id))
      .filter((a): a is Account => {
        if (!a || a.id === chat.accountId || tried.has(a.id)) return false;
        if (!host.canMove(chat.accountId, a.id)) return false;
        if (limitModel && a.provider !== fromAccount.provider) return false;
        if (!host.adapterOf(a)?.readLimits || accountRefusal(rules, a) || host.cannotRun(a)) return false;
        const l = host.limits.get(a.id);
        // What comes with a turn there says nothing of a model.
        return !l || host.now() - Date.parse(l.updatedAt) > staleMs || (!!limitModel && host.now() - host.readings.askedAt(a.id) > staleMs);
      });
    if (toRefresh.length) {
      // Messages wait for this: a reading that fails or never comes leaves what is known.
      const read = Promise.all(toRefresh.map((a) => host.readings.refreshLimits(a)));
      await host.within(read).catch((err: unknown) => host.log(`reading limits before a move failed: ${appError(err)}`));
    }
    if (host.closing() || host.chats.get(chat.id) !== chat) return null;
    return this.pickAccount(chat, tried, limitModel);
  }

  // The account the rules would move this chat to now, by what is known of the limits.
  private pickAccount(chat: Chat, triedAccounts: ReadonlySet<Id>, limitModel: string | null, pastCompany = false): Account | null {
    return this.host.separate(chat.accountId) ? null : pickHandoverAccount(this.toPick(chat, triedAccounts, limitModel, pastCompany));
  }

  private toPick(chat: Chat, triedAccounts: ReadonlySet<Id>, limitModel: string | null, pastCompany = false): PickHandoverInput {
    const { host } = this;
    return {
      rules: host.rulesFor(chat),
      currentAccountId: chat.accountId,
      currentProvider: this.host.accountOf(chat).provider,
      accounts: host.accounts,
      limits: host.limits,
      triedAccounts,
      cannotRun: (a) => (onlyAnswers(a) && host.manages(chat) ? noManager(chat) : host.cannotRun(a)),
      isWalled: (fromId, toId) => !host.canMove(fromId, toId) && !(pastCompany && host.companyForbids(fromId, toId)),
      now: host.now(),
      requiredModel: limitModel,
      currentModel: chat.model,
      currentEffort: chat.effort,
    };
  }

  // Where a new chat opens that names no account: on this one, or on the one the rules pick when it, or this model on it, is
  // full now. mayTalk: no wall stands between that account and the chat that opens it.
  accountToOpen(account: Account, rules: MergedRules, model: string, mayTalk: (accountId: Id) => boolean): Account {
    const { host } = this;
    const { handover } = rules;
    if (!handover || handover.mode === 'off') return account;
    const key = account.provider === 'claude' ? claudeModelKey(model, account.models) : null;
    const accountFull = host.readings.accountFull(account.id).full;
    if (!accountFull && !(key && host.readings.modelFull(account.id, key).full)) return account;
    const picked = pickHandoverAccount({
      rules,
      currentAccountId: account.id,
      currentProvider: account.provider,
      accounts: host.accounts,
      limits: host.limits,
      triedAccounts: new Set(),
      cannotRun: (a) => host.cannotRun(a),
      isWalled: (fromId, toId) => !host.canMove(fromId, toId) || !mayTalk(toId),
      now: host.now(),
      requiredModel: accountFull ? null : key,
      currentModel: model,
      currentEffort: rules.defaults.effort,
    });
    return picked ?? account;
  }

  // Puts a chat into account_limit when no account that it may go on with has limit left (for the account or model).
  private stopAtNoLimit(chat: Chat, r: Runtime, cut: boolean, fallbackReset: string | null = null, limitModel: string | null = null): string {
    const c = this.of(chat.id);
    const reset = this.nextReset(chat, limitModel) ?? (fallbackReset && Date.parse(fallbackReset) > this.host.now() ? fallbackReset : null);
    const body = this.noRoomText(chat, reset, limitModel);
    const named = c.brake.names(fallbackReset);
    this.setLimit(chat, r, reset, cut, body, limitModel, this.nextTry(chat, reset, limitModel));
    if (c.brake.holds() || !named) c.told = true;
    return body;
  }

  // The company's rules, where only they keep the work from an account with room: a sentence without its full stop.
  private companyStops(chat: Chat, limitModel: string | null): string | null {
    const to = this.pickAccount(chat, new Set(), limitModel, true);
    const why = to && this.host.companyForbids(chat.accountId, to.id);
    return why ? why[0]!.toUpperCase() + why.slice(1) : null;
  }

  private noRoomText(chat: Chat, reset: string | null, limitModel: string | null): string {
    const named = this.named(reset);
    const earliest = named ? ` (earliest reset ${clock(Date.parse(named))})` : '';
    const account = this.accountName(chat, 'Its account');
    if (chat.state !== 'stopped' && this.of(chat.id).brake.holds() && this.roomFor(chat, limitModel)) {
      // An account seems to have room: only the wait after the app's own start holds it. (A stopped chat is not tried again.)
      return `${limitModel ? `${modelLimitLabel(limitModel)} on ${account}` : account} hit its limit again. The app tries again at ${clock(this.nextTry(chat, reset, limitModel))}.`;
    }
    if (!this.handoverEnabled(chat)) return `${this.whatIsFull(chat, limitModel)} is at its limit${named ? ` until ${clock(Date.parse(named))}` : ''}.`;
    const company = this.companyStops(chat, limitModel);
    if (company) return `${company}${earliest}.`;
    if (limitModel) {
      return `No allowed account has room for ${modelLimitLabel(limitModel)}${earliest}. Switch to another model on ${account} to continue.`;
    }
    return `No allowed account has limit left${earliest}.`;
  }

  /* ---------- the move of a cut turn ---------- */

  // Continues a turn cut by an account limit on the next eligible account, or stops cleanly when none is free.
  private async handoverAfterCut(chat: Chat, held: HeldTurn): Promise<void> {
    const { host } = this;
    const c = this.of(chat.id);
    const r = host.runtime(chat.id);
    const isHeld = () => this.cutTurn(chat.id) === held;
    const failHeld = (reason: string) => {
      if (!isHeld()) return;
      const recs = this.dropCut(chat.id, reason);
      const goesOn = this.wait(chat.id)?.cut && this.goesOnAlone(chat, r);
      const why = goesOn ? `${reason} It goes on with this work by itself when ${this.whoseRoom(chat)} has room, but that answer does not come to you: ask again then if you need it.` : reason;
      for (const rec of recs) host.failAsk(rec, why);
      host.failPending(chat.id, reason);
    };
    const abortIfStopped = (): boolean => {
      if (!isHeld() || host.closing() || host.chats.get(chat.id) !== chat || chat.state === 'stopped' || r.stopping || host.doneText(chat)) {
        failHeld(`"${chat.name}" was stopped.`);
        return true;
      }
      if (host.heldByMerge(chat)) {
        failHeld(this.waitForMerge(chat, r, held));
        return true;
      }
      return false;
    };
    if (abortIfStopped()) return;

    let target: Account | null = null;
    for (;;) {
      if (abortIfStopped()) return;
      // A try of the app's own that did no work ends here: the next one is not before tryAt, on whatever account.
      target = c.brake.trying() ? null : await this.pickNextAccount(chat, held.model);
      if (isHeld() && this.isMoving(chat.id)) {
        await this.theirMove(chat.id);
        continue; // it goes on there (moveEnds), or that move failed
      }
      if (abortIfStopped()) return;
      if (!target) {
        const { told } = c;
        const msg = this.stopAtNoLimit(chat, r, held.cut, held.resetsAt, held.model);
        const noteText = c.brake.holds() || this.companyStops(chat, held.model) || !this.handoverEnabled(chat)
          ? msg
          : held.model
            ? `No allowed account has room for ${modelLimitLabel(held.model)}; waiting for it to reset, or switch to another model on ${held.fromAccountName}.`
            : 'No allowed account has limit left; waiting for a limit to reset.';
        if (!told) host.note(chat, noteText);
        failHeld(msg);
        return;
      }

      try {
        await host.move(chat, target, { limitModel: held.model });
        // If the target began signing out right as the move finished, try another eligible account instead of crashing on start.
        const current = host.accounts.get(chat.accountId);
        if (!current || host.cannotRun(current)) {
          c.brake.tried.add(target.id);
          continue;
        }
        break;
      } catch (err) {
        if (!isHeld()) return;
        const freshTarget = host.accounts.get(target.id);
        if (!freshTarget || host.cannotRun(freshTarget)) {
          c.brake.tried.add(target.id);
          continue;
        }
        const why = err instanceof Error ? err.message : String(err);
        const reason = `"${chat.name}" could not move to ${target.name}: ${why}`;
        const live = host.chats.get(chat.id);
        if (!host.closing() && live === chat && live.state !== 'stopped' && !r.stopping && !host.doneText(chat)) {
          this.setLimit(chat, r, held.resetsAt, held.cut, reason, held.model);
          host.note(chat, `Could not move to ${target.name}: ${why}`);
        }
        failHeld(reason);
        return;
      }
    }
    if (!isHeld() || host.closing() || host.chats.get(chat.id) !== chat || chat.state === 'stopped' || r.stopping) return;
    this.goOnWith(chat, held, { why: 'limit', to: target });
  }

  // The chat goes on with its cut turn, on the account that it was moved to.
  private goOnWith(chat: Chat, held: HeldTurn, moved: Move): void {
    const { host } = this;
    const c = this.of(chat.id);
    const r = host.runtime(chat.id);
    this.change(chat.id, { errand: errandOf(null, this.look(chat.id)) });
    this.moveOver(chat.id); // what waited for this comes after what is queued here
    for (const j of held.activeJobs) j.active = true;

    const resume: Delivery[] = [];
    if (held.given !== null) {
      // Cut before the model did any work: re-queue the exact unread messages once (r.shown prevents duplicate transcript rows).
      const wantedIds = new Set([...held.given, ...held.sentNow.map((d) => d.messageId)].filter((id): id is Id => !!id));
      const allWaiters = [...held.turnWaiters, ...held.questions].filter((a) => !a.done);
      const matched = new Set<AskRec>();
      const rows = host.waiting(chat.id).filter((d) => d.messageId && wantedIds.has(d.messageId));
      for (const row of rows) {
        const w = allWaiters.find((a) => a.messageId === row.messageId && !matched.has(a));
        if (w) {
          matched.add(w);
          row.waiter = w;
        }
        resume.push(row);
      }
      const leftover = allWaiters.filter((a) => !matched.has(a));
      if (c.cutWaits) {
        // The turn that did no work was itself to go on with a cut one.
        resume.push(goOnAfterMove(held.model, held.fromAccountName, moved, held.turnFor, leftover[0] ?? null));
        r.questions.push(...leftover.slice(1));
      } else if (resume.length) {
        // Only the last delivery in the batch triggers the turn; earlier ones ride in front of it as restored.
        resume[resume.length - 1]!.restored = false;
        r.questions.push(...leftover);
      } else if (leftover.length || ![...wantedIds].some((id) => host.store.getMessage(id)?.status === 'failed')) {
        // A prompt without a stored message id (e.g. typed on screen): carry waiters on one continuation prompt.
        const who = held.model ? `${modelLimitLabel(held.model)} on ${held.fromAccountName}` : held.fromAccountName;
        resume.push({
          text: `[From the app] ${who} hit its limit before your turn started, so you were moved to ${moved.to.name}. Please go on with your last message.`,
          from: held.turnFor === 'user' ? 'user' : 'app',
          waiter: leftover[0] ?? null,
          messageId: null,
          byApp: true,
        });
        r.questions.push(...leftover.slice(1));
      }
    } else {
      // Cut mid-turn after the model already did work: send one continuation prompt without redoing finished work.
      const openWaiters = held.turnWaiters.filter((a) => !a.done);
      const openQuestions = held.questions.filter((a) => !a.done);
      // What was sent during the turn goes in front, as the messages they are; not what the move took away (dropWalled).
      for (const d of held.sentNow) {
        if (d.messageId && host.store.getMessage(d.messageId)?.status !== 'queued') continue;
        if (d.messageId) r.shown.add(d.messageId);
        resume.push({ ...d, waiter: null, restored: true });
      }
      resume.push(goOnAfterMove(held.model, held.fromAccountName, moved, held.turnFor, openWaiters[0] ?? null));
      c.cutWaits = true;
      r.questions.push(...openWaiters.slice(1), ...openQuestions);
    }

    // Any ask that arrived mid-turn still gets its own turn right after.
    for (const { rec, d } of held.during) {
      if (rec.done) continue;
      rec.resumes = [];
      host.queued(d.messageId);
      resume.push({
        ...d,
        restored: undefined, // its transcript shows it once more, as the start of that turn
        text: `${d.text}\n\n[From the app] This question was left during an earlier turn. Now it is this turn's job: the reply you end this turn with is the answer.`,
      });
    }

    r.queue.unshift(...resume);
    this.runQueue(chat, r);
  }

  // The handover itself failed: the chat waits at its limit, and all who wait on it, or for the move, hear why.
  private handoverBroke(chat: Chat, held: HeldTurn, err: unknown): void {
    this.host.log(`moving ${this.who(chat)} after its limit failed: ${appError(err)}`);
    if (this.host.closing() || this.cutTurn(chat.id) !== held) return;
    const reason = `"${chat.name}" could not move to another account: ${err instanceof Error ? err.message : String(err)}`;
    try {
      this.setLimit(chat, this.host.runtime(chat.id), held.resetsAt, held.cut, reason, held.model);
    } finally {
      this.host.failPending(chat.id, reason);
    }
  }

  /* ---------- the move before a message, or of what waits ---------- */

  // The one place that says whether a chat can take a message now: null, or why not. A message to a chat that is moving
  // waits here for the outcome, and one to a chat at its limit moves it first where the rules allow. by: the chat that
  // writes; null is the user, whose word also means: try again. A stopped chat that they may write to moves first too, but
  // not to go on with what was stopped; it stays stopped if the message is refused, and so a tell does not wait in it.
  async whyNot(chat: Chat, by: Chat | null): Promise<Refusal | null> {
    const { host } = this;
    const c = this.of(chat.id);
    const r = host.runtime(chat.id);
    const { state, stoppedAt } = chat;
    const gone = (): string | null => {
      if (host.closing()) return 'The app is closing.';
      const done = host.doneText(chat, by ? [by] : []);
      if (done) return done;
      if (!by && host.heldByMerge(chat)) return 'The branch is being merged: write to its implementer again in a moment.';
      const stoppedMeanwhile = chat.state === 'stopped' && (state !== 'stopped' || chat.stoppedAt !== stoppedAt);
      return stoppedMeanwhile ? `The user stopped "${chat.name}".` : null;
    };
    const waits = this.inMove(chat.id);
    let why = await this.moveSettled(chat);
    if (!why && !gone()) {
      const wasAtLimit = chat.state === 'account_limit';
      const wasStopped = chat.state === 'stopped';
      const { cutWaits } = c;
      if (!by) this.freshTry(chat.id);
      if (waits) c.cutWaits = cutWaits; // the cut turn that has just moved still goes on first
      const block = this.chatLimitBlock(chat);
      const told = () => (by ? !!this.limitText(chat) : wasAtLimit || this.triesHere(chat));
      if (!block.blocked) c.userTry = null; // that limit is over
      if (block.blocked && !host.atWork(r) && !r.interrupting) {
        if (this.handoverEnabled(chat)) {
          const moved = await (by && !wasStopped ? this.moveForMessage(chat, r) : this.tryLazyHandover(chat, false, wasStopped));
          const still = moved || gone() ? null : this.chatLimitBlock(chat);
          if (still?.blocked && !by && told()) this.letTry(chat);
          else if (still?.blocked && !told()) {
            why = wasStopped
              ? this.noRoomText(chat, this.nextReset(chat, still.model) ?? still.resetsAt, still.model)
              : this.stopAtNoLimit(chat, r, !!this.wait(chat.id)?.cut, still.resetsAt, still.model);
          }
        } else if (by && block.model && !told()) {
          if (wasStopped) why = this.atLimitText(chat, block);
          else this.setLimit(chat, r, block.resetsAt, false, undefined, block.model);
        }
      }
    }
    if (by) host.assertMayWrite(by, chat);
    const over = gone();
    if (over) return { why: over, full: false };
    const limit = by && this.limitText(chat);
    why = limit ?? why;
    return why ? { why, full: !!limit && chat.state !== 'stopped' } : null;
  }

  // A tell that whyNot refuses for a limit alone waits in the chat, as other work does that a limit holds there. Returns what
  // its sender is told; null when there is room by now, and it can go in.
  keepTell(chat: Chat, d: Delivery): string | null {
    if (!this.limitText(chat)) return null;
    const r = this.host.runtime(chat.id);
    r.queue.push({ ...d, restored: true });
    const goesOn = this.goesOnAlone(chat, r);
    if (goesOn) this.holdForRoom(chat); // it may have waited for its own reset only, as it had no work
    const how = goesOn ? `by itself as soon as ${this.whoseRoom(chat)} has room` : `with the next message that "${chat.name}" gets once it has room; the user hears that it waits`;
    return `${this.limitWords(chat, this.wait(chat.id)!)}. Your message waits there and goes in ${how}. Do not send it again: the reply comes to you as a new message.`;
  }

  // The user took the chat off its limit: by a move, with another model, or as they had it open in a terminal. That starts
  // nothing that waited in it, but for a tell of keepTell where the rules let work go on by itself, as its sender was told.
  // Is there one? It is to start a turn then.
  tellGoesIn(chat: Chat): boolean {
    const { host } = this;
    const { queue, toldBy } = host.runtime(chat.id);
    if (host.closing() || host.chats.get(chat.id) !== chat || chat.state === 'stopped' || chat.openElsewhere || host.doneText(chat) || !this.goesOn(chat)) return false;
    if (!queue.some((d) => this.isWork(d) && toldBy.get(d.messageId!) === 'limit')) return false;
    queue.findLast(this.isWork)!.restored = false;
    return true;
  }

  // Is it still at the limit at which the user's last try was let in, and not refused?
  private triesHere(chat: Chat): boolean {
    const { userTry } = this.of(chat.id);
    return !!userTry?.open && userTry.until > this.host.now() && userTry.model === this.fullHere(chat)?.model;
  }

  private letTry(chat: Chat): void {
    const c = this.of(chat.id);
    const full = this.fullHere(chat);
    if (!full) return; // no reading holds it back
    const now = this.host.now();
    if (!c.userTry || c.userTry.until <= now || c.userTry.model !== full.model) {
      const until = this.named(full.resetsAt);
      this.host.note(chat, `${this.whatIsFull(chat, full.model)} reads as full${until ? ` until ${clock(Date.parse(until))}` : ''}. What you write is tried there all the same, and may use paid extra usage if that is on.`);
    }
    c.userTry = { until: full.resetsAt ? Date.parse(full.resetsAt) : now + this.host.limitRetryMs, model: full.model, open: true };
  }

  // Does what is about to begin here have to wait for an account? Such a chat moves first, or stands at its limit, and all
  // that waits in it goes with it. Not a turn of the user's own words with the rules off, or that whyNot let in: that is a try.
  holdsBack(chat: Chat, r: Runtime): boolean {
    const hasUserTry = r.queue.some((d) => !d.restored && d.from === 'user' && !d.byApp);
    if (hasUserTry && this.triesHere(chat)) return !!this.limitText(chat);
    const blocked = this.chatLimitBlock(chat);
    const begins = !this.host.atWork(r) && !r.starting && !r.interrupting && chat.state !== 'stopped' && r.queue.some((d) => !d.restored);
    if (blocked.blocked && this.handoverEnabled(chat) && begins && !chat.openElsewhere) {
      void this.lazyHandoverAndRun(chat);
      return true;
    }
    if (blocked.blocked && blocked.model && !hasUserTry && !this.limitText(chat) && begins) {
      this.setLimit(chat, r, blocked.resetsAt, false, undefined, blocked.model);
      this.host.failPending(chat.id, this.limitText(chat)!);
      return true;
    }
    return !!this.limitText(chat);
  }

  // A message is about to be queued in this chat: does the chat move to another account for it (lazyHandoverAndRun)? Else
  // it may stand at a limit from here on (limitText).
  movesFirst(chat: Chat, r: Runtime): boolean {
    const { host } = this;
    const blocked = this.chatLimitBlock(chat);
    if (!blocked.blocked || host.doneText(chat) || chat.state === 'stopped' || host.atWork(r) || r.starting || r.interrupting || this.cutTurn(chat.id)) return false;
    if (!chat.openElsewhere && !host.heldByMerge(chat) && this.handoverEnabled(chat) && !this.isMoving(chat.id)) return true;
    // Another chat on the same account and model need not run into the same wall when handover is off: hold it cleanly.
    if (blocked.model && !this.limitText(chat)) this.setLimit(chat, r, blocked.resetsAt, false, undefined, blocked.model);
    return false;
  }

  // Moves an idle chat off a full/blocked account or model lazily right before starting new work.
  // One at a time: who comes while one is under way gets its outcome. stopped: also a stopped chat, for a message to it.
  private tryLazyHandover(chat: Chat, quiet = false, stopped = false): Promise<boolean> {
    let look = this.look(chat.id);
    if (look) return look;
    this.limitText(chat); // a limit whose time has passed may let it go on by itself first
    look = this.look(chat.id);
    if (look) return look;
    const move: Look = this.moveLazily(chat, quiet, stopped).finally(() => {
      if (this.look(chat.id) === move) this.change(chat.id, { errand: errandOf(this.cutTurn(chat.id), null) });
    });
    this.change(chat.id, { errand: errandOf(this.cutTurn(chat.id), move) });
    return move;
  }

  // The same for a message of another chat that is about to come: a turn that a limit cut goes on in front of it.
  private async moveForMessage(chat: Chat, r: Runtime): Promise<boolean> {
    this.limitText(chat);
    const other = this.look(chat.id);
    const { cut = false, model = null } = this.wait(chat.id) ?? {};
    const from = this.accountName(chat, 'unknown');
    const moved = await this.tryLazyHandover(chat);
    if (moved && cut && !other) this.runHeld(chat, r, goOnAfterMove(model, from, { why: 'limit', to: this.host.accountOf(chat) }, r.turnFor));
    return moved;
  }

  private async moveLazily(chat: Chat, quiet: boolean, stopped: boolean): Promise<boolean> {
    const { host } = this;
    const r = host.runtime(chat.id);
    const { stoppedAt } = chat;
    const isStopped = () => (stopped ? chat.stoppedAt !== stoppedAt : chat.state === 'stopped' || r.stopping);
    if (host.closing() || host.chats.get(chat.id) !== chat || host.doneText(chat) || (!stopped && chat.state === 'stopped') || chat.openElsewhere || host.heldByMerge(chat)) {
      return false;
    }
    if (this.holdsStart(chat.id) || !this.handoverEnabled(chat)) return false;
    if (host.atWork(r) || r.interrupting || r.userQuestions.size > 0 || r.permissionRequests.size > r.pairs.size) return false;
    const block = this.chatLimitBlock(chat);
    if (!block.blocked) return false;
    const { turn, brake: { tried } } = this.of(chat.id);
    const canRun = (id: Id) => host.accounts.has(id) && !host.cannotRun(host.accounts.get(id)!);
    tried.add(chat.accountId);
    for (;;) {
      const from = chat.accountId;
      const target = await this.pickNextAccount(chat, block.model).catch((err: unknown) => {
        host.log(`looking for an account for ${this.who(chat)} failed: ${appError(err)}`);
        return null;
      });
      if (this.isMoving(chat.id)) {
        await this.theirMove(chat.id);
        if (chat.accountId === from) continue; // it only began a new session, or that move failed
      }
      if (!target || chat.accountId !== from) return false; // or it has moved meanwhile
      if (this.of(chat.id).turn !== turn && this.wait(chat.id)) return false; // what this was for went in, and hit the limit: that waits now
      if (host.closing() || host.chats.get(chat.id) !== chat || isStopped() || host.doneText(chat) || host.heldByMerge(chat)) return false;
      try {
        await host.move(chat, target, { limitModel: block.model, quiet });
        if (canRun(chat.accountId)) return true;
      } catch {
        if (canRun(target.id)) return false;
      }
      tried.add(target.id); // it was signed out, or taken out, just then: another one
    }
  }

  // The rules have changed. A chat that is held at its limit with work waiting, and may move now, goes on elsewhere as if
  // they had been so when the limit hit; one that may not stays as it is, and one without work moves with its next message.
  moveIfHeld(chat: Chat): void {
    const r = this.host.runtime(chat.id);
    if (chat.state !== 'account_limit' || !this.handoverEnabled(chat) || !this.hasWork(this.wait(chat.id), r)) return;
    if (this.host.heldByMerge(chat)) this.moveAfterMerge(chat);
    else void this.lazyHandoverAndRun(chat, true);
  }

  // Night mode was turned on or off. On: what waits counts from now on, and goes on at once where there is room. Off: it waits for
  // the user, and a time that only the app had named, for its next try, is no reset.
  nightTurned(): void {
    if (this.host.night()) return this.roomAgain();
    for (const chat of this.host.chats.values()) {
      const wait = this.wait(chat.id);
      if (!wait?.resetsAt || !this.host.readings.isGuess(wait.resetsAt) || this.goesOn(chat)) continue;
      this.holdAtLimit(chat, null, wait.cut, wait.model);
      this.setReset(chat, null);
      this.host.saveChat(chat);
    }
  }

  // Starts what was kept in the chat at its limit, which starts no turn by itself. goOn: the prompt for a cut turn. Is there any?
  private runHeld(chat: Chat, r: Runtime, goOn: Delivery | null): boolean {
    const next = r.queue.findIndex((d) => !d.restored);
    if (goOn) {
      r.queue.splice(next < 0 ? r.queue.length : next, 0, goOn); // in front of what came since
      this.of(chat.id).cutWaits = true;
    } else if (next < 0) {
      const last = r.queue.findLast(this.isWork);
      if (last) last.restored = false;
    }
    return this.runQueue(chat, r);
  }

  private runQueue(chat: Chat, r: Runtime): boolean {
    const starts = r.queue.some((d) => !d.restored);
    if (starts) this.host.run(chat);
    return starts;
  }

  // held: what waits in it was kept at its limit and starts no turn by itself. quiet: the caller tells the user. Did it move,
  // and go on with what waits in it?
  async lazyHandoverAndRun(chat: Chat, held = false, quiet = false): Promise<boolean> {
    const { host } = this;
    const c = this.of(chat.id);
    const r = host.runtime(chat.id);
    this.limitText(chat); // a limit whose time has passed may let it go on by itself first
    if (c.goingOn) return false; // that move goes on with all that waits
    const other = this.look(chat.id); // who began that move puts the prompt to go on
    const { cut = false, model = null } = this.wait(chat.id) ?? {};
    const from = host.accountOf(chat).name;
    c.goingOn = true;
    const moved = await this.tryLazyHandover(chat, quiet).finally(() => (c.goingOn = false));
    if (host.closing() || host.chats.get(chat.id) !== chat || chat.state === 'stopped' || r.stopping || host.doneText(chat)) return false;
    if (!moved && held && !quiet && this.goesOnAlone(chat, r)) this.holdForRoom(chat); // as the rules are now
    // A move that runs already goes on with all that waits. What came for a held chat meanwhile hears of the limit below.
    if (!moved && ((held && !r.queue.some((d) => !d.restored)) || this.isMoving(chat.id))) return false;
    if (moved) {
      const current = host.accounts.get(chat.accountId);
      if (!current || host.cannotRun(current)) return false;
      if (!held && !cut) return this.runQueue(chat, r);
      return this.runHeld(chat, r, cut && !other ? goOnAfterMove(model, from, { why: 'limit', to: current }, r.turnFor) : null);
    }
    const blocked = this.chatLimitBlock(chat);
    if (blocked.blocked) {
      host.failPending(chat.id, this.stopAtNoLimit(chat, r, cut || !!this.wait(chat.id)?.cut, blocked.resetsAt, blocked.model));
    } else {
      this.runQueue(chat, r);
    }
    return false;
  }

  /* ---------- another model ---------- */

  // The model whose limit holds this chat now, before the user gives it another one (otherModel).
  fullModel(chat: Chat): { model: string; cut: boolean } | null {
    return chat.state === 'account_limit' && chat.limitModel ? { model: chat.limitModel, cut: !!this.wait(chat.id)?.cut } : null;
  }

  // The user switched it off that model: at no limit, unless its account or the new model is full too. resume: what waited or
  // was cut goes on; without it only a tell does (true: the caller starts it).
  otherModel(chat: Chat, r: Runtime, was: { model: string; cut: boolean }, resume: boolean): boolean {
    const { readings } = this.host;
    if (readings.accountFull(chat.accountId).full || readings.modelFull(chat.accountId, this.chatModelKey(chat)).full) return false;
    this.clearLimit(chat, r);
    r.failed.clear();
    this.freshTry(chat.id);
    if (this.host.closing() || this.host.doneText(chat) || this.host.heldByMerge(chat)) return false;
    if (!resume) return this.tellGoesIn(chat);
    this.host.restore(chat);
    const last = r.queue.findLast(this.isWork);
    if (last) {
      last.restored = false;
    } else if (was.cut) {
      const account = this.host.accountOf(chat);
      const label = account.models.find((m) => m.id === chat.model)?.label ?? chat.model;
      r.queue.push(goOnPrompt(`${modelLimitLabel(was.model)} on ${account.name} hit its limit in the middle of your turn, so the user switched you to ${label}.`, 'user'));
      this.of(chat.id).cutWaits = true;
    }
    return true;
  }
}

const writeTo = (what: string[]): string => `Work waits in ${what.join(', ')}. Write to ${what.length > 1 ? 'them' : 'it'} to go on.`;

const clock = dayClock;

// For a turn that was cut after it had done some work.
function goOnAfterMove(model: string | null, from: string, { why, to }: Move, turnFor: TurnFor, waiter: AskRec | null = null): Delivery {
  const who = model ? `${modelLimitLabel(model)} on ${from}` : `Your previous account (${from})`;
  return goOnPrompt(`${who} hit its limit in the middle of your turn, so the ${why === 'user' ? 'user' : 'app'} moved you to ${to.name}.`, turnFor, waiter);
}

// Two turns of one session, cut one after the other while the app looked for an account for the first: all that waits on
// either waits on both. given: what of the two the model had not begun; null when it had begun both.
function bothCut(a: HeldTurn, b: HeldTurn): HeldTurn {
  return {
    ...b,
    cut: a.cut || b.cut,
    given: a.given || b.given ? [...(a.given ?? []), ...(b.given ?? [])] : null,
    turnWaiters: [...a.turnWaiters, ...b.turnWaiters],
    questions: [...a.questions, ...b.questions],
    during: [...a.during, ...b.during],
    sentNow: [...a.sentNow, ...b.sentNow],
    activeJobs: [...a.activeJobs, ...b.activeJobs],
  };
}

function goOnPrompt(why: string, turnFor: TurnFor, waiter: AskRec | null = null): Delivery {
  return {
    text: `[From the app] ${why} Continue from where you left off without repeating work you already finished, and finish your reply.`,
    from: turnFor === 'user' ? 'user' : 'app',
    waiter,
    messageId: null,
    byApp: true,
  };
}
