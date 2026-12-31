// The look of unheard.ts for a branch that no task of the app has. Most work is done by chats outside the app, which push their branches
// themselves: was something done, or warned of, that nobody told the user?
// - It spends the user's limits, so: one look for each commit that this Mac pushed since the app does this, never a second one. A commit
//   counts as looked at before the model is asked, on disk: not after a failure, a restart, or a push of the same again. The same change on
//   another base (a rebase) is no new one. An answer starts no turn and pushes nothing, so it cannot loop. All looks count among those of
//   the day that tasks have too, and what holds those holds these: the switch, Night mode, the rules, a full account.
// - Only in a project that the user trusts. Git is read as it is here (unheard-pushed.ts): no fetch, no question to GitHub.
// - It is about what a Claude chat told him. That chat is the one whose command pushed the branch, or the one that it works for. When the app
//   cannot say which, it does not look, and says so in its log. A branch of a task has the look of the task, and none here.
// - It waits until that chat had its turn to tell him what came of the work.
// - The points with which the agents closed their reports are asked about once, as most reports are of several branches: at the first of these that
//   has a look. A later look at the same branch asks again only about those that he was not told and does not know.
// - Work of its agents that ended without a push has a look too, with the one question that needs no change: once for each end (unheard-orders.ts).
//   Only a report that is new begins one, and they have at most half of the looks of a day. What the app asks, what he presses and a chat that asks
//   add no report, so none of these leads to another.
// - What others wrote is material, as in unheard.ts. No chat hears of an answer by itself. The chat that led the work can ask (`flockwork unheard`):
//   then the look of its own branches runs at once, as ever one for each commit. Which chat asks the app finds out itself (caller.ts). Once its turn
//   is over one small question says which of the findings that it got it told him, also once for each commit: that starts no turn either.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { usedAccount, type Account, type BranchFinding, type BranchLook, type Chat, type DoneFinding, type EngineEvent, type Id, type IsoTime, type OutsideText, type Project, type Task, type UnheardFinding } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { holdsQuote, sameQuote } from '../shared/quote.js';
import { isPoint, same } from '../shared/unheard.js';
import { cutTo } from '../shared/text.js';
import type { LoneAnswer } from './adapters/types.js';
import { isText, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';
import { askDone, asksIn, cleaned, dayOf, findingsIn, type HeardReport, inTurn, marked, materialOf, MODEL_READ, moreIn, RESTS, sentWords, toldIn, type ToldWords, type UnheardLook, withDid } from './unheard.js';
import { type AskedBranch, askedText, heldSays, isAnswer, loudOf } from './unheard-asked.js';
import { readChange } from './unheard-change.js';
import { Commands } from './unheard-commands.js';
import { checkedAgain, checkText, type DoneMaterial, partsOf, quietIn, ranOf, ROOM, sameDone } from './unheard-done.js';
import { type BranchWork, type Named, orderBehind, type Pusher, spokeSince, turnsForHim, type Whole, workOf } from './unheard-lead.js';
import { baseOfHead, beforeMerge, begunAt, type Folders, foldersOf, has, type Head, type Heads, headsOf, NoAnswer, type Pushed, pushedAt } from './unheard-pushed.js';
import { type Around, branchAt, type Cuts, mayHaveWritten, pusherOf, READ_MS } from './unheard-pusher.js';
import { hasReport, ordersOf, type OrderWork, reportedSince } from './unheard-orders.js';
import { type Line, type PointsMaterial, pointsMaterial, pointsOf } from './unheard-points.js';
import { DONE_SYSTEM, doneCheck, POINTS_QUESTION, QUESTIONS, SYSTEM, type Way, WAYS } from './unheard-ways.js';

const SETTLE_MS = 3_000; // after a chat came to rest
const DAY_MS = 24 * 3_600_000;
const FIRST = 'branchesSince'; // setting: since when the app looks at branches
const ORDERS = 'ordersSince'; // and since when at work that ended without a push
const HEADS = 'branchHeads '; // and the id of a project: how far each branch is that needs nothing more
const LATE_MS = 2 * 60_000; // the lines of a chat are here so long after its push, also when the app has just begun
const TELLS_MS = 10 * 60_000; // that the chat has to tell him what came back, as for a task
const AGAIN_MS = 60_000; // while somebody is at it
const WAITS_MS = 2 * DAY_MS; // for the end of Night mode, a limit or the day; then nobody waits for it any more
const MERGE_MS = 3 * DAY_MS; // so long the app looks whether a finding was merged
const KEPT = { looks: 10, ms: 14 * DAY_MS }; // of each chat; one with a finding that is open does not count among the ten
const NOBODY = {
  none: 'the app does not know which chat pushed it',
  two: 'two chats fit, and the app cannot tell which of them pushed it',
  gone: 'the app does not know which chat pushed it: a command that fits ran in a folder that is gone, and the app never saw that one in this project',
};
const OTHERS = 60; // branches whose names count, the newest
const TOLD = { words: 6, letters: 1_500 };
// A chat that asks gets its answer within this: Claude Code ends a command of its own after two minutes.
const ASK_MS = 110_000;
const ASK_AGAIN_MS = 2_000;
const LINES_MS = 15_000; // so long after it asked the lines of its push can still come
const AT_ONCE = 3; // looks that it waits for, or questions whether he was told
const SAME = 'its change had one already';
const NOTHING = 'Flockwork has nothing on it for this chat: it does not know that this chat pushed it, or had no look at it.';
const NO_CHAT = 'Flockwork could not tell which Claude chat asks, so it says nothing. Run this in the shell of the Claude chat that leads the work, while the app shows that chat.';

export interface BranchDeps {
  store: Store;
  now(): number;
  projects(): Iterable<Project>; // that the user trusts
  tasks(): Iterable<Task>;
  task(id: Id): Task | undefined;
  chat(id: Id): Chat | undefined; // also one off the map
  chats(): Iterable<Chat>;
  account(id: Id | null): Account | undefined;
  sees(accountId: Id, chat: Chat): boolean;
  refuses(lead: Chat, account: Account, model: string): string | null;
  whole: Whole;
  outsideAt(line: { chatId: Id; seq: number; at: IsoTime }, agent: string): Promise<OutsideText | null>;
  emit(event: EngineEvent): void;
  log(line: string): void;
}
type Shared = Pick<UnheardLook, 'setting' | 'gate' | 'shut' | 'endsFull' | 'spend' | 'tell' | 'askModel'>;
interface Lead {
  chat: Chat;
  accountId: Id | null;
}
// A commit that could have its look now.
interface Next {
  project: Project;
  head: Head;
  w: Waiting;
  all: Heads;
  folders: () => Promise<Folders>;
  over(): void; // it needs nothing more
}
// What is known of a commit that had no look yet, so that neither git nor all lines of the chats are read again while it waits.
interface Waiting {
  head: Head; // also when the branch is gone here meanwhile
  first: number; // when the app met it
  later: number; // not before then, unless a chat came to rest
  pushed?: Pushed | null;
  by?: Pusher;
  base?: { of: string; is: string | null }; // what it is compared with, while the base stands at `of`
  came: number; // the last report that the leading chat got
  work?: { upTo: string; is: BranchWork };
  misses: number; // how often git could not say what it changed
  round?: Commands; // in which nobody was found that pushed it
  cuts: Cuts;
  works?: boolean; // its chat asked, and an agent or a chat still works on it
}
// A chat that asks what he was not told of its branches.
interface Call {
  chatId: Id;
  names: readonly string[]; // none: those of its last work
  at: IsoTime;
  rows: (AskedBranch & { lookId?: Id })[];
  not?: string; // why it gets nothing
  open: boolean; // something can be known in a moment
  before?: boolean; // they are of the work before his last order
}
export interface Asked {
  ok: boolean;
  text: string;
  got(): void; // it has the answer
}

type Finding = BranchLook['findings'][number];
const isLoud = (f: DoneFinding | UnheardFinding): boolean => ('what' in f ? !f.quiet : !!f.stop || !(f.kind === 'open' || isPoint(f)));
const bothOf = (f: Finding | UnheardFinding): (Finding | UnheardFinding)[] => ('what' in f && f.warned ? [f, f.warned] : [f]); // one matter, in one row
// Did he know these words whole? A point is a few words, which another one can hold by chance: then both have to be the same.
const sameWords = (known: UnheardFinding, f: UnheardFinding): boolean => holdsQuote(known.text, f.text) && (!(isPoint(known) || isPoint(f)) || holdsQuote(f.text, known.text));
// Is it the same matter at another branch? Words of the same report that he knew whole, or the same line of the same command, whatever the model
// says of it. What the change shows is of its own branch.
const sameElsewhere = (known: Finding | UnheardFinding, f: Finding | UnheardFinding): boolean =>
  bothOf(known).some((k) => 'seq' in k.place && 'seq' in f.place && k.place.seq === f.place.seq && k.place.chatId === f.place.chatId && ('what' in f ? 'what' in k && k.line === f.line : !('what' in k) && k.at === f.at && sameWords(k, f)));
const pointsIn = (l: BranchLook): UnheardFinding[] => l.points?.list ?? [];
const allOf = (l: BranchLook): (Finding | UnheardFinding)[] => [...l.findings, ...pointsIn(l)];
// What stands on its page of what he was told.
const toldLast = (told: readonly ToldWords[]): BranchLook['told'] => told.filter((w) => w.about).slice(-TOLD.words).map((w) => ({ at: w.at, text: cutTo(w.text, TOLD.letters), place: w.place }));
// The points of reports that this look asked about.
const askedIn = (l: BranchLook): UnheardFinding[] => [...l.findings.flatMap(bothOf).filter(isPoint), ...pointsIn(l)];
// Of one branch, or of one order, the newest look counts.
const workOfLook = (l: Pick<BranchLook, 'chatId' | 'order' | 'remote'>): string => (l.order ? `order ${l.chatId} ${l.order}` : l.remote);
const isOpen = (l: BranchLook): boolean => l.findings.some((f) => f.loud && !f.did); // with a loud finding that he did nothing with

export class BranchLooks {
  private looks: BranchLook[];
  private readonly due = new Set<Id>(); // projects
  private readonly waiting = new Map<Id, Map<string, Waiting>>(); // by project and commit
  private readonly stood = new Map<Id, Map<string, { branch: string | null; at: number }>>(); // by project: the folders that git named, and when last
  private readonly commands = new Map<Id, Commands>(); // by project, for one round
  private readonly pushers = new Map<Id, Pusher>(); // by look, since the app began
  private readonly lines = new Map<Id, readonly Line[]>(); // by look: the points of reports that a model reads now
  // By chat, how far its lines are read for work without a push, and since when some of it waits. No entry: they were not read since the app began.
  private readonly ends = new Map<Id, { upTo: number; waits: number | null }>();
  private readonly mergesAt = new Map<Id, string>(); // where the base stood when git said last that it has not the commit of this look
  private readonly rested = new Set<Id>(); // projects of which a chat came to rest since git was asked
  private readonly rests = new Map<Id, string>(); // by chat: since which turn and where it rests; '': it does not
  private shutFor: string | null = null; // as the log has it
  private readonly said = new Set<string>(); // in the log
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null; // one branch after the other
  private readonly reading = new Set<Promise<void>>(); // questions that a model has now
  private readonly calls: { go(): Promise<void>; drop(): void }[] = []; // of chats that ask: before all else
  private readonly unsaid = new Map<Id, number>(); // by look: up to this line its chat told him nothing since it asked
  private wake = (): void => {}; // a round that waits for a model lets go
  private readonly why = new Map<string, string>(); // by commit: why it had no look
  private askMs = ASK_MS;

  constructor(
    private readonly deps: BranchDeps,
    private readonly shared: Shared,
    private readonly settleMs = SETTLE_MS,
  ) {
    this.looks = deps.store.listBranchLooks();
  }

  get list(): BranchLook[] {
    return this.looks;
  }

  private get pushed(): BranchLook[] {
    return this.looks.filter((l) => !l.order);
  }

  // Once the projects are there. The app ended while the model read: that commit had its look.
  start(): void {
    const { store } = this.deps;
    for (const key of [FIRST, ORDERS]) if (!store.setting(key)) store.putSetting(key, this.iso());
    for (const l of this.looks) if (l.asked?.check === 'runs') this.put({ ...l, asked: { ...l.asked, check: 'over' } }); // that was its question
    for (const l of this.looks) if (l.state === 'asking') this.put({ ...l, state: 'not', reports: { why: 'failed', ...l.reports }, change: { why: 'failed', ...l.change } });
    this.turn();
  }

  async shutdown(): Promise<void> {
    this.stop.abort(new Error('The app is closing.'));
    if (this.timer) clearTimeout(this.timer);
    for (const c of this.calls.splice(0)) c.drop();
    await this.busy;
    await Promise.all(this.reading);
  }

  // Every event of the engine comes by here: no disk, and no git.
  saw(event: EngineEvent): void {
    if (event.type !== 'chat') return;
    const { id, state, projectId, taskId, lastTurnAt, leftAt, removedAt } = event.chat;
    const now = RESTS.includes(state) ? [projectId, taskId, lastTurnAt, leftAt, removedAt].join(' ') : '';
    const was = this.rests.get(id);
    this.rests.set(id, now);
    // One that rests already can say a lot, and each round asks git. The round of every minute sees what else there is.
    if (!now || now === was) return;
    for (const w of this.waiting.get(projectId)?.values() ?? []) w.later = 0;
    this.rested.add(projectId);
    this.soon(projectId);
  }

  // Every minute, and when Night mode, a rule or the switch changed.
  turn(): void {
    this.tidy();
    for (const p of this.deps.projects()) this.soon(p.id);
  }

  private soon(projectId: Id): void {
    this.due.add(projectId);
    this.wait();
  }

  private wait(): void {
    if (this.timer || this.busy || !(this.due.size || this.calls.length) || this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.busy = this.run().finally(() => {
        this.busy = null;
        this.wait();
      });
    }, this.calls.length ? 0 : this.settleMs);
    this.timer.unref();
  }

  // The model reads, and the round can go on.
  private reads(work: Promise<void>): void {
    const its = work.catch((err: unknown) => void (this.stop.signal.aborted || this.log(`a question about a pushed branch failed: ${appError(err)}`))).finally(() => this.reading.delete(its));
    this.reading.add(its);
  }
  // Nobody reads any more. False: a chat asks, and that comes first.
  private free(): Promise<boolean> {
    return this.room(1);
  }
  // Less than so many read.
  private async room(most = AT_ONCE): Promise<boolean> {
    while (this.reading.size >= most && !this.calls.length) await Promise.race([...this.reading, new Promise<void>((r) => (this.wake = r))]);
    return !this.calls.length;
  }

  private async run(): Promise<void> {
    while (this.calls.length && !this.stop.signal.aborted) await this.calls.shift()!.go();
    for (const id of this.due) {
      const project = this.project(id);
      if (project) await this.hears(project).catch((err: unknown) => void (this.stop.signal.aborted || this.log(`looking whether findings were told in project ${id.slice(0, 8)} failed: ${appError(err)}`)));
      if (this.stop.signal.aborted || this.calls.length) return; // all of it is still due
    }
    const next: Next[] = [];
    const due = [...this.due];
    for (const id of due) {
      this.due.delete(id);
      const project = this.project(id);
      if (project) next.push(...(await this.scan(project).catch((err: unknown) => (this.stop.signal.aborted || this.log(`looking at the pushed branches of project ${id.slice(0, 8)} failed: ${appError(err)}`), []))));
      if (this.stop.signal.aborted) return;
    }
    // The looks of a day may not be enough for all: the newest push first, and what is merged already last.
    const merged = ({ w }: Next) => w.base!.is !== w.base!.of;
    next.sort((a, b) => Number(merged(a)) - Number(merged(b)) || b.w.pushed!.at - a.w.pushed!.at || b.head.madeAt - a.head.madeAt);
    for (const [i, n] of next.entries()) {
      if (!(await this.free())) return next.slice(i).forEach((x) => this.due.add(x.project.id));
      if (this.shared.shut()) return;
      const { today, most } = this.shared.setting;
      // Else those of yesterday would have all looks of a day before it has a push of its own.
      if (merged(n) && dayOf(n.w.pushed!.at) !== dayOf(this.deps.now()) && today * 2 >= most) this.once(`the look at the pushed commit ${n.head.commit.slice(0, 8)} waits: it is merged, and the looks that are left today are for newer pushes`);
      else if (this.project(n.project.id) && (await this.tries(n.head, n.w, () => this.isOver(n)))) n.over();
      if (this.stop.signal.aborted) return;
    }
    // Behind the branches: their looks say more.
    for (const [i, id] of due.entries()) {
      const project = this.project(id);
      if (project && !(await this.ended(project))) return due.slice(i).forEach((x) => this.due.add(x));
      if (this.stop.signal.aborted) return;
    }
    await this.free();
  }

  private project(id: Id): Project | undefined {
    return [...this.deps.projects()].find((p) => p.id === id);
  }

  /* ---------- which commits ---------- */

  // Those that can have their look now. asks: a chat asks, so all is read also while nothing can have one.
  private async scan(project: Project, asks = false): Promise<Next[]> {
    const { store } = this.deps;
    // First what needs no git: each minute it would be asked for nothing.
    const shut = asks ? null : this.shared.shut();
    if (shut && this.shutFor !== shut.why) this.log(`the look at pushed branches waits: ${shut.why}`);
    if (!asks) this.shutFor = shut?.why ?? null;
    const merges = this.mayMerge(project);
    // Night mode and the number of the day end by themselves, and until then a branch can be merged and gone. So once after each chat that came to
    // rest git says what was pushed.
    if (shut && (shut.why === 'off' || shut.why === 'rules' || !(merges.length || this.rested.has(project.id)))) return [];
    const rested = this.rested.delete(project.id);
    const all = await headsOf(project);
    if (!all) {
      if (rested) this.rested.add(project.id); // git was not asked yet
      return [];
    }
    for (const l of merges) await this.seeMerge(project, l, all);
    const { heads } = all;
    const known = saved(store, HEADS + project.id);
    const was = mapOf(known, isText);
    const tasks = new Set([...this.deps.tasks()].flatMap((t) => (t.projectId === project.id ? [t.branch, t.codeBranch] : [])));
    const old = Date.parse(this.since) - DAY_MS;
    const over = new Map<string, string>();
    for (const h of heads) {
      // At the first look at a project most branches are from long before.
      if (was[h.ref] === h.commit || (!known && h.madeAt < old)) over.set(h.ref, h.commit);
      else if (tasks.has(h.branch)) {
        over.set(h.ref, h.commit);
        this.log(`the look at the pushed commit ${h.commit.slice(0, 8)} did not take place: it is of a task, which has a look of its own`);
      }
    }
    const keep = () => {
      const now = JSON.stringify(Object.fromEntries(over));
      if (now !== store.setting(HEADS + project.id)) store.putSetting(HEADS + project.id, now);
    };
    keep();
    const before = this.waiting.get(project.id);
    const waiting = new Map<string, Waiting>();
    this.waiting.set(project.id, waiting);
    const wentOn = (commit: string, w: Waiting) => heads.some((h) => h.ref === w.head.ref && h.commit !== commit);
    for (const h of heads) {
      if (over.has(h.ref)) continue;
      // Two branches can stand on one commit, and what is known of it is of one of them. When that one went on, the other begins anew.
      const known = before?.get(h.commit);
      waiting.set(h.commit, known && !wentOn(h.commit, known) ? known : { head: h, first: this.deps.now(), later: 0, came: 0, misses: 0, cuts: new Map() });
    }
    // Deleted on the server and here: its commit is still here, and so is all that is known of it.
    for (const [commit, w] of before ?? []) if (w.pushed && !heads.some((h) => h.ref === w.head.ref) && !tasks.has(w.head.branch)) waiting.set(commit, w);
    for (const [commit, w] of before ?? []) if (!waiting.has(commit) && wentOn(commit, w)) this.no(w.head, 'its branch stands at another commit now');
    this.commands.set(project.id, new Commands());
    let folders: Promise<Folders> | null = null;
    const foldersNow = () => (folders ??= this.foldersOf(project));
    await foldersNow().catch(() => (folders = null)); // each time: one can be gone right after the push
    const next: Next[] = [];
    for (const [commit, w] of waiting) {
      const { head } = w;
      const n: Next = {
        ...{ project, head, w, all, folders: foldersNow },
        over: () => {
          if (heads.some((h) => h.ref === head.ref)) over.set(head.ref, commit);
          waiting.delete(commit);
          keep();
        },
      };
      if (await this.tries(head, w, () => this.isOut(n, !!shut))) n.over();
      else if (!shut && w.base && w.later <= this.deps.now()) next.push(n);
      if (this.stop.signal.aborted) return [];
    }
    return next;
  }

  // As git has them now, and those that are gone since, for as long as a branch can wait. One that is there again, for another branch or
  // another repository, is only what git says now.
  private async foldersOf(project: Project): Promise<Folders> {
    const { of, all, now: there } = await foldersOf(project);
    const now = this.deps.now();
    const stood = this.stood.get(project.id) ?? new Map<string, { branch: string | null; at: number }>();
    this.stood.set(project.id, stood);
    for (const f of all) stood.set(f, { branch: null, at: now });
    for (const [branch, f] of of) stood.set(f, { branch, at: now });
    for (const [f, { at }] of stood) if (now - at > WAITS_MS) stood.delete(f);
    const gone = [...stood].filter(([f]) => !all.includes(f) && !existsSync(f));
    return { of: new Map([...gone.flatMap(([f, { branch }]): [string, string][] => (branch ? [[branch, f]] : [])), ...of]), all: [...all, ...gone.map(([f]) => f)], now: there };
  }

  // True: it is over. When git did not answer it is not: git can answer the next time.
  private async tries(head: Head, w: Waiting, step: () => Promise<boolean>): Promise<boolean> {
    return step().catch((err: unknown) => {
      if (this.stop.signal.aborted) return false;
      this.once(`the look at the pushed commit ${head.commit.slice(0, 8)} is tried again: ${err instanceof NoAnswer ? 'git did not answer' : appError(err)}`);
      w.later = this.deps.now() + AGAIN_MS;
      return this.deps.now() - w.first > WAITS_MS && this.no(head, 'git did not answer for two days');
    });
  }
  private no(head: Head, why: string): true {
    this.why.set(head.commit, why);
    this.log(`the look at the pushed commit ${head.commit.slice(0, 8)} did not take place: ${why}`);
    return true;
  }

  // What git says of it. True: there is nothing to look at. pushedOnly: nothing can have a look now, so the rest can wait.
  private async isOut({ project, head, w, all }: Next, pushedOnly: boolean): Promise<boolean> {
    const { deps } = this;
    const now = deps.now();
    if (deps.store.branchTried(head.commit)) return true;
    if (w.later > now) return false;
    const pushed = (w.pushed ??= await pushedAt(project, head));
    if (!pushed) return this.no(head, 'git here does not say that this Mac pushed it');
    const { at } = pushed;
    if (at + 999 < Date.parse(this.since)) return true; // git keeps whole seconds
    if (now - at > WAITS_MS) return this.no(head, 'it waited for two days');
    if (pushedOnly) return false;
    const tip = baseOfHead(project, head.ref, head.branch, all);
    if (!tip) return this.no(head, 'its base is not here');
    // Merged before the look could run: then with the base as it was before that merge.
    if (w.base?.of !== tip) w.base = { of: tip, is: await this.baseAt(project, head, tip) };
    return !w.base.is && this.no(head, 'the base has it already');
  }

  private async baseAt(project: Project, head: Head, tip: string): Promise<string | null> {
    return (await has(project, tip, head.commit)) ? beforeMerge(project, tip, head.commit) : tip;
  }

  private async around(all: Heads, folders: Next['folders']): Promise<Around> {
    return { store: this.deps.store, whole: this.deps.whole, heads: all.heads, folders: await folders() };
  }

  // Who pushed it, and for which chat of the user. no: why the app does not look at it. Null: that can be known in a moment.
  private async whoseIs({ project, head, w, all, folders }: Next): Promise<{ by: Pusher; lead: Lead } | { no: string } | null> {
    const { deps } = this;
    const had = w.by && deps.chat(w.by.chat.id);
    const by = had ? { ...w.by!, chat: had } : await pusherOf([...deps.chats()].filter((c) => c.projectId === project.id), head, w.pushed!, await this.around(all, folders), w.cuts);
    // The lines of a chat can come some time after its push, also when the app has just begun.
    if (!by || typeof by === 'string') return deps.now() - w.first < LATE_MS ? null : { no: NOBODY[by ?? 'none'] };
    w.by = by;
    const lead = this.leadOf(by.chat);
    if (!lead) return { no: 'the app does not know for which chat of the user it was pushed' };
    const inTask = [by.chat, lead.chat].some((c) => timesIn(c, deps.task).some((t) => t.from <= by.at && (!t.to || t.to >= by.at)));
    if (inTask) return { no: 'a chat of a branch that the app made pushed it' };
    const account = deps.account(lead.accountId);
    if ((account ?? deps.account(lead.chat.accountId))?.provider !== 'claude') return { no: 'no Claude chat led it' };
    if (lead.accountId && !deps.sees(lead.accountId, by.chat)) return { no: "the leading chat's account may not see the one that pushed it" };
    return { by, lead };
  }

  // True: this commit needs nothing more. asked: since when the leading chat waits for it. Then its look does not wait for the end of its turn, but
  // for those that still work on the branch: there is no second one for their reports.
  private async isOver(n: Next, asked?: IsoTime): Promise<boolean> {
    const { project, head, w, all, folders } = n;
    const { deps } = this;
    const now = deps.now();
    if (deps.store.branchTried(head.commit)) return true; // under another name, a moment ago
    const { at } = w.pushed!;
    const base = w.base!.is!;
    const waits = (until: number) => ((w.later = until), false);
    const no = (why: string) => this.no(head, why);
    const who = await this.whoseIs(n);
    if (!who) return waits(now + LATE_MS / 4);
    if ('no' in who) return no(who.no);
    const { by, lead } = who;
    const not = this.held(lead);
    if (not) return this.once(`the look at the pushed commit ${head.commit.slice(0, 8)} waits: ${not.why}`), false;
    const tells = (came: number, agents: ReadonlySet<string>): number => {
      if (!asked) return this.tellsUntil(lead.chat, by, came, agents);
      w.works = this.atWork(lead.chat, by, agents);
      return w.works ? deps.now() + AGAIN_MS : 0;
    };
    const early = tells(w.came, new Set(by.agent ? [by.agent] : []));
    if (early > now) return waits(early);
    const upTo = `${deps.store.lastSeq(lead.chat.id)} ${deps.store.lastSeq(by.chat.id)}`;
    if (w.work?.upTo !== upTo) w.work = { upTo, is: await this.workFor(project, head, at, by, lead, w) };
    const work = w.work.is;
    const last = (reports: BranchWork['reports']) => Math.max(0, ...reports.map((r) => Date.parse(r.at)));
    w.came = last(work.reports.filter((r) => !r.unplaced));
    // Agents whose order does not name the branch can go on without an end, one after the other: for them the look waits only so long after the push.
    // A chat that asks can ask again.
    const helps = () => Math.min(Date.parse(by.at) + TELLS_MS, this.tellsUntil(lead.chat, by, last(work.reports.filter((r) => r.unplaced)), work.helpers, true));
    const until = () => (asked ? tells(w.came, new Set([...work.agents, ...work.helpers])) : Math.max(tells(w.came, work.agents), helps()));
    if (until() > now) return waits(until());
    const apart = [...deps.chats()].filter((c) => !deps.sees(lead.accountId!, c));
    if (apart.length) {
      const here = await this.around(all, folders);
      const near = apart.filter((c) => c.projectId === project.id || branchAt(c.cwd, here.folders.of) !== undefined);
      const from = Math.max(at - KEPT.ms, (await begunAt(project, base, head.commit)) - DAY_MS);
      if (await mayHaveWritten(near, head, from, at + READ_MS, here)) return no("a chat that the leading chat's account may not see may have written on the branch");
    }
    return this.look(project, head, base, by, lead, w, work, () => !this.held(lead) && until() <= deps.now(), asked);
  }

  // What went to and from the leading chat for this branch, as it is now. at: of its push, ms. mine: while it waits for its look.
  private async workFor(project: Project, head: Head, at: number, by: Pusher, lead: Lead, mine: Waiting | null): Promise<BranchWork> {
    const { deps } = this;
    // As git has them now: looks at other branches can have run since this round began, and a chat went on pushing.
    const all = await headsOf(project);
    if (!all) throw new NoAnswer();
    const { heads } = all;
    const fresh = await this.foldersOf(project);
    const folders = fresh.of;
    const names = heads.filter((h) => h.branch !== head.branch).sort((a, b) => b.madeAt - a.madeAt).slice(0, OTHERS);
    const isGone = (branch: string) => branch !== head.branch && !heads.some((h) => h.branch === branch);
    const pushes = await this.pushesFor(lead, project, mine, { store: deps.store, whole: deps.whole, heads, folders: fresh });
    const commands = this.commands.get(project.id) ?? new Commands();
    this.commands.set(project.id, commands);
    await commands.know(new Map(fresh.now.map((w) => [w.path, w.branch])));
    const named = (branch: string, commit: string): Named => {
      const looks = this.pushed.filter((l) => l.projectId === project.id && l.branch === branch);
      const pushedAt = [...looks.map((l) => l.pushedAt), ...(pushes.get(branch) ?? []).map((p) => p.at)].sort().at(-1);
      return { branch, commit, folder: folders.get(branch) ?? null, pull: looks.find((l) => l.pull)?.pull ?? null, pushes: pushes.get(branch), ...(pushedAt ? { pushedAt } : {}) };
    };
    // Git also compares a new branch with the pushed one that it was made from. So only when that one is not here under its own name.
    const follows = (branch: string) => ((up) => (up && !all.here.has(up) ? up : null))(heads.find((h) => h.ref === all.here.get(branch))?.branch);
    // An order names a branch also when it is merged and deleted since: those that had a look, and those that were pushed for this chat.
    const seen = new Map<string, string>();
    for (const l of this.pushed) if (l.projectId === project.id && isGone(l.branch) && !seen.has(l.branch) && seen.size < OTHERS) seen.set(l.branch, l.commit);
    for (const w of this.waiting.get(project.id)?.values() ?? []) if (pushes.has(w.head.branch) && isGone(w.head.branch)) seen.set(w.head.branch, w.head.commit);
    const here = fresh.now.flatMap(({ branch: b, head: tip }) => (!b || b === project.baseBranch || !isGone(b) ? [] : [{ ...named(b, tip), here: true, follows: follows(b), seen: seen.has(b) }]));
    const gone = [...seen].filter(([b]) => !here.some((n) => n.branch === b)).map(([b, commit]) => ({ ...named(b, commit), seen: true }));
    const apart = [...deps.projects()].flatMap((p) => (`${project.repoPath}/`.startsWith(`${p.repoPath}/`) ? [] : [p.repoPath]));
    return workOf(deps.store, lead.chat, by, named(head.branch, head.commit), [...names.map((h) => named(h.branch, h.commit)), ...gone, ...here], commands, deps.whole, new Date(at - KEPT.ms).toISOString(), [...deps.tasks()].filter((t) => t.projectId === project.id), apart);
  }

  // Which other branches were pushed for this lead, as far as that is known: of those that wait, and of those that had their look since the
  // app began. Of an older look nobody knows who pushed, so not whether the lead's account may see that chat: no word of it then.
  private async pushesFor(lead: Lead, project: Project, mine: Waiting | null, around: Around): Promise<Map<string, Pusher[]>> {
    const { deps } = this;
    const out = new Map<string, Pusher[]>();
    const add = (branch: string, by: Pusher) => {
      if (!lead.accountId || deps.sees(lead.accountId, by.chat)) out.set(branch, [...(out.get(branch) ?? []), by]);
    };
    for (const l of this.looks) if (l.projectId === project.id && l.chatId === lead.chat.id && this.pushers.has(l.id)) add(l.branch, this.pushers.get(l.id)!);
    const chats = [...deps.chats()].filter((c) => c.projectId === project.id);
    const round = this.commands.get(project.id);
    for (const w of this.waiting.get(project.id)?.values() ?? []) {
      if (w === mine || !w.pushed || (!w.by && w.round === round)) continue;
      const by = w.by ?? (await pusherOf(chats, w.head, w.pushed, around, w.cuts));
      w.round = round;
      if (!by || typeof by === 'string') continue;
      w.by = by;
      if (this.leadOf(by.chat)?.chat.id === lead.chat.id) add(w.head.branch, by);
    }
    return out;
  }

  private held({ chat, accountId }: Lead): ReturnType<Shared['gate']> {
    return this.shared.gate({ chat, accountId }, false, (account, model) => this.deps.refuses(chat, account, model));
  }

  // The chat that the user talks to: not one that another chat runs, or opened without a word of his. Null: that other chat is not known.
  private leadOf(pusher: Chat): Lead | null {
    let chat = pusher;
    for (let n = 0; n < 20; n++) {
      if (chat.found !== 'command' && (!chat.parentId || chat.userSpokeAt)) return { chat, accountId: usedAccount(chat) };
      const up = chat.parentId ? this.deps.chat(chat.parentId) : undefined;
      if (!up) return null;
      chat = up;
    }
    return null;
  }

  /* ---------- was it merged? ---------- */

  // Only where he may still see a finding that he did nothing with.
  private mayMerge(project: Project): BranchLook[] {
    const from = new Date(this.deps.now() - MERGE_MS).toISOString();
    return this.pushed.filter((l) => l.projectId === project.id && !l.merged && l.at >= from && isOpen(l));
  }

  // Git is asked again only when the base moved.
  private async seeMerge(project: Project, look: BranchLook, all: Heads): Promise<void> {
    const here = all.bases.get(`refs/heads/${project.baseBranch}`);
    const bases = new Set([baseOfHead(project, `refs/remotes/${look.remote}`, look.branch, all), here].filter((b) => !!b)) as Set<string>;
    const stand = [...bases].join(' ');
    if (this.mergesAt.get(look.id) === stand) return;
    try {
      for (const base of bases) if (await has(project, base, look.commit)) return this.put({ ...(this.looks.find((l) => l.id === look.id) ?? look), merged: this.iso() });
      this.mergesAt.set(look.id, stand);
    } catch {
      // git can answer the next time
    }
  }

  /* ---------- did it have its turn to tell him? ---------- */

  private atWork(lead: Chat, by: Pusher, agents: ReadonlySet<string>): boolean {
    return (by.chat !== lead && inTurn(by.chat)) || [lead, by.chat].some((c) => !!c.agents?.some((a) => a.state === 'working' && agents.has(a.callId)));
  }

  // Until when it has time for that, as far as is known now. came: the last report that it got. 0: it had its turn.
  // helps: also for a report that came after a push of its own.
  private tellsUntil(lead: Chat, by: Pusher, came: number, agents: ReadonlySet<string>, helps = false): number {
    if (this.atWork(lead, by, agents)) return this.deps.now() + AGAIN_MS;
    const works = inTurn(lead);
    const last = Date.parse(lead.lastTurnAt ?? '') || 0;
    const pushed = Date.parse(by.at);
    // The turn that pushed it. When it waits there for him, that can be for the merge: then only so long as for a report.
    if (by.chat === lead && !by.agent && !(helps && came > pushed)) return !works || last >= pushed ? 0 : asksIn(lead) ? pushed + TELLS_MS : this.deps.now() + AGAIN_MS;
    const newest = Math.max(pushed, came);
    if (!works && (last >= newest || !!lead.closedAt || !RESTS.includes(lead.state))) return 0;
    return newest + TELLS_MS;
  }

  /* ---------- the look ---------- */

  private async look(project: Project, head: Head, base: string, by: Pusher, lead: Lead, w: Waiting, work: BranchWork, may: () => boolean, asks?: IsoTime): Promise<boolean> {
    const { deps, shared } = this;
    const { store } = deps;
    const { asked, orders, reports, told, whose } = work;
    const { secrets, compared, change, commands } = await cleaned(store, { title: head.branch, pull: null, reports, words: told, told, asked, orders, whose }, (known) =>
      readChange(project.repoPath, base, head.commit, known, this.stop.signal).catch((err: unknown) => {
        if (!this.stop.signal.aborted) this.log(`reading what the pushed commit ${head.commit.slice(0, 8)} changed failed: ${appError(err)}`);
        return undefined;
      }),
    );
    if (change === undefined && ++w.misses < 3) return (w.later = deps.now() + AGAIN_MS), false;
    // Without the places, which another base moves.
    const sum = change ? createHash('sha256').update(change.lines.filter((l) => l.changed).map((l) => `${'file' in l.place ? `${l.place.file} ${l.place.gone}` : ''} ${l.text}`).join('\n')).digest('hex') : '';
    if (store.branchTried(head.commit, sum)) {
      store.putBranchTried(head.commit, sum, this.iso());
      return this.no(head, SAME);
    }
    const one = compared.reports.length ? materialOf({ title: compared.title, reports: compared.reports, told: compared.told, pull: null }) : null;
    const { was, others } = this.pointsBefore(project.id, { chatId: lead.chat.id, remote: head.ref.slice('refs/remotes/'.length) }, compared.reports);
    const three = pointsMaterial({ title: compared.title, reports: compared.reports, told: compared.told }, was, others);
    let two: { material: DoneMaterial; parts: ReturnType<typeof partsOf> } | null = null;
    if (change) {
      const material: DoneMaterial = { title: head.branch, asked, orders, reports, told: toldIn({ reports, told: compared.told }, ROOM.told), change, ran: await ranOf(store, commands, secrets), beside: work.beside, away: work.away };
      two = { material, parts: partsOf(material, secrets) };
    }
    // Reading took a moment: once more, right before it costs something.
    const now = await headsOf(project);
    const moved = now?.heads.some((h) => h.ref === head.ref && h.commit !== head.commit);
    // All of this is not read again each minute. A chat that comes to rest ends the wait.
    if (this.stop.signal.aborted || !this.project(project.id) || !now || moved || !may()) return (w.later = deps.now() + TELLS_MS), false;
    const way = WAYS.claude!;
    const at = this.iso();
    const asksAny = !!(one || two || three?.text);
    const start: BranchLook = {
      ...{ id: randomUUID(), chatId: lead.chat.id, chatName: lead.chat.name, projectId: project.id, remote: head.ref.slice('refs/remotes/'.length), branch: head.branch, commit: head.commit, pushedAt: by.at, pull: work.pull },
      by: { chatId: by.chat.id, agent: by.agent },
      ...(asks ? { asked: { at: asks } } : {}),
      ...{ at, state: asksAny ? 'asking' : 'not', model: way.name, began: work.began, findings: [] },
      told: toldLast(compared.told),
      reports: { read: one?.reports.length ?? 0, leftOut: reports.length - (one?.reports.length ?? 0), ...(one ? {} : { why: reports.length ? 'big' : 'none' }) },
      change: { letters: { read: change?.read ?? 0, of: change?.of ?? 0 }, commands: { read: two?.material.ran.read ?? 0, of: commands.length }, ...(two ? {} : { why: change === null ? 'big' : 'failed' }) },
    };
    this.begin(start, [head.commit, sum], three, asksAny);
    this.pushers.set(start.id, by);
    if (asksAny) this.reads(this.ask(start, lead, way, one, two, three).finally(() => this.lines.delete(start.id)));
    return true;
  }

  // The points of reports that looks before have: those of this work, and those of other work of the same chat, which are not asked about again. Of
  // each branch or order the newest look counts, as in the window, and one that a model reads now.
  private pointsBefore(projectId: Id, work: Pick<BranchLook, 'chatId' | 'order' | 'remote'>, reports: readonly HeardReport[]): { was: UnheardFinding[]; others: Line[] } {
    const seen = new Set<string>();
    const mine = this.looks.filter((l) => l.projectId === projectId && l.chatId === work.chatId && l.state === 'looked' && !seen.has(workOfLook(l)) && !!seen.add(workOfLook(l)));
    const isIt = (l: BranchLook) => workOfLook(l) === workOfLook(work);
    const reads = this.looks.filter((l) => l.chatId === work.chatId && !isIt(l)).flatMap((l) => this.lines.get(l.id) ?? []);
    // A session that was forked, or went on in a new file, has the reports of the first one, with their times.
    const copied = this.looks.filter((l) => l.projectId === projectId && l.chatId !== work.chatId && l.state === 'looked').flatMap(askedIn);
    const twins = copied.flatMap((p) => reports.filter((r) => r.agent && r.at === p.at && r.name === p.by.agent).map((r) => ({ ...p, place: r.place })));
    return { was: mine.filter(isIt).flatMap(askedIn), others: [...mine.filter((l) => !isIt(l)).flatMap(askedIn), ...reads, ...twins] };
  }

  /* ---------- work that ended without a push ---------- */

  // What the agents of the chats of a project reported for an order for which nothing was pushed. False: a chat asks, and that comes first.
  private async ended(project: Project): Promise<boolean> {
    const { deps } = this;
    if (this.shared.shut()) return true;
    if (this.shared.endsFull) return this.once(`the looks at work without a push wait: they had half of the looks of ${dayOf(deps.now())}`), true;
    for (const c of [...deps.chats()].filter((x) => x.projectId === project.id && deps.now() - (Date.parse(x.lastTurnAt ?? '') || 0) < WAITS_MS)) {
      if (inTurn(c) || c.taskId) continue;
      const lead = this.leadOf(c);
      if (lead?.chat.id !== c.id || !lead.accountId || deps.account(lead.accountId)?.provider !== 'claude' || this.held(lead)) continue;
      const upTo = deps.store.lastSeq(c.id);
      const had = this.ends.get(c.id);
      // Its lines of two weeks are not read again each moment while an agent works: only after its next turn, or after some time.
      const often = c.agents?.some((a) => a.state === 'working') ? TELLS_MS : AGAIN_MS;
      if (had && (had.waits === null ? had.upTo === upTo : deps.now() - had.waits < often && !(Date.parse(c.lastTurnAt!) > had.waits))) continue;
      const from = new Date(Math.max(Date.parse(deps.store.setting(ORDERS) ?? this.iso()), deps.now() - WAITS_MS)).toISOString();
      try {
        if (had?.waits == null && !(await reportedSince(deps.store, c.id, had?.upTo ?? 0, from))) this.ends.set(c.id, { upTo, waits: null });
        else {
          let waits = false;
          for (const work of await ordersOf(deps.store, c, deps.whole, new Date(deps.now() - KEPT.ms).toISOString())) {
            if (!(await this.free())) return false;
            if (!(await this.endOf(project, lead, work, from))) waits = true;
            if (this.stop.signal.aborted) return true;
          }
          this.ends.set(c.id, { upTo, waits: waits ? deps.now() : null });
        }
      } catch (err: unknown) {
        if (this.stop.signal.aborted) return true;
        this.ends.set(c.id, { upTo, waits: deps.now() });
        this.once(`looking at the work of chat ${c.id.slice(0, 8)} without a push failed: ${appError(err)}`);
      }
    }
    return true;
  }

  // True: this end needs nothing more.
  private async endOf(project: Project, lead: Lead, work: OrderWork, from: IsoTime): Promise<boolean> {
    const { deps, shared } = this;
    const { store } = deps;
    const { chat } = lead;
    const last = work.reports.at(-1)!;
    // By the line, and by the time when the chat was read anew.
    const [key, sum] = [`order ${chat.id} ${last.place.seq}`, `order ${chat.id} ${last.at}`];
    if (last.at < from || work.pushed || store.branchTried(key, sum)) return true;
    // The lines of a session that was forked, or went on in a new file, count in the first one only, as in day.ts.
    const isFirst = (c: Chat) => c.projectId === project.id && c.id !== chat.id && !c.taskId && (c.createdAt ?? '') < (chat.createdAt ?? '') && this.leadOf(c)?.chat.id === c.id;
    if ([...deps.chats()].some((c) => isFirst(c) && hasReport(store, c.id, last.agent!, last.at))) return true;
    // A chat that it leads can have pushed for it, or a command of which the app keeps only the beginning.
    const waits = [...(this.waiting.get(project.id)?.values() ?? [])].flatMap((w) => (w.by && this.leadOf(w.by.chat)?.chat.id === chat.id ? [w.by.at] : []));
    if ([...waits, ...this.pushed.filter((l) => l.chatId === chat.id).map((l) => l.pushedAt)].some((at) => at >= work.at && at < work.next)) return true;
    if (timesIn(chat, deps.task).some((t) => t.from <= last.at && (!t.to || t.to >= last.at))) return true;
    const may = () => !this.held(lead) && !shared.endsFull && this.tellsUntil(chat, { chat, agent: last.agent!, at: last.at }, Date.parse(last.at), work.agents) <= deps.now() && !inTurn(chat);
    // The look at a branch of before can take these reports too: then nothing is left to ask here.
    if (waits.length || !may()) return false;

    const { compared } = await cleaned(store, { title: work.text, pull: null, reports: work.reports, words: work.told, told: work.told, asked: [], orders: [], whose: [] }, async () => undefined);
    const { was, others } = this.pointsBefore(project.id, { chatId: chat.id, order: work.at, remote: '' }, compared.reports);
    const points = pointsMaterial(compared, was, others);
    // Reading took a moment: once more, right before it costs something.
    if (this.stop.signal.aborted || !this.project(project.id) || !may()) return false;
    const [at, way] = [this.iso(), WAYS.claude!];
    if (!points?.text) {
      if (points?.big) this.log(`the look at work of chat ${chat.id.slice(0, 8)} without a push did not take place: what it told is too long`);
      store.putBranchTried(key, sum, at);
      return true;
    }
    const start: BranchLook = {
      ...{ id: randomUUID(), chatId: chat.id, chatName: chat.name, projectId: project.id, order: work.at, remote: '', branch: '', commit: '', pushedAt: last.at, pull: null },
      ...{ by: { chatId: chat.id, agent: null }, at, state: 'asking', model: way.name, began: work.began, findings: [] },
      told: toldLast(compared.told),
      reports: { read: points.reports.length, leftOut: work.reports.length - points.reports.length },
      change: { letters: { read: 0, of: 0 }, commands: { read: 0, of: 0 } },
    };
    this.begin(start, [key, sum], points, true);
    this.reads(this.ask(start, lead, way, null, null, points).finally(() => this.lines.delete(start.id)));
    return true;
  }

  // It is written down before it costs anything: whatever comes of it, there is no second one.
  private begin(start: BranchLook, [key, sum]: readonly [string, string], points: PointsMaterial | null, asks: boolean): void {
    const { store } = this.deps;
    store.atomic(() => {
      store.putBranchTried(key, sum, start.at);
      this.put(start);
      if (asks) this.shared.spend(!!start.order);
      store.keep(); // on the disk, also when the power goes
    });
    this.shared.tell();
    this.tidy();
    if (points?.text) this.lines.set(start.id, points.asked.map(({ report: r, text }) => ({ at: r.at, place: r.place, text })));
  }

  private async ask(start: BranchLook, lead: Lead, way: Way, one: ReturnType<typeof materialOf>, two: { material: DoneMaterial; parts: ReturnType<typeof partsOf> } | null, three: PointsMaterial | null): Promise<void> {
    const closing = () => this.stop.signal.aborted;
    const reportOf = (f: UnheardFinding) => one!.reports.find((r) => r.at === f.at && r.place.seq === f.place.seq && r.place.chatId === f.place.chatId)!;
    const ask = (question: string, text: string) => this.shared.askModel('reports compared', null, lead, way, SYSTEM, question, text);
    const compare = async () => {
      const [warned, heard] = await Promise.all([one && ask(QUESTIONS[way.questions[0]!], one.text), three?.text ? ask(POINTS_QUESTION, three.text) : null]);
      const read = warned && !('why' in warned) ? findingsIn(warned.text, one!.reports, one!.told) : null;
      const found = read && read.findings;
      for (const f of found ?? []) if (reportOf(f).unplaced === 'doubt') f.unplaced = true;
      const points = three && pointsOf(three, heard, this.iso(), way.name);
      const reports = [...(one?.reports ?? []), ...(three ? [...three.asked.map((p) => p.report), ...three.reports] : [])];
      await marked([...(found ?? []), ...(points?.list ?? [])], reports, (r) => this.outsideOf(r));
      // One matter once: what the other question found takes the stop, and else the point stands by itself.
      for (const p of points?.list ?? []) {
        const twin = p.stop && found?.find((f) => f.at === p.at && f.place.seq === p.place.seq && f.place.chatId === p.place.chatId && sameQuote(f.text, p.text));
        if (twin) (twin.stop = true), delete p.stop;
      }
      return { warned, found, read, points };
    };
    const compared = compare();
    const [{ warned, found, read: counted, points }, done] = await Promise.all([
      compared,
      two &&
        askDone(
          (question, text) => this.shared.askModel('change looked at', null, lead, way, DONE_SYSTEM, question, text),
          ...([way, two.material, two.parts, () => this.iso(), closing] as const),
          async () => (({ found: f, points: p }) => [...(f ?? []), ...(p?.list ?? []).filter((x) => !x.did)].filter(isLoud))(await compared),
        ),
    ]);
    if (closing()) return; // the next start says that it failed
    const more = found ? moreIn((warned as Extract<LoneAnswer, { text: string }>).text) : 0;
    // What he knew of an earlier commit of the branch he knows here, and what he knew of a report or a command also when that stood at another branch.
    const knew = this.looks.filter((l) => l.projectId === start.projectId && (start.order ? workOfLook(l) === workOfLook(start) : !l.order && l.branch === start.branch)).flatMap((l) => allOf(l).filter((f) => f.did));
    const knewOf = this.looks.filter((l) => l.chatId === start.chatId).flatMap((l) => allOf(l).filter((f) => f.did));
    const oneIs = (a: Finding | UnheardFinding, b: Finding | UnheardFinding) => ('what' in a ? 'what' in b && sameDone(a, b) : !('what' in b) && sameWords(a, b));
    // What the change shows for the first time is new to him, also beside a warning that he knew.
    const same = (k: Finding | UnheardFinding, now: Finding | UnheardFinding) => bothOf(k).some((x) => oneIs(x, now));
    const didOf = (f: Finding | UnheardFinding) => (knew.find((k) => same(k, f)) ?? knewOf.find((k) => sameElsewhere(k, f)))?.did;
    const ofChange = done && 'findings' in done ? done.findings : [];
    const all = points?.list ?? [];
    const findings = [...ofChange, ...[...(found ?? []), ...all.filter((p) => p.stop)].filter((f) => !ofChange.some((d) => d.warned === f))].map((f) => {
      const as = { ...f, loud: isLoud(f) } as BranchFinding;
      return withDid(as, didOf(as) ?? as.did);
    });
    const list = all.filter((p) => !p.stop).map((p) => withDid(p, didOf(p) ?? p.did));
    const heard = !!three?.text && !points?.why;
    const read = !!found || heard || (!!done && 'findings' in done);
    const { asked } = this.looks.find((l) => l.id === start.id) ?? start; // its chat can have asked for it meanwhile
    this.put({
      ...start,
      ...(asked ? { asked } : {}),
      ...{ state: read ? 'looked' : 'not', at: this.iso() },
      findings: findings.sort((a, b) => Number(b.loud) - Number(a.loud)),
      reports: { ...start.reports, ...(more ? { more } : {}), ...(counted?.alreadyTold ? { alreadyTold: counted.alreadyTold } : {}), ...(counted?.unplaced ? { unplaced: counted.unplaced } : {}), ...(warned && 'why' in warned ? { why: warned.why } : one && !found ? { why: 'unreadable' } : {}) },
      change: { ...start.change, ...(done && 'not' in done ? { why: done.not.why } : done?.unplaced ? { unplaced: done.unplaced } : {}) },
      ...(points ? { points: { ...points, list } } : {}),
    });
  }

  /* ---------- the chat that led it asks ---------- */

  // For a chat that the app found at the other end (caller.ts). names: branches; none: all that it pushed for its last work. all: with the
  // quiet findings that are there; no look and no question comes of them. gone: nobody waits any more. It says only what is of this very chat,
  // opens and answers nothing, and what he knows stays as it is.
  async asks(chatId: Id | null, names: readonly string[], all: boolean, gone: () => boolean): Promise<Asked> {
    const nothing = (text: string): Asked => ({ ok: false, text, got: () => {} });
    if (!chatId) return nothing(NO_CHAT);
    const call: Call = { chatId, names, at: this.iso(), rows: [], open: true };
    const began = performance.now();
    const left = () => began + this.askMs - performance.now();
    const sleep = (ms: number) => new Promise<false>((r) => void setTimeout(r, Math.max(0, Math.min(ms, left())), false).unref());
    while (left() > 0 && !gone()) {
      const served = await Promise.race([this.called(() => this.serve(call)).then(() => true), sleep(Infinity)]);
      if (call.not) return nothing(call.not);
      if (!served || !call.open || performance.now() - began > Math.min(LINES_MS, this.askMs)) break;
      await sleep(ASK_AGAIN_MS);
    }
    const rows = () => call.rows.map(({ lookId, ...r }): AskedBranch => ({ ...r, look: this.looks.find((l) => l.id === lookId) ?? r.look }));
    while (left() > 0 && !gone() && rows().some((r) => r.look?.state === 'asking')) await sleep(200);
    // Looked at meanwhile, and what the account may see can have changed.
    const who = this.asker(chatId);
    if (typeof who === 'string') return nothing(who);
    const now = rows().flatMap((r): AskedBranch[] => (!r.look || this.maySee(who.lead.accountId, r.look) ? [r] : r.look.order ? [] : [{ branch: r.branch, says: NOTHING }]));
    if (!now.length) return nothing(call.open ? 'Flockwork does not know yet what this chat pushed. Ask again in a minute.' : 'Flockwork knows of no branch that this chat pushed for its last work. Push it first, or name an older one with --branch.');
    return {
      ...askedText(now, chatId, names.length ? 'named' : call.before ? 'before' : 'last', all, (id) => this.deps.chat(id)?.name ?? 'a chat', this.deps.now()),
      got: () => {
        for (const { look } of now.filter(isAnswer)) {
          const l = this.looks.find((x) => x.id === look!.id);
          if (l && !l.order && !l.asked?.got && loudOf(l).length) this.put({ ...l, asked: { at: call.at, ...l.asked, got: this.iso() } });
        }
      },
    };
  }

  // Before all else in the queue: only one looks through the branches at a time.
  private called(go: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      const drop = () => reject(new Error('Flockwork closed.'));
      if (this.stop.signal.aborted) return drop();
      this.calls.push({ go: () => go().then(resolve, reject), drop });
      this.wake();
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.wait();
    });
  }

  // Who asks, as a lead. A sentence: why it gets nothing.
  private asker(id: Id): { lead: Lead & { accountId: Id }; project: Project } | string {
    const { deps } = this;
    const chat = deps.chat(id);
    if (!chat) return NO_CHAT;
    if (chat.taskId) return 'This chat works in a branch that the app made: what was found there stands at that branch, in Flockwork.';
    const lead = this.leadOf(chat);
    if (lead?.chat.id !== id) return 'Another chat leads this one, and only that one can ask what the user was not told.';
    const { accountId } = lead;
    if ((deps.account(accountId) ?? deps.account(chat.accountId))?.provider !== 'claude') return 'Flockwork looks only at branches that a Claude chat led, so it has nothing for this one.';
    if (!accountId) return 'Flockwork does not know on which account this chat works, so it says nothing.';
    const project = this.project(chat.projectId);
    return project ? { lead: { chat, accountId }, project } : 'The user has not trusted this project in Flockwork, so it looks at nothing there.';
  }

  // May the account see the chat that pushed it, and each one of which words or a command stand in a finding? Of an older look nobody knows who
  // pushed it: then only when no chat of the project is kept apart from the account.
  private maySee(accountId: Id, l: BranchLook): boolean {
    const { deps } = this;
    const by = l.by?.chatId ?? this.pushers.get(l.id)?.chat.id;
    if (!by && [...deps.chats()].some((c) => c.projectId === l.projectId && !deps.sees(accountId, c))) return false;
    const places = allOf(l).flatMap(bothOf).flatMap((f) => [...('chatId' in f.place ? [f.place.chatId] : []), ...('what' in f ? [] : [f.by.chatId, ...(f.told ? [f.told.chatId] : [])])]);
    return [...(by ? [by] : []), ...places].every((id) => ((c) => !!c && deps.sees(accountId, c))(deps.chat(id)));
  }

  // One round for a chat that asks: begins the looks that its branches need, and writes down what is there of each.
  private async serve(call: Call): Promise<void> {
    const { deps } = this;
    call.open = false;
    const who = this.asker(call.chatId);
    if (typeof who === 'string') return void (call.not = who);
    const { lead, project } = who;
    for (const w of this.waiting.get(project.id)?.values() ?? []) w.later = 0;
    const next = await this.scan(project, true).catch(() => null);
    const heads = next && (await headsOf(project))?.heads;
    if (!heads) return void (call.open = true);
    const mine = this.pushed.filter((l) => l.projectId === project.id && l.chatId === lead.chat.id && this.maySee(lead.accountId, l));
    const remoteOf = (h: Head) => h.ref.slice('refs/remotes/'.length);
    const named = (...is: string[]) => !call.names.length || is.some((n) => call.names.includes(n));
    let found: { remote: string; branch: string; commit: string; at: IsoTime; look?: BranchLook; moved?: string; n?: Next; by?: Pusher }[] = [];
    for (const h of heads) {
      const remote = remoteOf(h);
      if (!named(h.branch, remote)) continue;
      const its = { remote, branch: h.branch, commit: h.commit };
      const look = mine.find((l) => l.commit === h.commit && l.remote === remote) ?? mine.find((l) => l.commit === h.commit);
      if (look) {
        found.push({ ...its, at: look.pushedAt, look });
        continue;
      }
      const n = next.find((x) => x.head.ref === h.ref) ?? next.find((x) => x.head.commit === h.commit);
      const of = n && (await this.whoseIs(n).catch(() => null));
      if (of && 'lead' in of && of.lead.chat.id === lead.chat.id) found.push({ ...its, at: of.by.at, n, by: of.by });
      else {
        if (of === null || (!n && this.waiting.get(project.id)?.get(h.commit)?.head.ref === h.ref)) call.open = true; // its lines, or git, can come
        const was = mine.find((l) => l.remote === remote);
        if (was) found.push({ ...its, commit: was.commit, at: was.pushedAt, look: was, moved: h.commit });
      }
    }
    // Gone there and here since.
    for (const l of call.names.length ? mine : []) if (named(l.branch, l.remote) && !heads.some((h) => remoteOf(h) === l.remote) && !found.some((f) => f.remote === l.remote)) found.push({ remote: l.remote, branch: l.branch, commit: l.commit, at: l.pushedAt, look: l });
    found.sort((a, b) => b.at.localeCompare(a.at));
    const beganOf = async (f: (typeof found)[number]) => f.look?.began ?? (await orderBehind(deps.store, lead.chat, f.by!, new Date(Date.parse(f.at) - KEPT.ms).toISOString()));
    const [last] = found;
    if (last && !call.names.length) {
      const since = new Date(Date.parse(last.at) - KEPT.ms).toISOString();
      const began = await beganOf(last);
      call.before = (await orderBehind(deps.store, lead.chat, { chat: lead.chat, agent: null, at: call.at }, since)) > last.at;
      found = found.filter((f) => f.at >= began);
    }
    // Work without a push of the same time: a point of a report stands in one look only, and that can be this one. Nothing begins here.
    const seen = new Set<string>();
    const ends = this.looks.filter((l) => l.order && l.projectId === project.id && l.chatId === lead.chat.id && this.maySee(lead.accountId, l) && !seen.has(workOfLook(l)) && !!seen.add(workOfLook(l)));
    const from = ends.length && found.length ? await beganOf(found.at(-1)!) : '';
    const beside = found.length ? ends.filter((l) => l.order! >= from) : call.names.length ? [] : ends.slice(0, 1);
    const none = call.names.filter((n) => !found.some((f) => f.branch === n || f.remote === n));
    call.rows = [
      ...found.map((f) => ({ branch: f.branch, commit: f.commit, ...(f.moved ? { moved: f.moved } : {}), ...(f.look ? { look: f.look, lookId: f.look.id } : { says: 'There is no look yet. Ask again in a minute.' }) })),
      ...beside.map((l) => ({ branch: '', look: l, lookId: l.id })),
      ...none.map((branch) => ({ branch, says: this.nothingOn(branch, project, lead.accountId, heads.some((h) => h.branch === branch || remoteOf(h) === branch)) })),
    ];
    for (const { look } of found) if (look && !look.asked && (look.state === 'asking' || loudOf(look).length)) this.put({ ...this.looks.find((l) => l.id === look.id)!, asked: { at: call.at } });

    for (const [i, { n, commit }] of found.entries()) {
      if (!n) continue;
      while (this.reading.size >= AT_ONCE) await Promise.race(this.reading);
      if (this.stop.signal.aborted) return;
      const row = call.rows[i]!;
      const over = await this.tries(n.head, n.w, () => this.isOver(n, call.at));
      if (over) n.over();
      const look = this.looks.find((l) => l.commit === commit && l.chatId === lead.chat.id);
      if (look) {
        delete row.says;
        row.lookId = look.id;
      } else if (over) row.says = this.why.get(commit) === SAME ? 'Its change had a look before, under another commit or branch: there is no second one.' : 'The app could not look at it, and will not look again.';
      else {
        const held = this.held(lead);
        if (held) row.says = `There is no look yet. ${heldSays(held)}`;
        else if (n.w.works) row.says = 'An agent or a chat still works on it, so there is no look yet: ask again when it is done.';
        else call.open = true;
      }
    }
  }

  // Of a branch on which it has nothing for this chat. Whose it is says nobody.
  private nothingOn(branch: string, project: Project, accountId: Id, pushed: boolean): string {
    const { deps } = this;
    const task = [...deps.tasks()].find((t) => t.projectId === project.id && [t.branch, t.codeBranch].includes(branch));
    if (task && [...deps.chats()].every((c) => deps.sees(accountId, c) || !timesIn(c, deps.task).some((t) => t.id === task.id))) return 'The app made this branch. What was found stands at it, in Flockwork.';
    return pushed ? NOTHING : 'It is not pushed, as far as git on this Mac knows.';
  }

  /* ---------- did it tell him? ---------- */

  // The chat asked for findings of its branches, and its turn is over. Said it something to him since it got them, or since it asked when its time
  // ran out before, one small question says which of them he was told: those go quiet. Only words in a turn for him count. Once for each commit,
  // and it counts to the look that was, so also when the looks of the day are used up.
  private async hears(project: Project): Promise<void> {
    const { deps } = this;
    for (const l of this.looks.filter((x) => x.projectId === project.id && x.asked && !x.asked.check)) {
      const got = l.asked!.got ?? l.asked!.at;
      const chat = deps.chat(l.chatId);
      if (!isOpen(l) || !chat || !RESTS.includes(chat.state) || deps.now() - Date.parse(got) > WAITS_MS) continue;
      if (!chat.closedAt && !(Date.parse(chat.lastTurnAt ?? '') >= Date.parse(got))) continue; // the turn in which it got them goes on, or a new one comes
      const lead = this.leadOf(chat);
      const pusher = l.by && deps.chat(l.by.chatId);
      const by = pusher ? { chat: pusher, agent: l.by!.agent, at: l.pushedAt } : this.pushers.get(l.id);
      if (lead?.chat.id !== chat.id || !lead.accountId || !by || !deps.sees(lead.accountId, by.chat)) continue;
      const held = this.held(lead);
      if (held && held.why !== 'cap') continue;
      const upTo = deps.store.lastSeq(chat.id);
      if (this.unsaid.get(l.id) === upTo) continue; // it wrote nothing since
      const forHim = await turnsForHim(deps.store, chat, l.began);
      if (!(await spokeSince(deps.store, chat, got, forHim))) {
        this.unsaid.set(l.id, upTo);
        continue;
      }
      if (!(await this.room())) return;
      await this.askTold(project, l, by, lead, forHim);
      if (this.stop.signal.aborted) return;
    }
  }

  private async askTold(project: Project, { id, remote, branch, commit, pushedAt }: BranchLook, by: Pusher, lead: Lead, forHim: (seq: number) => boolean): Promise<void> {
    const { deps } = this;
    const { store } = deps;
    const head: Head = { ref: `refs/remotes/${remote}`, branch, commit, madeAt: 0 };
    const { asked, orders, reports, told: words, whose, beside, away } = await this.workFor(project, head, Date.parse(pushedAt), by, lead, null);
    const told = words.filter((w) => forHim(w.place.seq));
    // The change only shows what stands around a line. Not when a chat that is kept apart by now may have written on it.
    const apart = [...deps.chats()].some((c) => !deps.sees(lead.accountId!, c));
    const all = apart ? null : await headsOf(project);
    const tip = all && baseOfHead(project, head.ref, branch, all);
    const base = tip && (await this.baseAt(project, head, tip).catch(() => null));
    const { secrets, compared, change, commands } = await cleaned(store, { title: branch, pull: null, reports, words: told, told, asked, orders, whose }, async (known) => (base ? readChange(project.repoPath, base, commit, known, this.stop.signal).catch(() => undefined) : undefined));
    const material: DoneMaterial = { title: branch, asked, orders, reports, told: toldIn({ reports, told: compared.told }, ROOM.told), change: change ?? { text: '', lines: [], read: 0, of: 0 }, ran: await ranOf(store, commands, secrets), beside, away };
    const parts = partsOf(material, secrets);
    const look = this.looks.find((l) => l.id === id);
    const found = look?.findings.filter((f) => f.loud && !f.did).flatMap(bothOf) ?? [];
    const held = this.held(lead);
    if (!look || !found.length || look.asked?.check || (held && held.why !== 'cap') || !RESTS.includes(lead.chat.state) || this.stop.signal.aborted) return;
    const way = WAYS.claude!;
    const check = (is: 'runs' | 'over', findings?: BranchFinding[], quiet: (p: UnheardFinding) => UnheardFinding = (p) => p) => {
      const l = this.looks.find((x) => x.id === id);
      if (l) this.put({ ...l, ...(findings ? { findings } : {}), ...(l.points ? { points: { ...l.points, list: l.points.list.map(quiet) } } : {}), asked: { ...l.asked!, check: is } });
    };
    store.atomic(() => {
      check('runs');
      store.keep(); // as for a look: never a second time
    });
    const ask = async () => {
      const got = await this.shared.askModel('change looked at', null, lead, way, DONE_SYSTEM, doneCheck(way.done.check, !!parts.beside, false), checkText(parts, found.map((f) => checkedAgain(f, material.change)), material));
      if (this.stop.signal.aborted) return; // the next start says that it is over
      const quiet = 'why' in got ? null : quietIn(got.text, found.length, parts);
      // Only words that stand in what he was told make one quiet here: in doubt it stays as it is.
      const heard = new Map(found.flatMap((f, i) => (quiet?.[i]?.told ? [[f.id, quiet[i]!] as const] : [])));
      const now = this.looks.find((l) => l.id === id)?.findings.flatMap((f): BranchFinding[] => {
        const q = heard.get(f.id);
        if (f.did || !q) return [f];
        if (!('what' in f && f.warned)) return [{ ...f, quiet: q, loud: false }];
        const { warned, ...rest } = f;
        const w = heard.get(warned.id);
        return [w ? { ...warned, quiet: w, loud: false } : { ...warned, loud: isLoud(warned) }, { ...rest, quiet: q, loud: false }];
      });
      // A quiet report of a matter that he was told goes with it: else it would say that nobody told him.
      const told = found.filter((f) => heard.has(f.id));
      const withTwin = <T extends UnheardFinding>(r: T): T => {
        const twin = r.did || r.quiet ? undefined : told.find((f) => ('what' in f ? same(f, r) : r.kind === 'open' ? sameQuote(f.text, r.text) : f.at === r.at && f.place.seq === r.place.seq && holdsQuote(f.text, r.text)));
        return twin ? { ...r, quiet: heard.get(twin.id)! } : r;
      };
      const all = now?.map((r): BranchFinding => (r.loud || 'what' in r ? r : withTwin(r)));
      check('over', all?.sort((a, b) => Number(b.loud) - Number(a.loud)), withTwin);
    };
    this.reads(ask().catch((err: unknown) => {
      check('over');
      throw err;
    }));
  }

  private async outsideOf({ at, place, agent, messageId }: HeardReport): Promise<OutsideText | null> {
    if (agent) return this.deps.outsideAt({ ...place, at }, agent);
    const m = messageId && this.deps.store.getMessage(messageId);
    return (m && (m.readOutside ?? m.heardOutside)) || null;
  }

  /* ---------- the record ---------- */

  know(id: Id, findings: readonly Id[], on: boolean): void {
    const look = this.looks.find((l) => l.id === id);
    if (!look) throw new Error('That look is not kept any more.');
    const these = allOf(look).filter((f) => findings.includes(f.id));
    // What an agent that nobody can place reported or ran stands at each of several branches.
    const isIt = (f: Finding | UnheardFinding) => findings.includes(f.id) || these.some((one) => sameElsewhere(one, f));
    const set = <T extends Finding | UnheardFinding>(f: T): T => (isIt(f) ? withDid(f, on ? (f.did ?? { what: 'known', at: this.iso() }) : undefined) : f);
    this.deps.store.atomic(() => {
      for (const l of this.looks.filter((x) => x.id === id || (x.chatId === look.chatId && allOf(x).some(isIt)))) this.put({ ...l, findings: l.findings.map(set), ...(l.points ? { points: { ...l.points, list: l.points.list.map(set) } } : {}) });
    });
  }

  // Words of a finding that he sends on are still those of a chat, or of the model that read the change.
  quoted(text: string): { outside?: OutsideText } | null {
    const all = this.looks.flatMap(allOf).flatMap(bothOf).flatMap((f) => (sentWords(text, 'what' in f ? f.what : f.text) ? [{ outside: 'what' in f ? MODEL_READ : f.outside }] : []));
    const outside = all.find((f) => f.outside)?.outside;
    return all.length ? (outside ? { outside } : {}) : null;
  }

  private put(look: BranchLook): void {
    this.deps.store.putBranchLook(look);
    const there = this.looks.findIndex((l) => l.id === look.id);
    this.looks = there < 0 ? [look, ...this.looks] : this.looks.with(there, look);
    this.deps.emit({ type: 'branch_looks', list: this.looks });
  }

  private tidy(): void {
    const old = new Date(this.deps.now() - KEPT.ms).toISOString();
    const counts = new Map<Id, number>();
    const stay = this.looks.filter((l) => {
      if (l.at < old) return false;
      if (isOpen(l)) return true; // he may not have seen it yet
      const of = `${l.chatId}${l.order ? ' order' : ''}`;
      const n = (counts.get(of) ?? 0) + 1;
      counts.set(of, n);
      return n <= KEPT.looks;
    });
    if (stay.length === this.looks.length) return;
    for (const l of this.looks) if (!stay.includes(l)) (this.deps.store.dropBranchLook(l.id), this.pushers.delete(l.id), this.unsaid.delete(l.id));
    this.looks = stay;
    this.deps.emit({ type: 'branch_looks', list: stay });
  }

  private get since(): IsoTime {
    return this.deps.store.setting(FIRST) ?? this.iso();
  }
  private iso(): IsoTime {
    return new Date(this.deps.now()).toISOString();
  }
  private once(line: string): void {
    if (!this.said.has(line)) this.log(line);
    this.said.add(line);
  }
  private log(line: string): void {
    this.deps.log(line);
  }
}
