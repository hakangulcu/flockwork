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
// - What others wrote is material, as in unheard.ts. No chat hears of an answer.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { usedAccount, type Account, type BranchFinding, type BranchLook, type Chat, type EngineEvent, type Id, type IsoTime, type OutsideText, type Project, type Task, type UnheardFinding } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { sameQuote, sentQuote } from '../shared/quote.js';
import { cutTo } from '../shared/text.js';
import type { LoneAnswer } from './adapters/types.js';
import { isText, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';
import { askDone, cleaned, dayOf, findingsIn, type HeardReport, materialOf, MODEL_READ, moreIn, RESTS, toldIn, TURNS, type UnheardLook } from './unheard.js';
import { readChange } from './unheard-change.js';
import { Commands } from './unheard-commands.js';
import { type DoneMaterial, partsOf, ranOf, ROOM, sameDone } from './unheard-done.js';
import { type BranchWork, type Named, type Pusher, type Whole, workOf } from './unheard-lead.js';
import { baseOfHead, beforeMerge, begunAt, type Folders, foldersOf, has, type Head, type Heads, headsOf, NoAnswer, type Pushed, pushedAt } from './unheard-pushed.js';
import { type Around, branchAt, mayHaveWritten, pusherOf, READ_MS } from './unheard-pusher.js';
import { DONE_SYSTEM, QUESTIONS, SYSTEM, type Way, WAYS } from './unheard-ways.js';

const SETTLE_MS = 3_000; // after a chat came to rest
const DAY_MS = 24 * 3_600_000;
const FIRST = 'branchesSince'; // setting: since when the app looks at branches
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
type Shared = Pick<UnheardLook, 'setting' | 'gate' | 'shut' | 'spend' | 'tell' | 'askModel'>;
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
}

type Finding = BranchLook['findings'][number];
const isLoud = (f: Finding): boolean => ('what' in f ? !f.quiet : f.kind !== 'open');
const bothOf = (f: Finding): (Finding | UnheardFinding)[] => ('what' in f && f.warned ? [f, f.warned] : [f]); // one matter, in one row
const isOpen = (l: BranchLook): boolean => l.findings.some((f) => f.loud && !f.did); // with a loud finding that he did nothing with

export class BranchLooks {
  private looks: BranchLook[];
  private readonly due = new Set<Id>(); // projects
  private readonly waiting = new Map<Id, Map<string, Waiting>>(); // by project and commit
  private readonly stood = new Map<Id, Map<string, { branch: string | null; at: number }>>(); // by project: the folders that git named, and when last
  private readonly commands = new Map<Id, Commands>(); // by project, for one round
  private readonly pushers = new Map<Id, Pusher>(); // by look, since the app began
  private readonly mergesAt = new Map<Id, string>(); // where the base stood when git said last that it has not the commit of this look
  private readonly rested = new Set<Id>(); // projects of which a chat came to rest since git was asked
  private shutFor: string | null = null; // as the log has it
  private readonly said = new Set<string>(); // in the log
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null; // one branch after the other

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

  // Once the projects are there. The app ended while the model read: that commit had its look.
  start(): void {
    const { store } = this.deps;
    if (!store.setting(FIRST)) store.putSetting(FIRST, this.iso());
    for (const l of this.looks) if (l.state === 'asking') this.put({ ...l, state: 'not', reports: { why: 'failed', ...l.reports }, change: { why: 'failed', ...l.change } });
    this.turn();
  }

  async shutdown(): Promise<void> {
    this.stop.abort(new Error('The app is closing.'));
    if (this.timer) clearTimeout(this.timer);
    await this.busy;
  }

  // Every event of the engine comes by here: no disk, and no git.
  saw(event: EngineEvent): void {
    if (event.type !== 'chat' || !RESTS.includes(event.chat.state)) return;
    for (const w of this.waiting.get(event.chat.projectId)?.values() ?? []) w.later = 0;
    this.rested.add(event.chat.projectId);
    this.soon(event.chat.projectId);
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
    if (this.timer || this.busy || !this.due.size || this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.busy = this.run().finally(() => {
        this.busy = null;
        this.wait();
      });
    }, this.settleMs);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    const next: Next[] = [];
    for (const id of [...this.due]) {
      this.due.delete(id);
      const project = this.project(id);
      if (project) next.push(...(await this.scan(project).catch((err: unknown) => (this.stop.signal.aborted || this.log(`looking at the pushed branches of project ${id.slice(0, 8)} failed: ${appError(err)}`), []))));
      if (this.stop.signal.aborted) return;
    }
    // The looks of a day may not be enough for all: the newest push first, and what is merged already last.
    const merged = ({ w }: Next) => w.base!.is !== w.base!.of;
    next.sort((a, b) => Number(merged(a)) - Number(merged(b)) || b.w.pushed!.at - a.w.pushed!.at || b.head.madeAt - a.head.madeAt);
    for (const n of next) {
      if (this.shared.shut()) return;
      const { today, most } = this.shared.setting;
      // Else those of yesterday would have all looks of a day before it has a push of its own.
      if (merged(n) && dayOf(n.w.pushed!.at) !== dayOf(this.deps.now()) && today * 2 >= most) this.once(`the look at the pushed commit ${n.head.commit.slice(0, 8)} waits: it is merged, and the looks that are left today are for newer pushes`);
      else if (this.project(n.project.id) && (await this.tries(n.head, n.w, () => this.isOver(n)))) n.over();
      if (this.stop.signal.aborted) return;
    }
  }

  private project(id: Id): Project | undefined {
    return [...this.deps.projects()].find((p) => p.id === id);
  }

  /* ---------- which commits ---------- */

  // Those that can have their look now.
  private async scan(project: Project): Promise<Next[]> {
    const { store } = this.deps;
    // First what needs no git: each minute it would be asked for nothing.
    const shut = this.shared.shut();
    if (shut && this.shutFor !== shut.why) this.log(`the look at pushed branches waits: ${shut.why}`);
    this.shutFor = shut?.why ?? null;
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
      waiting.set(h.commit, known && !wentOn(h.commit, known) ? known : { head: h, first: this.deps.now(), later: 0, came: 0, misses: 0 });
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
    if (w.base?.of !== tip) w.base = { of: tip, is: (await has(project, tip, head.commit)) ? await beforeMerge(project, tip, head.commit) : tip };
    return !w.base.is && this.no(head, 'the base has it already');
  }

  // True: this commit needs nothing more.
  private async isOver({ project, head, w, all, folders: foldersNow }: Next): Promise<boolean> {
    const { deps } = this;
    const now = deps.now();
    if (deps.store.branchTried(head.commit)) return true; // under another name, a moment ago
    const pushed = w.pushed!;
    const { at } = pushed;
    const base = w.base!.is!;
    const waits = (until: number) => ((w.later = until), false);
    const no = (why: string) => this.no(head, why);
    const around = async (): Promise<Around> => ({ store: deps.store, whole: deps.whole, heads: all.heads, folders: await foldersNow() });
    const had = w.by && deps.chat(w.by.chat.id);
    const by = had ? { ...w.by!, chat: had } : await pusherOf([...deps.chats()].filter((c) => c.projectId === project.id), head, pushed, await around());
    // The lines of a chat can come some time after its push, also when the app has just begun.
    if (!by || typeof by === 'string') return now - w.first < LATE_MS ? waits(now + LATE_MS / 4) : no(NOBODY[by ?? 'none']);
    w.by = by;
    const lead = this.leadOf(by.chat);
    if (!lead) return no('the app does not know for which chat of the user it was pushed');
    const inTask = [by.chat, lead.chat].some((c) => timesIn(c, deps.task).some((t) => t.from <= by.at && (!t.to || t.to >= by.at)));
    if (inTask) return no('a chat of a task pushed it');
    const account = deps.account(lead.accountId);
    if ((account ?? deps.account(lead.chat.accountId))?.provider !== 'claude') return no('no Claude chat led it');
    if (lead.accountId && !deps.sees(lead.accountId, by.chat)) return no("the leading chat's account may not see the one that pushed it");
    const not = this.held(lead);
    if (not) return this.once(`the look at the pushed commit ${head.commit.slice(0, 8)} waits: ${not.why}`), false;
    const early = this.tellsUntil(lead.chat, by, w.came, new Set(by.agent ? [by.agent] : []));
    if (early > now) return waits(early);
    const upTo = `${deps.store.lastSeq(lead.chat.id)} ${deps.store.lastSeq(by.chat.id)}`;
    if (w.work?.upTo !== upTo) {
      // As git has them now: looks at other branches can have run since this round began, and a chat went on pushing.
      const heads = (await headsOf(project))?.heads;
      if (!heads) throw new NoAnswer();
      const fresh = await this.foldersOf(project);
      const folders = fresh.of;
      const names = heads.filter((h) => h.branch !== head.branch).sort((a, b) => b.madeAt - a.madeAt).slice(0, OTHERS);
      const pushes = await this.pushesFor(lead, project, w, { store: deps.store, whole: deps.whole, heads, folders: fresh });
      const commands = this.commands.get(project.id)!;
      await commands.know(new Map(fresh.now.map((w) => [w.path, w.branch])));
      const named = (branch: string, commit: string): Named => ({ branch, commit, folder: folders.get(branch) ?? null, pull: this.looks.find((l) => l.projectId === project.id && l.branch === branch && l.pull)?.pull ?? null, pushes: pushes.get(branch) });
      const here = fresh.now.flatMap(({ branch: b, head: tip }) => (!b || b === project.baseBranch || heads.some((h) => h.branch === b) ? [] : [{ ...named(b, tip), here: true }]));
      w.work = { upTo, is: await workOf(deps.store, lead.chat, by, named(head.branch, head.commit), [...names.map((h) => named(h.branch, h.commit)), ...here], commands, deps.whole, new Date(at - KEPT.ms).toISOString(), [...deps.tasks()].filter((t) => t.projectId === project.id)) };
    }
    const work = w.work.is;
    w.came = Math.max(0, ...work.reports.map((r) => Date.parse(r.at)));
    // An agent whose order does not name the branch may be one that never ends.
    const helps = () => (this.atWork(lead.chat, by, work.helpers) ? Math.min(deps.now() + AGAIN_MS, Date.parse(by.at) + TELLS_MS) : 0);
    const until = () => Math.max(this.tellsUntil(lead.chat, by, w.came, work.agents), helps());
    if (until() > now) return waits(until());
    const apart = [...deps.chats()].filter((c) => !deps.sees(lead.accountId!, c));
    if (apart.length) {
      const here = await around();
      const near = apart.filter((c) => c.projectId === project.id || branchAt(c.cwd, here.folders.of) !== undefined);
      const from = Math.max(at - KEPT.ms, (await begunAt(project, base, head.commit)) - DAY_MS);
      if (await mayHaveWritten(near, head, from, at + READ_MS, here)) return no("a chat that the leading chat's account may not see may have written on the branch");
    }
    return this.look(project, head, base, by, lead, w, work, () => !this.held(lead) && until() <= deps.now());
  }

  // Which other branches were pushed for this lead, as far as that is known: of those that wait, and of those that had their look since the
  // app began. Of an older look nobody knows who pushed, so not whether the lead's account may see that chat: no word of it then.
  private async pushesFor(lead: Lead, project: Project, mine: Waiting, around: Around): Promise<Map<string, Pusher[]>> {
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
      const by = w.by ?? (await pusherOf(chats, w.head, w.pushed, around));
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
    return this.looks.filter((l) => l.projectId === project.id && !l.merged && l.at >= from && isOpen(l));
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
    return (by.chat !== lead && TURNS.includes(by.chat.state)) || [lead, by.chat].some((c) => !!c.agents?.some((a) => a.state === 'working' && agents.has(a.callId)));
  }

  // Until when it has time for that, as far as is known now. came: the last report that it got. 0: it had its turn.
  private tellsUntil(lead: Chat, by: Pusher, came: number, agents: ReadonlySet<string>): number {
    if (this.atWork(lead, by, agents)) return this.deps.now() + AGAIN_MS;
    const works = TURNS.includes(lead.state);
    const last = Date.parse(lead.lastTurnAt ?? '') || 0;
    const pushed = Date.parse(by.at);
    if (by.chat === lead && !by.agent && came <= pushed) return works && last < pushed ? this.deps.now() + AGAIN_MS : 0; // the turn that pushed it
    const newest = Math.max(pushed, came);
    if (!works && (last >= newest || !!lead.closedAt || !RESTS.includes(lead.state))) return 0;
    return newest + TELLS_MS;
  }

  /* ---------- the look ---------- */

  private async look(project: Project, head: Head, base: string, by: Pusher, lead: Lead, w: Waiting, work: BranchWork, may: () => boolean): Promise<boolean> {
    const { deps, shared } = this;
    const { store } = deps;
    const { asked, orders, reports, told, whose, names } = work;
    const { secrets, compared, change, commands } = await cleaned(store, { title: head.branch, pull: null, reports, words: told, told, asked, orders, whose, names }, (known) =>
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
      return this.no(head, 'its change had one already');
    }
    const one = compared.reports.length ? materialOf({ title: compared.title, reports: compared.reports, told: compared.told, pull: null }) : null;
    let two: { material: DoneMaterial; parts: ReturnType<typeof partsOf> } | null = null;
    if (change) {
      const material: DoneMaterial = { title: head.branch, asked, orders, reports, told: toldIn({ reports, told }, ROOM.told), change, ran: await ranOf(store, commands, secrets, ROOM.commands, names), beside: work.beside, away: work.away, names };
      two = { material, parts: partsOf(material, secrets) };
    }
    // Reading took a moment: once more, right before it costs something.
    const now = await headsOf(project);
    const moved = now?.heads.some((h) => h.ref === head.ref && h.commit !== head.commit);
    // All of this is not read again each minute. A chat that comes to rest ends the wait.
    if (this.stop.signal.aborted || !this.project(project.id) || !now || moved || !may()) return (w.later = deps.now() + TELLS_MS), false;
    const way = WAYS.claude!;
    const at = this.iso();
    const start: BranchLook = {
      ...{ id: randomUUID(), chatId: lead.chat.id, chatName: lead.chat.name, projectId: project.id, remote: head.ref.slice('refs/remotes/'.length), branch: head.branch, commit: head.commit, pushedAt: by.at, pull: work.pull },
      ...{ at, state: one || two ? 'asking' : 'not', model: way.name, began: work.began, findings: [] },
      told: compared.told.filter((w) => w.about).slice(-TOLD.words).map((w) => ({ at: w.at, text: cutTo(w.text, TOLD.letters), place: w.place })),
      reports: { read: one?.reports.length ?? 0, leftOut: reports.length - (one?.reports.length ?? 0), ...(one ? {} : { why: reports.length ? 'big' : 'none' }) },
      change: { letters: { read: change?.read ?? 0, of: change?.of ?? 0 }, commands: { read: two?.material.ran.read ?? 0, of: commands.length }, ...(two ? {} : { why: change === null ? 'big' : 'failed' }) },
    };
    store.atomic(() => {
      store.putBranchTried(head.commit, sum, at);
      this.put(start);
      if (one || two) shared.spend();
      store.keep(); // on the disk before it costs anything, also when the power goes
    });
    this.pushers.set(start.id, by);
    shared.tell();
    this.tidy();
    if (one || two) await this.ask(start, lead, way, one, two);
    return true;
  }

  private async ask(start: BranchLook, lead: Lead, way: Way, one: ReturnType<typeof materialOf>, two: { material: DoneMaterial; parts: ReturnType<typeof partsOf> } | null): Promise<void> {
    const closing = () => this.stop.signal.aborted;
    const compare = async () => {
      const warned = one && (await this.shared.askModel('reports compared', null, lead, way, SYSTEM, QUESTIONS[way.questions[0]!], one.text));
      const reportOf = (f: UnheardFinding) => one!.reports.find((r) => r.at === f.at && r.place.seq === f.place.seq && r.place.chatId === f.place.chatId)!;
      const all = warned && !('why' in warned) ? findingsIn(warned.text, one!.reports, two?.material.told ?? []) : null;
      // Each of several branches gets a report of which nobody can tell for which one it is: what it warns of stands at one of them.
      const elsewhere = this.looks.filter((l) => l.id !== start.id && l.chatId === start.chatId).flatMap((l) => l.findings.flatMap(bothOf));
      const found = all && all.filter((f) => reportOf(f).unplaced !== 'doubt' || !elsewhere.some((k) => !('what' in k) && k.at === f.at && k.place.seq === f.place.seq && sameQuote(k.text, f.text)));
      for (const f of found ?? []) {
        const outside = await this.outsideOf(reportOf(f));
        if (outside) f.outside = outside;
      }
      return { warned, found };
    };
    const compared = compare();
    const [{ warned, found }, done] = await Promise.all([
      compared,
      two &&
        askDone(
          (question, text) => this.shared.askModel('change looked at', null, lead, way, DONE_SYSTEM, question, text),
          ...([way, two.material, two.parts, () => this.iso(), closing] as const),
          async () => ((await compared).found ?? []).filter((f) => isLoud({ ...f, loud: true })),
        ),
    ]);
    if (closing()) return; // the next start says that it failed
    const more = found ? moreIn((warned as Extract<LoneAnswer, { text: string }>).text) : 0;
    // What he knew of an earlier commit of the branch he knows here.
    const knew = this.looks.filter((l) => l.projectId === start.projectId && l.branch === start.branch).flatMap((l) => l.findings.filter((f) => f.did));
    const oneIs = (a: Finding | UnheardFinding, b: Finding | UnheardFinding) => ('what' in a ? 'what' in b && sameDone(a, b) : !('what' in b) && sameQuote(a.text, b.text));
    // What the change shows for the first time is new to him, also beside a warning that he knew.
    const same = (k: Finding, now: Finding) => bothOf(k).some((x) => oneIs(x, now));
    const ofChange = done && 'findings' in done ? done.findings : [];
    const findings = [...ofChange, ...(found ?? []).filter((f) => !ofChange.some((d) => d.warned === f))].map((f): BranchFinding => {
      const as = { ...f, loud: true } as BranchFinding;
      const did = knew.find((k) => same(k, as))?.did;
      return { ...as, loud: isLoud(as), ...(did ? { did } : {}) };
    });
    const read = !!found || (!!done && 'findings' in done);
    this.put({
      ...start,
      ...{ state: read ? 'looked' : 'not', at: this.iso() },
      findings: findings.sort((a, b) => Number(b.loud) - Number(a.loud)),
      reports: { ...start.reports, ...(more ? { more } : {}), ...(warned && 'why' in warned ? { why: warned.why } : one && !found ? { why: 'unreadable' } : {}) },
      change: { ...start.change, ...(done && 'not' in done ? { why: done.not.why } : done?.unplaced ? { unplaced: done.unplaced } : {}) },
    });
  }

  private async outsideOf({ at, place, agent, messageId }: HeardReport): Promise<OutsideText | null> {
    if (agent) return this.deps.outsideAt({ ...place, at }, agent);
    const m = messageId && this.deps.store.getMessage(messageId);
    return (m && (m.readOutside ?? m.heardOutside)) || null;
  }

  /* ---------- the record ---------- */

  know(id: Id, finding: Id, on: boolean): void {
    const look = this.looks.find((l) => l.id === id);
    if (!look) throw new Error('That look is not kept any more.');
    this.put({ ...look, findings: look.findings.map(({ did, ...f }) => (f.id === finding ? { ...f, ...(on ? { did: did ?? { what: 'known', at: this.iso() } } : {}) } : { ...f, ...(did ? { did } : {}) }) as BranchFinding) });
  }

  // Words of a finding that he sends on are still those of a chat, or of the model that read the change.
  quoted(text: string): { outside?: OutsideText } | null {
    const all = this.looks.flatMap((l) => l.findings).flatMap(bothOf).flatMap((f) => (sentQuote(text, 'what' in f ? f.what : f.text) ? [{ outside: 'what' in f ? MODEL_READ : f.outside }] : []));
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
      const n = (counts.get(l.chatId) ?? 0) + 1;
      counts.set(l.chatId, n);
      return n <= KEPT.looks;
    });
    if (stay.length === this.looks.length) return;
    for (const l of this.looks) if (!stay.includes(l)) (this.deps.store.dropBranchLook(l.id), this.pushers.delete(l.id));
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
