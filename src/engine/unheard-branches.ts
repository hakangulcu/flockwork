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
import { usedAccount, type Account, type BranchFinding, type BranchLook, type Chat, type EngineEvent, type Id, type IsoTime, type OutsideText, type Project, type Task } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { sameQuote, sentQuote } from '../shared/quote.js';
import { isShell, ranIn } from '../shared/request.js';
import { cutTo } from '../shared/text.js';
import type { LoneAnswer } from './adapters/types.js';
import { gitDoes } from './record.js';
import { isText, mapOf, saved } from './saved.js';
import { pauses, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';
import { askDone, cleaned, findingsIn, type HeardReport, materialOf, MODEL_READ, moreIn, RESTS, toldIn, TURNS, type UnheardLook } from './unheard.js';
import { readChange } from './unheard-change.js';
import { type DoneMaterial, partsOf, ranOf, ROOM, sameDone } from './unheard-done.js';
import { type BranchWork, type Named, type Pusher, type Whole, workOf } from './unheard-lead.js';
import { baseFor, foldersOf, type Head, headsOf, pushedAt } from './unheard-pushed.js';
import { DONE_SYSTEM, QUESTIONS, SYSTEM, type Way, WAYS } from './unheard-ways.js';

const SETTLE_MS = 3_000; // after a chat came to rest
const DAY_MS = 24 * 3_600_000;
const FIRST = 'branchesSince'; // setting: since when the app looks at branches
const HEADS = 'branchHeads '; // and the id of a project: how far each branch is that needs nothing more
const LATE_MS = 2 * 60_000; // the lines of a chat are here so long after its push, also when the app has just begun
const TELLS_MS = 10 * 60_000; // that the chat has to tell him what came back, as for a task
const AGAIN_MS = 60_000; // while somebody is at it
const WAITS_MS = 2 * DAY_MS; // for the end of Night mode, a limit or the day; then nobody waits for it any more
const LONG_MS = 2 * 3_600_000; // a push whose hooks run all tests began so long before it was through
const KEPT = { looks: 10, ms: 14 * DAY_MS }; // of each chat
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
type Shared = Pick<UnheardLook, 'gate' | 'spend' | 'tell' | 'askModel'>;
interface Lead {
  chat: Chat;
  accountId: Id | null;
}
interface PushCall extends Pusher {
  callId: string;
  command: string;
  sure: number; // that it was this branch
}

const mentions = (text: string, branch: string): boolean => new RegExp(`(?<![\\w./-])(?:refs/heads/)?${branch.replace(/[^\w/-]/g, '\\$&')}(?![\\w-]|[./]\\w)`).test(text);
const GOES = /\b(?:cd|pushd|checkout|switch)\b|\s-C\s/;
const isLoud = (f: BranchLook['findings'][number]): boolean => ('what' in f ? !f.quiet : f.kind !== 'open');

export class BranchLooks {
  private looks: BranchLook[];
  private readonly due = new Set<Id>(); // projects
  private readonly later = new Map<string, number>(); // by project and commit: not before then
  private readonly missed = new Map<string, number>(); // since when nobody is known who pushed it
  private readonly pushers = new Map<string, Pusher>();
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
    const { projectId } = event.chat;
    for (const key of this.later.keys()) if (key.startsWith(`${projectId} `)) this.later.delete(key);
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
    for (const id of [...this.due]) {
      this.due.delete(id);
      const project = this.project(id);
      if (project) await this.scan(project).catch((err: unknown) => void (this.stop.signal.aborted || this.log(`looking at the pushed branches of project ${id.slice(0, 8)} failed: ${appError(err)}`)));
      if (this.stop.signal.aborted) return;
    }
  }

  private project(id: Id): Project | undefined {
    return [...this.deps.projects()].find((p) => p.id === id);
  }

  /* ---------- which commits ---------- */

  private async scan(project: Project): Promise<void> {
    const { store } = this.deps;
    const heads = await headsOf(project);
    if (!heads) return;
    const known = saved(store, HEADS + project.id);
    const was = mapOf(known, isText);
    const tasks = new Set([...this.deps.tasks()].flatMap((t) => (t.projectId === project.id ? [t.branch, t.codeBranch] : [])));
    const old = Date.parse(this.since) - DAY_MS;
    // At the first look at a project most branches are from long before.
    const over = new Map(heads.filter((h) => was[h.ref] === h.commit || tasks.has(h.branch) || (!known && h.madeAt < old)).map((h) => [h.ref, h.commit]));
    const keep = () => {
      const now = JSON.stringify(Object.fromEntries(over));
      if (now !== store.setting(HEADS + project.id)) store.putSetting(HEADS + project.id, now);
    };
    keep();
    for (const h of heads) {
      if (over.has(h.ref)) continue;
      if (await this.isOver(project, h, heads)) over.set(h.ref, h.commit);
      if (this.stop.signal.aborted) return;
      keep();
    }
  }

  // True: this commit needs nothing more.
  private async isOver(project: Project, head: Head, heads: readonly Head[]): Promise<boolean> {
    const { deps, shared } = this;
    const now = deps.now();
    const key = `${project.id} ${head.commit}`;
    if ((this.later.get(key) ?? 0) > now) return false;
    const waits = (ms: number) => (this.later.set(key, now + ms), false);
    const no = (why: string) => (this.log(`the look at the pushed commit ${head.commit.slice(0, 8)} did not take place: ${why}`), true);
    if (deps.store.branchTried(head.commit)) return true;
    const at = await pushedAt(project, head);
    if (at === null) return no('git here does not say that this Mac pushed it');
    if (at + 999 < Date.parse(this.since)) return true; // git keeps whole seconds
    if (now - at > WAITS_MS) return no('it waited for two days');
    const base = await baseFor(project, head);
    if (!base) return true; // the base has it already
    const folders = await foldersOf(project);
    // While it waits it is asked again each minute: the lines of all chats are read once.
    const had = this.pushers.get(key);
    const chat = had && deps.chat(had.chat.id);
    const by = chat ? { ...had, chat } : await this.pusherOf(project, head, at, heads, folders);
    if (!by) {
      const since = this.missed.get(key) ?? now;
      this.missed.set(key, since);
      return now - since < LATE_MS ? false : no('the app does not know which chat pushed it');
    }
    this.pushers.set(key, by);
    const lead = this.leadOf(by.chat);
    const inTask = [by.chat, lead.chat].some((c) => timesIn(c, deps.task).some((t) => t.from <= by.at && (!t.to || t.to >= by.at)));
    if (inTask) return no('a chat of a task pushed it');
    const account = deps.account(lead.accountId);
    if ((account ?? deps.account(lead.chat.accountId))?.provider !== 'claude') return no('no Claude chat led it');
    if (lead.accountId && !deps.sees(lead.accountId, by.chat)) return no("the leading chat's account may not see the one that pushed it");
    const not = this.held(lead);
    if (not) {
      const line = `the look at the pushed commit ${head.commit.slice(0, 8)} waits: ${not.why}`;
      if (!this.said.has(line)) this.log(line);
      this.said.add(line);
      return false;
    }
    if (this.atWork(lead.chat, by, new Set(by.agent ? [by.agent] : []))) return waits(AGAIN_MS);
    const names = heads.filter((h) => h.branch !== head.branch).sort((a, b) => b.madeAt - a.madeAt).slice(0, OTHERS);
    const named = (branch: string): Named => ({ branch, folder: folders.get(branch) ?? null, pull: this.looks.find((l) => l.projectId === project.id && l.branch === branch && l.pull)?.pull ?? null });
    const work = await workOf(deps.store, lead.chat, by, named(head.branch), names.map((h) => named(h.branch)), deps.whole, new Date(at - KEPT.ms).toISOString());
    const wait = this.tellsUntil(lead.chat, by, work) - now;
    if (wait > 0) return waits(Math.min(wait, AGAIN_MS));
    return this.look(project, head, base, by, lead, work, () => !this.held(lead) && this.tellsUntil(lead.chat, by, work) <= deps.now(), shared);
  }

  private held({ chat, accountId }: Lead): ReturnType<Shared['gate']> {
    return this.shared.gate({ chat, accountId }, false, (account, model) => this.deps.refuses(chat, account, model));
  }

  // The chat that the user talks to: not one that another chat runs, or opened without a word of his.
  private leadOf(pusher: Chat): Lead {
    let chat = pusher;
    for (let n = 0; n < 20; n++) {
      const up = chat.parentId && (chat.found === 'command' || !chat.userSpokeAt) ? this.deps.chat(chat.parentId) : undefined;
      if (!up) break;
      chat = up;
    }
    return { chat, accountId: usedAccount(chat) };
  }

  /* ---------- who pushed it ---------- */

  // Git says when. So it is the command that ran then: one that names the branch, or git's own answer to it does; else one in the folder of the
  // branch; else the one whose line in the session file is on this branch, or the only one where that line cannot tell.
  private async pusherOf(project: Project, head: Head, pushed: number, heads: readonly Head[], folders: ReadonlyMap<string, string>): Promise<Pusher | null> {
    const { store } = this.deps;
    const source = new SayingsIn(store);
    const pause = pauses();
    const [from, to] = [pushed - LONG_MS, pushed + 5 * 60_000].map((ms) => new Date(ms).toISOString()) as [IsoTime, IsoTime];
    const others = heads.filter((h) => h.branch !== head.branch);
    // The branch in whose folder a command says that it runs: one folder can lie in another.
    const folderIn = (command: string) => [...folders].filter(([, f]) => [f, f.replace(/^\/private/, '')].some((x) => mentions(command, x) || command.includes(`${x}/`))).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];
    const found: PushCall[] = [];
    for (const chat of this.deps.chats()) {
      if (chat.projectId !== project.id) continue;
      const open = new Map<string, PushCall>();
      const judge = (c: PushCall, end: number | null, printed: string) => {
        const late = end !== null && end < pushed - 1_000; // over before; one behind the turn has its result at once
        const named = mentions(c.command, head.branch) || new RegExp(`-> ${head.branch.replace(/[^\w/-]/g, '\\$&')}(?:\\s|$)`).test(printed);
        const there = named ? undefined : folderIn(c.command);
        if (!named && (late || (there && there !== head.branch) || others.some((h) => mentions(c.command, h.branch)))) return;
        found.push({ ...c, sure: named ? (late ? 3 : 4) : there ? 2 : 1 });
      };
      for (let after: number | null = source.lastUpTo(chat.id, from); after !== null; await pause()) {
        const page = source.page(chat.id, after, from);
        after = page.to;
        for (const { item, seq, at } of page.events) {
          if (at > to) after = null;
          if (item.type === 'tool_call' && Date.parse(at) < pushed + 1_999 && isShell(item.name)) {
            const command = ranIn(item.name, item.input);
            if (gitDoes(command).includes('push')) open.set(item.callId, { chat, agent: item.subagentOf, at, callId: item.callId, command, sure: 0 });
          } else if (item.type === 'tool_result' && open.has(item.callId)) {
            const printed = source.line(chat.id, seq)?.item;
            judge(open.get(item.callId)!, Date.parse(at), printed?.type === 'tool_result' ? printed.text : '');
            open.delete(item.callId);
          }
        }
      }
      for (const c of open.values()) judge(c, null, '');
    }
    const best = Math.max(...found.map((c) => c.sure));
    const top = found.filter((c) => c.sure === best).sort((a, b) => b.at.localeCompare(a.at));
    if (best > 1) return top[0]!;
    // Null: the session file does not say, or the command went elsewhere first.
    const on = await Promise.all(
      top.map(async (c) => {
        const branch = (await this.deps.whole(c.chat, c.agent && this.idOf(c.chat, c.agent), [c.callId]).catch(() => null))?.get(c.callId)?.branch;
        return branch === head.branch ? true : !branch || GOES.test(c.command) ? null : false;
      }),
    );
    const [sure, perhaps] = [top.filter((_, i) => on[i]), top.filter((_, i) => on[i] === null)];
    return sure.length ? (sure.length === 1 ? sure[0]! : null) : perhaps.length === 1 ? perhaps[0]! : null;
  }

  private idOf(chat: Chat, agent: string): string {
    return new SayingsIn(this.deps.store).idOf(chat.id, agent) ?? agent;
  }

  /* ---------- did it have its turn to tell him? ---------- */

  private atWork(lead: Chat, by: Pusher, agents: ReadonlySet<string>): boolean {
    return (by.chat !== lead && TURNS.includes(by.chat.state)) || [lead, by.chat].some((c) => !!c.agents?.some((a) => a.state === 'working' && agents.has(a.callId)));
  }

  // 0: it did.
  private tellsUntil(lead: Chat, by: Pusher, { reports, agents }: BranchWork): number {
    if (this.atWork(lead, by, agents)) return this.deps.now() + AGAIN_MS;
    const works = TURNS.includes(lead.state);
    const last = Date.parse(lead.lastTurnAt ?? '') || 0;
    if (by.chat === lead && !by.agent) return works && last < Date.parse(by.at) ? this.deps.now() + AGAIN_MS : 0; // the turn that pushed it
    const came = Math.max(Date.parse(by.at), ...reports.map((r) => Date.parse(r.at)));
    if (!works && (last >= came || !!lead.closedAt || !RESTS.includes(lead.state))) return 0;
    return came + TELLS_MS;
  }

  /* ---------- the look ---------- */

  private async look(project: Project, head: Head, base: string, by: Pusher, lead: Lead, work: BranchWork, may: () => boolean, shared: Shared): Promise<boolean> {
    const { deps } = this;
    const { store } = deps;
    const { asked, orders, reports, told, whose } = work;
    const { secrets, compared, change, commands } = await cleaned(store, { title: head.branch, pull: null, reports, words: told, told, asked, orders, whose }, (known) =>
      readChange(project.repoPath, base, head.commit, known, this.stop.signal).catch((err: unknown) => {
        if (!this.stop.signal.aborted) this.log(`reading what the pushed commit ${head.commit.slice(0, 8)} changed failed: ${appError(err)}`);
        return undefined;
      }),
    );
    // Without the places, which another base moves.
    const sum = change ? createHash('sha256').update(change.lines.filter((l) => l.changed).map((l) => `${'file' in l.place ? `${l.place.file} ${l.place.gone}` : ''} ${l.text}`).join('\n')).digest('hex') : '';
    if (store.branchTried(head.commit, sum)) {
      store.putBranchTried(head.commit, sum, this.iso());
      return true;
    }
    const one = compared.reports.length ? materialOf({ title: compared.title, reports: compared.reports, told: compared.told, pull: null }) : null;
    let two: { material: DoneMaterial; parts: ReturnType<typeof partsOf> } | null = null;
    if (change) {
      const material: DoneMaterial = { title: head.branch, asked, orders, reports, told: toldIn({ reports, told }, ROOM.told), change, ran: await ranOf(store, commands, secrets) };
      two = { material, parts: partsOf(material, secrets) };
    }
    // Reading took a moment: once more, right before it costs something.
    const now = await headsOf(project);
    if (this.stop.signal.aborted || !this.project(project.id) || !now?.some((h) => h.ref === head.ref && h.commit === head.commit) || !may()) return false;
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
    });
    shared.tell();
    this.tidy();
    if (one || two) await this.ask(start, lead, way, one, two);
    return true;
  }

  private async ask(start: BranchLook, lead: Lead, way: Way, one: ReturnType<typeof materialOf>, two: { material: DoneMaterial; parts: ReturnType<typeof partsOf> } | null): Promise<void> {
    const closing = () => this.stop.signal.aborted;
    const [warned, done] = await Promise.all([
      one && this.shared.askModel('reports compared', null, lead, way, SYSTEM, QUESTIONS[way.questions[0]!], one.text),
      two && askDone((question, text) => this.shared.askModel('change looked at', null, lead, way, DONE_SYSTEM, question, text), way, two.material, two.parts, () => this.iso(), closing),
    ]);
    if (closing()) return; // the next start says that it failed
    const found = warned && !('why' in warned) ? findingsIn(warned.text, one!.reports, two?.material.told ?? []) : null;
    for (const f of found ?? []) {
      const outside = await this.outsideOf(one!.reports.find((r) => r.at === f.at && r.place.seq === f.place.seq && r.place.chatId === f.place.chatId)!);
      if (outside) f.outside = outside;
    }
    const more = found ? moreIn((warned as Extract<LoneAnswer, { text: string }>).text) : 0;
    // What he knew of an earlier commit of the branch he knows here.
    const knew = this.looks.filter((l) => l.projectId === start.projectId && l.branch === start.branch).flatMap((l) => l.findings.filter((f) => f.did));
    const same = (a: BranchLook['findings'][number], b: BranchLook['findings'][number]) => ('what' in a ? 'what' in b && sameDone(a, b) : !('what' in b) && sameQuote(a.text, b.text));
    const findings = [...(done && 'findings' in done ? done.findings : []), ...(found ?? [])].map((f): BranchFinding => {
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
    const all = this.looks.flatMap((l) => l.findings).flatMap((f) => (sentQuote(text, 'what' in f ? f.what : f.text) ? [{ outside: 'what' in f ? MODEL_READ : f.outside }] : []));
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
      const n = (counts.get(l.chatId) ?? 0) + 1;
      counts.set(l.chatId, n);
      return n <= KEPT.looks && l.at >= old;
    });
    if (stay.length === this.looks.length) return;
    for (const l of this.looks) if (!stay.includes(l)) this.deps.store.dropBranchLook(l.id);
    this.looks = stay;
    this.deps.emit({ type: 'branch_looks', list: stay });
  }

  private get since(): IsoTime {
    return this.deps.store.setting(FIRST) ?? this.iso();
  }
  private iso(): IsoTime {
    return new Date(this.deps.now()).toISOString();
  }
  private log(line: string): void {
    this.deps.log(line);
  }
}
