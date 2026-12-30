// Says when two chats work on the same files and nobody merged yet: two tasks changed the same file, two chats wrote in one
// folder at the same time, or a chat writes in the project's main folder what a task has changed.
// - Git says what a copy of the code has changed: files that differ both from where its branch left the base and from the
//   base of now. So what was reverted or has landed is gone by itself, and what a chat only read never counts.
// - A tool call says who changed a file and when. What nobody was seen to change counts only once it is committed on a task's
//   branch. Lock files and generated files never count.
// - A copy is read when a chat that may write in it comes to rest, or changes a file that another copy has changed too. One
//   git runs at a time, and none in a repository where only one copy is at work.
// - The leads hear of it once, with the next turn that something else starts. This never starts one. Of a pair that only has
//   files which most tasks change, such as a list of routes, they hear nothing; the user sees it.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import type { Chat, ChatNews, EngineEvent, Id, IsoTime, Message, Project, SameWork, Task } from '../shared/protocol.js';
import { callKind, editedFile } from '../shared/trail.js';
import { baseOf } from './merge.js';
import { isMap, isText, listOf, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { lookInto } from './within-reach.js';
import { git, inside, real } from './worktrees.js';

const WAIT_MS = 1_000; // changes that come together are read together
const AGAIN_MS = 60_000; // how often what stands there is looked at again: the user may have reverted or merged it by hand
const SENT_FILES = 50;
const NOTE_LINES = 5;
export const MANY = 3; // a file that more copies have changed is one that every task touches: it says nothing about the work
const KEPT = 'same-work'; // setting: who changed what, and who heard of what

const LOCK = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.ya?ml|bun\.lockb|go\.sum|Package\.resolved|gradle\.lockfile|packages\.lock\.json|[^/]+\.lock)$/i;
const GENERATED =
  /(?:^|\/)(?:dist|build|out|target|coverage|vendor|node_modules|generated|__generated__|__snapshots__|\.next)\/|\.(?:map|snap|min\.js|min\.css|pb\.go|g\.dart|designer\.cs)$|\.(?:gen|generated)\.[^/]+$|_pb2(?:_grpc)?\.pyi?$/i;
export const saysNothing = (file: string): boolean => LOCK.test(file) || GENERATED.test(file);

/* ---------- which work is the same ---------- */

// How one file of a copy differs from the base.
export interface Changed {
  by: Id | null; // the chat that wrote it, as far as the app saw it
  byTask: Id | null; // that chat's task
  since: IsoTime;
  commits: readonly string[]; // on the branch and not in the base, that touch it
  dirty: boolean; // changed since the last commit
}

// One folder with the code of a repository: a task's worktree, or the project's main folder (task: null).
export interface Copy {
  repo: string;
  dir: string;
  task: Pick<Task, 'id' | 'branch' | 'baseBranch' | 'pair'> | null;
  files: ReadonlyMap<string, Changed>;
}

// Two chats that wrote in one folder while both were at work.
export interface Together {
  dir: string;
  chats: [Id, Id];
  files: [ReadonlySet<string>, ReadonlySet<string>];
  since: IsoTime;
}

// Has this side changed the file in a way that the other one does not have yet?
const alone = (mine: Changed, other: Changed) => mine.dirty || mine.commits.some((c) => !other.commits.includes(c));

export function sameWork(copies: readonly Copy[], together: readonly Together[], taskOf: (chatId: Id) => Id | null): SameWork[] {
  const found = new Map<string, SameWork>();
  const add = (kind: SameWork['kind'], sides: SameWork['sides'], keys: [string, string], file: string, since: IsoTime, usual = false) => {
    const id = [kind, ...keys].join(' ');
    const same = found.get(id) ?? { id, kind, sides, files: [], fileCount: 0, since, usual: true };
    same.files.push(file);
    if (since < same.since) same.since = since;
    if (!usual) delete same.usual;
    found.set(id, same);
  };

  const branches = new Map(copies.flatMap((c) => (c.task?.branch ? [[`${c.repo} ${c.task.branch}`, c] as const] : [])));
  // One began on the branch of the other: it knows what it builds on.
  const buildsOn = (from: Copy, on: Copy): boolean => {
    const seen = new Set<Copy>();
    for (let c: Copy | undefined = from; c?.task && !seen.has(c); c = branches.get(`${c.repo} ${c.task.baseBranch}`)) {
      if (c === on) return true;
      seen.add(c);
    }
    return false;
  };

  const byFile = new Map<string, Copy[]>();
  for (const c of copies) {
    for (const file of c.files.keys()) {
      if (saysNothing(file)) continue;
      const key = `${c.repo}\0${file}`;
      const there = byFile.get(key);
      if (there) there.push(c);
      else byFile.set(key, [c]);
    }
  }
  for (const [key, there] of byFile) {
    const file = key.slice(key.indexOf('\0') + 1);
    for (let i = 0; i < there.length; i++) {
      for (let k = i + 1; k < there.length; k++) {
        // The main folder first, else in an order that stays.
        const [a, b] = !there[k]!.task || (there[i]!.task && there[k]!.task!.id < there[i]!.task!.id) ? [there[k]!, there[i]!] : [there[i]!, there[k]!];
        const [x, y] = [a.files.get(file)!, b.files.get(file)!];
        if (a.dir === b.dir || !b.task || a.task?.pair?.other === b.task.id) continue; // two answers of one question: the user keeps one
        const since = x.since > y.since ? x.since : y.since;
        if (a.task) {
          if (alone(x, y) && alone(y, x) && !buildsOn(a, b) && !buildsOn(b, a)) {
            add('tasks', [{ chatId: x.by, taskId: a.task.id }, { chatId: y.by, taskId: b.task.id }], [a.task.id, b.task.id], file, since, there.length > MANY);
          }
        } else if (x.dirty && x.by && x.byTask !== b.task.id) {
          add('main', [{ chatId: x.by, taskId: x.byTask }, { chatId: y.by, taskId: b.task.id }], [x.by, b.task.id], file, since, there.length > MANY);
        }
      }
    }
  }

  // It is over once what one of them wrote is committed or taken back.
  for (const t of together) {
    const files = copies.find((c) => c.dir === t.dir)?.files;
    const open = t.files.map((side) => [...side].filter((f) => files?.get(f)?.dirty && !saysNothing(f)));
    if (!open.every((side) => side.length)) continue;
    const sides = t.chats.map((chatId) => ({ chatId, taskId: taskOf(chatId) })) as SameWork['sides'];
    for (const file of new Set(open.flat())) add('folder', sides, t.chats, file, t.since);
  }
  for (const s of found.values()) {
    s.fileCount = s.files.length;
    s.files = s.files.sort().slice(0, SENT_FILES);
  }
  return [...found.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/* ---------- what git says of one copy ---------- */

export interface Read {
  commits: Map<string, { ids: string[]; first: IsoTime }>;
  dirty: Set<string>;
}

// A commit's own time, in seconds: whoever made it wrote it, so it can be any number. None is later than now.
export const timeOf = (seconds: string): IsoTime => new Date(Math.min(Math.max(0, Number(seconds) || 0) * 1000, Date.now())).toISOString();

// Null: git could not say. Reads only.
export async function readCopy(dir: string, base: string | null, landed: string | null, signal: AbortSignal): Promise<Read | null> {
  const names = (raw: string) => new Set(raw.split('\0').filter(Boolean));
  const look = await lookInto(dir, { signal });
  const status = await look(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
  if (!status.ok) return null;
  const lines = [...names(status.raw)];
  const dirty = new Set(lines.map((l) => l.slice(3)));
  const commits: Read['commits'] = new Map();
  if (!base) return { commits, dirty };

  const fork = await git(dir, ['merge-base', 'HEAD', base], { signal });
  if (!fork.ok) return null;
  const log = await git(dir, ['log', '--full-history', '--no-renames', '--no-show-signature', '--format=%x01%H %ct', '--name-only', '-z', `${fork.out}..HEAD`, ...(landed ? [`^${landed}`] : [])], { signal });
  if (!log.ok) return null;
  for (const commit of log.raw.split('\x01').slice(1)) {
    const [head, ...files] = commit.split('\0');
    const [id, at] = head!.trim().split(' ');
    const first = timeOf(at!);
    for (const name of files) {
      const file = name.replace(/^\n/, '');
      if (!file) continue;
      const known = commits.get(file);
      if (known) known.ids.push(id!);
      else commits.set(file, { ids: [id!], first });
      if (known && first < known.first) known.first = first;
    }
  }
  if (!commits.size && !dirty.size) return { commits, dirty };
  // What it still differs in, from where it left the base and from the base of now: a revert, or a squashed merge, is none.
  const untracked = new Set(lines.filter((l) => l.startsWith('??')).map((l) => l.slice(3)));
  for (const ref of new Set([fork.out, base])) {
    const differs = await look(['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', ref]);
    if (!differs.ok) return null;
    const left = names(differs.raw);
    for (const file of commits.keys()) if (!left.has(file)) commits.delete(file);
    for (const file of dirty) if (!left.has(file) && !untracked.has(file)) dirty.delete(file);
  }
  return { commits, dirty };
}

/* ---------- in the engine ---------- */

export interface SameWorkDeps {
  store: Store;
  now(): number;
  tasks(): Iterable<Task>;
  projects(): Iterable<Project>;
  chat(id: Id): Chat | undefined;
  repoOf(repoPath: string): Promise<string>;
  leadOf(chat: Chat): Chat; // the chat that manages it, or the chat itself
  canTalk(a: Chat, b: Chat): boolean; // no wall between the accounts that they use, and both are known
  // Whom a line that names this task tells the reader about. Null: a wall hides the task from it.
  aboutTask(reader: Chat, taskId: Id): Id[] | null;
  saveMessage(m: Message): void;
  // Takes back a note that its chat has not read. False: a turn has it already.
  takeBack(m: Message): boolean;
  emit(list: SameWork[]): void;
  log(line: string): void;
}

interface Place {
  key: string;
  repoPath: string;
  dir: string;
  also: string | null; // the same folder as the chats may write it, through a link
  task: Task | null;
}
interface Wrote {
  by: Id;
  since: IsoTime;
  seen: number; // see `steps`
}

type Told = Record<Id, string[]>;
type Open = Record<Id, { note: Id; about: string[] }>;
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const isWrote = (v: unknown): v is [string, Id, IsoTime] => isTexts(v) && v.length === 3;
const isOpen = (v: unknown): v is Open[Id] => isMap(v) && isText(v.note) && isTexts(v.about);

const AT_WORK: readonly Chat['state'][] = ['starting', 'working', 'needs_permission', 'asked_you', 'waiting_for_chat'];
export const atWork = (c: ChatNews | undefined) => !!c && AT_WORK.includes(c.state);
// Every other chat has its edit tools off.
const mayWrite = (c: ChatNews) => c.isCoder || !!c.found || c.openElsewhere;

export class SameWorkWatch {
  private steps = 0; // counts edits and looks at git, to say which came first
  private readonly calls = new Map<Id, Map<string, { name: string; input: unknown }>>(); // by chat: each edit that still runs
  private readonly wrote = new Map<string, Wrote>(); // by whole path
  private readonly inTurn = new Map<Id, Map<string, Set<string>>>(); // what each chat at work wrote since it began, by place
  private readonly ran = new Set<Id>(); // ran a command since it began: that may have changed or committed anything
  private readonly together = new Map<string, Together & { place: string; seen: number }>();
  private readonly copies = new Map<string, Copy & { readAt: number }>(); // by place, as git said last
  private readonly stood = new Map<Id, string>(); // where a task stood when it was looked at last
  private readonly reals = new Map<string, string>();
  private readonly told: Told = {}; // by lead: what it read about
  private readonly open: Open = {}; // by lead: its note that it has not read
  private readonly due = new Set<string>();
  private readonly failed = new Set<string>(); // git could not say: asked once more at once, then as often as what stands there
  private readonly stop = new AbortController();
  private kept = '';
  private timer: NodeJS.Timeout | null = null;
  private again: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  list: SameWork[] = [];

  constructor(
    private readonly deps: SameWorkDeps,
    private readonly waitMs = WAIT_MS,
    private readonly againMs = AGAIN_MS,
  ) {
    this.kept = deps.store.setting(KEPT) ?? '';
    const kept = mapOf(saved(deps.store, KEPT), (v): v is unknown => true);
    for (const [file, by, since] of listOf(kept.wrote, isWrote)) this.wrote.set(file, { by, since, seen: 0 });
    Object.assign(this.told, mapOf(kept.told, isTexts));
    Object.assign(this.open, mapOf(kept.open, isOpen));
  }

  start(): void {
    for (const p of this.places()) if (p.task) this.look(p);
    this.again = setInterval(() => {
      for (const p of this.places()) if (this.failed.has(p.key) || this.list.some((s) => this.isOf(s, p))) this.look(p);
    }, this.againMs);
    this.again.unref();
  }

  async shutdown(): Promise<void> {
    this.stop.abort(new Error('The app is closing.'));
    if (this.timer) clearTimeout(this.timer);
    if (this.again) clearInterval(this.again);
    await this.running;
  }

  // Every event of the engine comes by here: no disk, no git, and nothing that grows with the number of chats.
  saw(event: EngineEvent): void {
    if (event.type === 'transcript') {
      const { chatId, at, item } = event.event;
      if (item.type === 'tool_call') {
        const kind = callKind(item.name, item.input);
        if (kind === 'file') {
          const calls = this.calls.get(chatId) ?? new Map<string, { name: string; input: unknown }>();
          this.calls.set(chatId, calls.set(item.callId, { name: item.name, input: item.input }));
        } else if (kind === 'command' || kind === 'commit') this.ran.add(chatId);
      } else if (item.type === 'tool_result') {
        const calls = this.calls.get(chatId);
        if (!calls?.has(item.callId)) return;
        const { name, input } = calls.get(item.callId)!;
        calls.delete(item.callId);
        const chat = item.ok && this.deps.chat(chatId);
        if (chat) this.changed(chat, path.resolve(chat.cwd, editedFile(name, input, item.diffs)), at);
      }
    } else if (event.type === 'chat') {
      if (!atWork(event.chat)) this.rests(event.chat);
      if (event.chat.removedAt) this.soon();
    } else if (event.type === 'task') {
      const t = event.task;
      const stands = [t.status, t.codeWorktreePath, t.merged?.head].join(' ');
      if (this.stood.get(t.id) === stands) return;
      this.stood.set(t.id, stands);
      const place = t.status === 'open' && this.places().find((p) => p.task?.id === t.id);
      if (place) this.look(place);
      else this.soon(); // what it had in common with others is over
    } else if (event.type === 'snapshot') this.soon(); // a project left or came back
  }

  private changed(chat: Chat, given: string, at: IsoTime): void {
    const places = this.places();
    const place = this.placeOf(places, given);
    const file = place ? path.join(place.dir, path.relative(inside(given, place.dir) ? place.dir : place.also!, given)) : given;
    if (!place && !chat.taskId) return;
    const seen = ++this.steps;
    this.wrote.set(file, { by: chat.id, since: this.wrote.get(file)?.since ?? at, seen });
    if (!place) return;
    const rel = path.relative(place.dir, file);
    if (saysNothing(rel)) return;

    const mine = this.inTurn.get(chat.id) ?? new Map<string, Set<string>>();
    this.inTurn.set(chat.id, mine);
    mine.set(place.key, (mine.get(place.key) ?? new Set()).add(rel));
    if (atWork(chat)) {
      for (const [id, theirs] of this.inTurn) {
        const files = theirs.get(place.key);
        if (id === chat.id || !files || !atWork(this.deps.chat(id))) continue;
        const [a, b] = id < chat.id ? [id, chat.id] : [chat.id, id];
        const key = `${a} ${b} ${place.key}`;
        const sides: Together['files'] = a === id ? [files, mine.get(place.key)!] : [mine.get(place.key)!, files];
        const known = this.together.get(key);
        if (!known) this.look(place);
        this.together.set(key, { place: place.key, dir: place.dir, chats: [a, b], files: sides, since: known?.since ?? at, seen });
      }
    }
    const others = this.peers(places, place).filter((p) => this.wrote.has(path.join(p.dir, rel)) || this.copies.get(p.key)?.files.has(rel));
    if (others.length && !this.copies.get(place.key)?.files.has(rel)) for (const p of [place, ...others]) this.look(p);
  }

  private rests(chat: ChatNews): void {
    const wrote = this.inTurn.get(chat.id);
    const ran = this.ran.delete(chat.id);
    this.inTurn.delete(chat.id);
    this.calls.delete(chat.id);
    if (!wrote && !(ran && mayWrite(chat))) return;
    const places = this.places();
    const own = chat.taskId ?? this.placeOf(places, chat.cwd)?.key;
    for (const p of places) if (wrote?.has(p.key) || (ran && p.key === own)) this.look(p);
  }

  /* where the code is */

  private real(dir: string): string {
    let known = this.reals.get(dir);
    if (!known) this.reals.set(dir, (known = real(dir)));
    return known;
  }

  private places(): Place[] {
    const places: Place[] = [];
    for (const p of this.deps.projects()) {
      const dir = this.real(p.repoPath);
      if (!places.some((x) => x.dir === dir)) places.push({ key: dir, repoPath: p.repoPath, dir, also: p.repoPath, task: null });
    }
    const repoPaths = new Map([...this.deps.projects()].map((p) => [p.id, p.repoPath]));
    for (const task of this.deps.tasks()) {
      const repoPath = repoPaths.get(task.projectId);
      if (task.status !== 'open' || !task.worktreePath || !task.branch || !repoPath) continue;
      const own = this.real(task.worktreePath);
      const dir = task.codeWorktreePath ?? own;
      places.push({ key: task.id, repoPath, dir, also: dir === own ? task.worktreePath : null, task });
    }
    return places;
  }

  // The innermost one that holds this file; a task's before the main folder.
  private placeOf(places: readonly Place[], file: string): Place | undefined {
    let best: Place | undefined;
    for (const p of places) if ((inside(file, p.dir) || (p.also && inside(file, p.also))) && (!best || p.dir.length >= best.dir.length)) best = p;
    return best;
  }

  private readonly repos = new Map<string, string>(); // by the project's folder
  private repo = (p: Place) => this.repos.get(p.repoPath) ?? p.repoPath;

  private peers(places: readonly Place[], place: Place): Place[] {
    return places.filter((p) => p.key !== place.key && this.repo(p) === this.repo(place));
  }

  private isOf(s: SameWork, p: Place): boolean {
    return p.task ? s.sides.some((x) => x.taskId === p.task!.id) : s.kind !== 'tasks';
  }

  /* one look after the other */

  private look(p: Place): void {
    this.due.add(p.key);
    this.soon();
  }

  private soon(): void {
    if (this.timer || this.running || this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.run()
        .catch((err: unknown) => void (this.stop.signal.aborted || this.deps.log(`looking for chats at the same work failed: ${appError(err)}`)))
        .finally(() => {
          this.running = null;
          if (this.due.size) this.soon();
        });
    }, this.waitMs);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    const began = ++this.steps;
    const bases = new Map<string, string>();
    const unsure = new Set<string>();
    const later: string[] = [];
    for (const p of this.deps.projects()) if (!this.repos.has(p.repoPath)) this.repos.set(p.repoPath, await this.deps.repoOf(p.repoPath));
    for (;;) {
      const places = this.places();
      const place = places.find((p) => this.due.has(p.key));
      if (!place) {
        this.due.clear();
        // Before anything new is said, both sides are read as they are now.
        const known = new Set(this.list.map((s) => s.id));
        const fresh = this.compare(places).filter((s) => !known.has(s.id));
        for (const p of places) {
          if (unsure.has(p.key) || (this.copies.get(p.key)?.readAt ?? 0) >= began || !fresh.some((s) => this.isOf(s, p))) continue;
          unsure.add(p.key);
          this.due.add(p.key);
        }
        if (this.due.size) continue;
        this.publish(this.compare(places));
        this.keep(places);
        for (const key of later) this.due.add(key);
        return;
      }
      this.due.delete(place.key);
      const peers = this.peers(places, place);
      const waits = [...this.together.values()].some((t) => t.place === place.key);
      // Alone in its repository, or a main folder where no chat wrote: there is nothing to compare.
      const counts = (p: Place) => !!p.task || [...this.wrote.keys()].some((f) => inside(f, p.dir) && this.placeOf(places, f) === p);
      if (!waits && !(counts(place) && peers.some(counts))) {
        this.copies.delete(place.key);
        continue;
      }
      const readAt = ++this.steps;
      const { task } = place;
      const baseKey = `${place.repoPath} ${task?.baseBranch}`;
      if (task && !bases.has(baseKey)) bases.set(baseKey, (await baseOf({ repoPath: place.repoPath, baseBranch: task.baseBranch })).baseRef);
      const read = await readCopy(place.dir, task ? bases.get(baseKey)! : null, task?.merged?.head ?? null, this.stop.signal);
      this.stop.signal.throwIfAborted();
      if (read) this.failed.delete(place.key);
      else if (!this.failed.has(place.key)) {
        this.failed.add(place.key);
        later.push(place.key); // its base may have got another name meanwhile
        if (this.copies.has(place.key)) continue; // what is known holds until then
      }
      this.took(place, read, readAt);
      const files = this.copies.get(place.key)?.files;
      for (const p of peers) {
        const there = this.copies.get(p.key);
        // Never read, or it wrote one of these files since.
        const writes = () => [...(files?.keys() ?? [])].some((f) => (this.wrote.get(path.join(p.dir, f))?.seen ?? -1) >= (there?.readAt ?? 0) && !there?.files.has(f));
        if ((p.task && !there) || writes()) this.due.add(p.key);
      }
    }
  }

  // What git said of a copy, with who changed it.
  private took(place: Place, read: Read | null, readAt: number): void {
    const files = new Map<string, Changed>();
    const { task } = place;
    for (const file of new Set([...(read?.commits.keys() ?? []), ...(read?.dirty ?? [])])) {
      const w = this.wrote.get(path.join(place.dir, file));
      const c = read!.commits.get(file);
      if (!w && !c) continue; // a setup command, or the user
      const by = w?.by ?? task?.coderChatId ?? null;
      files.set(file, { by, byTask: (by && this.deps.chat(by)?.taskId) || null, since: w?.since ?? c!.first, commits: c?.ids ?? [], dirty: !!w && read!.dirty.has(file) });
    }
    this.copies.set(place.key, { repo: this.repo(place), dir: place.dir, task, files, readAt });
    if (!read) return;
    // Not changed any more: whoever changes it again begins anew.
    for (const [file, w] of this.wrote) if (w.seen < readAt && inside(file, place.dir) && !files.has(path.relative(place.dir, file))) this.wrote.delete(file);
    for (const [key, t] of this.together) {
      if (t.place === place.key && t.seen < readAt && t.files.some((side) => ![...side].some((f) => files.get(f)?.dirty))) this.together.delete(key);
    }
  }

  private compare(places: readonly Place[]): SameWork[] {
    const here = places.flatMap((p) => this.copies.get(p.key) ?? []);
    const there = (id: Id) => !!this.deps.chat(id);
    const pairs = [...this.together.values()].filter((t) => t.chats.every(there));
    return sameWork(here, pairs, (id) => this.deps.chat(id)?.taskId ?? null).filter((s) => s.kind !== 'main' || there(s.sides[0].chatId!));
  }

  private publish(list: SameWork[]): void {
    if (JSON.stringify(list) !== JSON.stringify(this.list)) {
      this.list = list;
      this.deps.emit(list);
    }
    this.tell();
  }

  /* what the leads hear */

  private tell(): void {
    const wanted = new Map<Id, (SameWork & { about: Id[] })[]>();
    for (const s of this.list) {
      if (s.usual) continue;
      const chats = s.sides.flatMap((x) => (x.chatId && this.deps.chat(x.chatId)) || []);
      for (const lead of new Set(chats.map((c) => this.deps.leadOf(c)))) {
        if (lead.found || !chats.every((c) => this.deps.canTalk(lead, c))) continue;
        const about = s.sides.map((x) => (x.taskId ? this.deps.aboutTask(lead, x.taskId) : []));
        if (about.includes(null)) continue;
        wanted.set(lead.id, [...(wanted.get(lead.id) ?? []), { ...s, about: [...new Set([...s.sides.flatMap((x) => x.chatId ?? []), ...about.flatMap((ids) => ids ?? [])])] }]);
      }
    }
    for (const id of new Set([...wanted.keys(), ...Object.keys(this.open)])) {
      const open = this.open[id];
      const note = open && this.deps.store.getMessage(open.note);
      const told = (this.told[id] ??= []);
      let list = (wanted.get(id) ?? []).filter((s) => !told.includes(s.id));
      if (open) {
        const about = list.map((s) => s.id);
        if (note?.status === 'queued' && String(about) === String(open.about)) continue;
        if (note?.status !== 'queued' || !this.deps.takeBack(note)) {
          told.push(...open.about);
          list = list.filter((s) => !open.about.includes(s.id));
        }
        delete this.open[id];
      }
      if (!list.length) continue;
      const parts = list.slice(0, NOTE_LINES).map((s) => ({ text: `${this.words(s)}\n`, about: s.about }));
      const all = parts.flatMap((p) => p.about);
      const more = list.length - parts.length;
      if (more > 0) parts.push({ text: `And ${more} more pair${more === 1 ? '' : 's'} like these; the user sees them all in the branches' panels.\n`, about: all });
      parts.push({ text: 'This is only information, so that it does not first show at the merge: no answer is needed. If it is the same work, let one of them do it.', about: all });
      const m: Message = { id: randomUUID(), from: 'app', to: id, kind: 'note', text: parts.map((p) => p.text).join(''), replyTo: null, status: 'queued', reason: null, parts, at: new Date(this.deps.now()).toISOString() };
      this.open[id] = { note: m.id, about: list.map((s) => s.id) };
      this.deps.saveMessage(m);
    }
  }

  private words(s: SameWork): string {
    const names = new Map([...this.deps.tasks()].map((t) => [t.id, t.name]));
    const [a, b] = s.sides.map((x) => {
      const chat = x.chatId && this.deps.chat(x.chatId);
      const task = x.taskId && names.get(x.taskId);
      return chat ? `"${chat.name}"${task ? ` (task "${task}")` : ''}` : `Task "${task}"`;
    });
    const files = `${s.files.slice(0, 3).join(', ')}${s.fileCount > 3 ? ` and ${s.fileCount - 3} more` : ''}`;
    // Always with its day: the note may be read days after it was written.
    const since = new Date(s.since).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (s.kind === 'tasks') return `${a} and ${b} have both changed ${files} since ${since}, and neither is merged yet.`;
    if (s.kind === 'main') return `${a} has changed ${files} in the project's main folder, and ${b} has changed the same in its own worktree, since ${since}. Neither is in the base branch yet.`;
    return `${a} and ${b} have been writing in the same folder at the same time since ${since}: ${files}.`;
  }

  // Who changed what cannot be read from git, so it outlives the app. Of tasks and chats that are gone, nothing.
  private keep(places: readonly Place[]): void {
    const tasks = new Set([...this.deps.tasks()].filter((t) => t.status === 'open').map((t) => t.id));
    for (const [file, w] of this.wrote) if (!this.placeOf(places, file) && !tasks.has(this.deps.chat(w.by)?.taskId ?? '')) this.wrote.delete(file);
    for (const key of this.copies.keys()) if (!places.some((p) => p.key === key)) this.copies.delete(key);
    for (const [id, about] of Object.entries(this.told)) {
      this.told[id] = about.filter((s) => s.split(' ').slice(1).every((x) => tasks.has(x) || this.deps.chat(x)));
      if (!this.told[id]!.length || !this.deps.chat(id)) delete this.told[id];
    }
    const kept = JSON.stringify({ wrote: [...this.wrote].map(([file, w]) => [file, w.by, w.since]), told: this.told, open: this.open });
    if (kept === this.kept) return;
    this.kept = kept;
    this.deps.store.putSetting(KEPT, kept);
  }
}
