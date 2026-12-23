// The state of a chat at its limit, in one place, and the brake on what the app starts by itself (limits.ts works with both).
//
// Its account, or its model there, may be full. What then happens, by the state the chat is in. "No room": by what is known,
// no account that the rules allow has any.
//
// "With the rules, the chat goes on by itself" is also true in Night mode with the rules off, but then only here, on its own
// account: Night mode moves no chat, so nothing below that looks for an account or moves for it is meant (limits.ts, goesOn).
//
// none: at no limit.
//   the user writes    It goes in. Do the rules let the chat move, and its account reads as full: choosing.
//   a chat writes      The same. Without such a rule it is refused when the chat's model is known to be full. (Wherever a
//                      limit has a message refused, a tell is not: it waits in the chat, and who sent it hears so.)
//   the rest: nothing here.
//
// choosing, for a cut turn: the app looks for an account.
//   the user writes    It waits for the end of the move and comes after the cut turn. No room: refused, with the reason.
//   a chat writes      The same.
//   the user moves it  It goes on there, once, and the look is over. Did that move fail, the look goes on.
//   the user types     On its own screen, which starts a turn here. Is that one cut too, the two go on as one. Does the look end
//                      while it runs, who asked is told so, and the cut turn waits (below).
//   stop               Nothing moves. Asks that the turn was to answer fail, its messages wait for the next turn.
//   room               Nothing besides: the look goes on.
//   restart            The turn was cut by it: its messages wait for the next turn, and nothing moves.
//   the account goes   Its own: the chat is stopped first. The one that was picked: the next one is tried.
//
// choosing, for what waits in the chat or a message to it:
//   the user writes    It shares this look and goes in where that ends. No room: it goes in here, as a try, if the chat stood
//                      at its limit before, or its last try there was not refused; else it is refused.
//   a chat writes      It shares this look. No room: refused, with the time of the reset.
//   the user moves it  The message goes in there. What waited starts nothing, as below.
//   a turn begins      A reading showed room here after all, or the user types. Does it hit the limit, the look is over and the
//                      chat waits (below).
//   stop               What was to go in is refused, and nothing moves.
//   room               Nothing besides: the look goes on.
//   restart            What was to go in is refused. What waited waits on (below).
//   the account goes   As for a cut turn.
//
// moving: its CLI has ended or ends, and none starts. At a limit, for one of the two above; or as the user wants it.
//   the user writes    It waits for the end and goes in then, after a cut turn; for a move that began for a message, with it.
//   a chat writes      The same.
//   the user moves it  Refused: it moves already.
//   stop               The chat stays on its account.
//   room               Nothing.
//   restart            The chat stays on its account.
//   the account goes   At a limit the next one is tried; the user hears that their move failed.
//
// waits: it stands at its limit. Work may wait in it: a turn that was cut, or messages.
//   the user writes    The brake is off. The rules let the chat move: choosing. Else it goes in, as a try, after the messages
//                      that waited. Of a cut turn it says nothing. The same when they start it again ("Start it") and another
//                      chat's message waits. A CLI that starts here for any other reason changes nothing: it stands at its limit.
//   a chat writes      The rules let the chat move: choosing, and a cut turn goes on before it. Else it is refused.
//   the user moves it  It is at no limit there and starts nothing: messages go in front of the next one, and a cut turn does
//                      not go on. Did the app look for room for what waits just then, the user hears that it did not go on.
//                      But with the rules a tell that came during the wait goes in, and the other messages with it.
//   the user switches  With "go on": what waits goes on, a message or else the cut turn. Without: as a move.
//     its model
//   stop               What waits is over (below).
//   room               That is: a reset time passes, a reading shows it, an account is signed in. With the rules, and work that
//                      waits, the chat goes on by itself, here or where there is room, as the brake allows. Without them it is at
//                      no limit, starts nothing, and the user hears what waits. With no reset time and no news of room, messages
//                      are tried each limitRetryMs; a cut turn is not, nor a tell that came during the wait: after that time
//                      the user hears once that it waits. "Goes on by itself" is said of a chat only once it has begun to, and
//                      not if it stands at a limit again by then.
//   restart            With a reset time it waits on; one that passed meanwhile starts nothing, and the user hears what waits.
//                      Without one it is at no limit, starts nothing, and the user hears once what waits.
//   the account goes   Signed out in the app while the chat's CLI lives: it is stopped, and the user hears what is not done.
//                      Else it waits on, and may go on elsewhere; here only once the account is signed in again.
//
// What was stopped, or interrupted by the chat's master, is over: it never starts by itself again and is not named as waiting.
// That is the turn with the messages it began with, also when it was the app's own for a cut turn, or when its limit comes only
// then; and at a stop all that waits in the chat. Those messages go in front of the chat's next turn. They count again once a
// turn takes them, or the user starts the chat again for what other chats sent it, or hands them over with a master. What else
// waits in an interrupted chat stays as it was.
//
// Not a state of its own:
// - The limit that a turn hit counts from the turn's end on (Hit). Until then a message goes into the turn, and in front of
//   the prompt to go on; a stop or a quit ends it all there, and an interrupt by its master the turn.
// - What else holds a chat is asked when it matters, as it changes elsewhere: a stop, a session open in a terminal, a question
//   to the user, a task that is done (goesOnAlone). For a merge of its task only `afterMerge` is kept: its end moves the chat.
import type { Account, Id } from '../shared/protocol.js';
import type { AskRec, Delivery, Job, TurnFor } from './engine.js';
import { modelLimitLabel } from './handover.js';

export type LimitState =
  | { kind: 'none' }
  | { kind: 'waits'; wait: Wait } // at its limit, until there is room or someone writes
  | { kind: 'choosing'; errand: Errand; wait: Wait | null } // the app looks for an account for it; `wait` until it has moved
  | { kind: 'moving'; move: Move; errand: Errand | null; wait: Wait | null }; // no CLI runs

// 'fresh': a new session on its own account. A move for a limit whose errand is gone was stopped: its CLI still ends.
export interface Move {
  why: 'user' | 'limit' | 'fresh';
  to: Account;
}

// What a chat looks for an account for: a turn that a limit cut, or (look) what waits in it or is about to come. Both only
// when the user wrote on the chat's own screen during a look, and that turn was cut too.
export type Errand = { cut: HeldTurn; look: Look | null } | { cut: null; look: Look };
export type Look = Promise<boolean>; // did it move?

export interface Wait {
  resetsAt: string | null;
  until: number; // when it resets, or when the next try may go out if the CLI does not say
  cut: boolean; // in the middle of a turn
  model: string | null; // non-null when only one model hit its limit
  missed: boolean; // its time passed while the app was closed
  afterMerge: boolean; // a coder hit it while its task was being merged: it moves once the merge ends
  timer: NodeJS.Timeout;
}

// A turn cut by an account or model limit while automatic handover picks and switches to another account.
export interface HeldTurn {
  resetsAt: string | null;
  model: string | null; // non-null when only this model hit its limit, not the whole account
  cut: boolean; // true = model already did work before hitting the limit; false = rejected before work
  given: Id[] | null;
  turnWaiters: AskRec[];
  questions: AskRec[];
  during: { rec: AskRec; d: Delivery }[];
  sentNow: Delivery[];
  activeJobs: Job[];
  turnFor: TurnFor;
  fromAccountName: string;
  failed?: string; // why it did not move
  joined?: HeldTurn; // the two in one, once a second turn was cut
}

// The limit that the running turn hit, until its end: the chat may move then.
export type Hit = Pick<HeldTurn, 'resetsAt' | 'model' | 'cut' | 'given'>;

export const NONE: LimitState = { kind: 'none' };
export const errandOf = (cut: HeldTurn | null, look: Look | null): Errand | null => (cut ? { cut, look } : look ? { cut, look } : null);
export const partsOf = (s: LimitState): { move: Move | null; errand: Errand | null; wait: Wait | null } => ({
  move: s.kind === 'moving' ? s.move : null,
  errand: 'errand' in s ? s.errand : null,
  wait: 'wait' in s ? s.wait : null,
});

// The state after one part of it changed: what the others say stays true.
export function changed(state: LimitState, part: Partial<ReturnType<typeof partsOf>>): LimitState {
  const { move, errand, wait } = { ...partsOf(state), ...part };
  if (move) return { kind: 'moving', move, errand, wait };
  if (errand) return { kind: 'choosing', errand, wait };
  return wait ? { kind: 'waits', wait } : NONE;
}

// For the log.
export function inWords(s: LimitState): string {
  const { move, errand, wait } = partsOf(s);
  const what = errand?.cut ? 'its cut turn' : errand ? 'what waits or comes' : null;
  if (move) return `moves to ${move.to.name} (${{ user: 'by the user', fresh: 'a new session', limit: what ? `for ${what}` : 'stopped' }[move.why]})`;
  if (what) return `looks for an account for ${what}`;
  if (!wait) return 'at no limit';
  return [
    `at its limit${wait.model ? ` for ${modelLimitLabel(wait.model)}` : ''}, ${wait.resetsAt ? `until ${wait.resetsAt}` : 'reset not known'}`,
    ...(wait.cut ? ['cut in its turn'] : []),
    ...(wait.missed ? ['its time passed while the app was closed'] : []),
    ...(wait.afterMerge ? ['moves after the merge'] : []),
  ].join(', ');
}

// The app starts a chat by itself at most once in limitRetryMs, or a loop of refused or short paid turns could follow. Once
// it may be sooner: when the reset that the last limit named has passed, and the last start did work. Only the user takes it
// off (fresh). A turn that a limit cuts may move on besides, but once to each account in limitRetryMs (tried).
export class Brake {
  readonly tried = new Set<Id>(); // accounts that rejected this chat since its last successful work or user send
  private readonly refusedAt = new Map<Id, number>(); // when an account last hit its limit under this chat
  private named: number | null = null; // when its last limit resets, if the CLI or a reading said so
  private tryAt = 0; // the app let it go on by itself after a limit: not again before this. 0 once it works, or the user writes
  private startAt = 0; // the same, but work does not clear it: a chat that does a little and is cut again must not go round either
  private early = false; // its last start by the app came before startAt, as a named reset had passed: the next one does not

  constructor(
    private readonly retryMs: number,
    private readonly now: () => number,
  ) {}

  notBefore(): number {
    const named = this.named && !this.early ? this.named + 1_000 : Infinity;
    return Math.max(this.tryAt, Math.min(this.startAt, named));
  }

  holds(): boolean {
    return this.notBefore() > this.now();
  }

  // The app's own start has done no work yet.
  trying(): boolean {
    return this.tryAt > 0;
  }

  // When it is tried again where no account has room.
  noRoom(reset: string | null): number {
    return Math.max(reset ? Date.parse(reset) : this.now() + this.retryMs, this.tryAt);
  }

  names(resetsAt: string | null): boolean {
    this.named = resetsAt && Date.parse(resetsAt) > this.now() ? Date.parse(resetsAt) : null;
    return this.named !== null;
  }

  resetPassed(): boolean {
    return this.named !== null && this.named <= this.now();
  }

  // Its account said no. True: the app had started it, and it worked for a while since: this limit is news.
  refused(accountId: Id, resetsAt: string | null): boolean {
    this.names(resetsAt);
    this.refusedAt.set(accountId, this.now());
    this.tried.add(accountId);
    if (!this.tryAt) return this.startAt > 0 && this.startAt <= this.now();
    this.tryAt = this.now() + this.retryMs; // the app's own try did no work
    return false;
  }

  // The app starts it by itself on this account. Returns what takes that back: nothing was started.
  starts(accountId: Id): () => void {
    const { startAt, early } = this;
    if (!this.tryAt || this.tried.has(accountId)) this.tried.clear();
    this.early = startAt > this.now();
    this.tryAt = this.startAt = this.now() + this.retryMs;
    return () => void Object.assign(this, { tryAt: 0, startAt, early });
  }

  // Work clears what limits did to it before, but an account that was full a moment ago is not tried again at once.
  worked(): void {
    this.tried.clear();
    for (const [id, at] of this.refusedAt) if (at > this.now() - this.retryMs) this.tried.add(id);
    this.tryAt = 0;
  }

  fresh(): void {
    this.tried.clear();
    this.refusedAt.clear();
    this.tryAt = this.startAt = 0;
    this.early = false;
  }
}
