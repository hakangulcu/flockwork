// A record of the work: who gave which work to whom, when, on which account, and what came of it. Two files in a folder that
// the user chose: one to read (Markdown), one for programs (a JSON fact on each line, docs/record.md). All of it is read from
// the trails of the orders (trail.ts), so both say the same as "What happened". No model call, and nothing leaves the Mac.
// - What an account that is kept separate or a removed project had a part in is left out unless it is chosen by name; the
//   files say that, not whose it was. What counts is the account that a chat was on at that time, of both ends of an order. A
//   task with a chat that ever was on such an account keeps its name, its branch and its merges to itself.
// - Words, commands and paths come in only with `texts`. Without it a name that was made of the words of an order is none.
//   Passwords, keys and environment values never come in (hide.ts).
// - It is made in short stretches, as a trail is: the engine serves the chats in between.
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import { usedAccount, type Chat, type Id, type IsoTime, type Project, type RecordApart, type RecordResult, type Task, type Trail, type TrailOf, type TrailRows, type TrailState, type TrailStep, type WindowCommandBody } from '../shared/protocol.js';
import { slug } from '../shared/slug.js';
import { buildTrail, trailDetail } from '../shared/trail.js';
import { hide, leaveOut, ownSecrets, uncut } from './hide.js';
import { plainName } from './letters.js';
import type { Store } from './store.js';
import { syncedBy } from './synced.js';
import { sourceOf } from './trail.js';

export const RECORD_VERSION = 1; // of the lines in the .jsonl file: raise it when one changes its meaning, and say so in docs/record.md

const SLICE_MS = 12; // of work before the engine may do something else
const MARKS = 200; // rows read at once
const NOTES = 2_000; // the same, where hardly any of them counts
const WRITE_CHARS = 200_000;

export interface RecordDeps {
  store: Store;
  now(): number;
  // Also what is not in the app any more, as far as the app still knows it.
  chats: readonly Chat[];
  tasks: readonly Task[];
  projects: readonly Project[];
  accounts: readonly { id: Id; name: string; provider: string }[];
  separate(accountId: Id): boolean;
  home: string;
  signal?: AbortSignal; // ends the writing, when the app closes
}
export type RecordAsk = Omit<Extract<WindowCommandBody, { type: 'write_record' }>, 'type'>;

type Row = Record<string, unknown>;

// Who gave a chat its name, kept beside it: a chat from outside the app is called by its first words else.
export const TITLED = 'titled:';
// Of a chat that was taken over from the Claude app: until when it ran there, and on which account (nothing: not known).
export const RAN_OUTSIDE = 'ran-outside:';

/* ---------- what is in it ---------- */

// background: its call had its result while it went on, and nobody saw its end.
type Ended = TrailState | 'background';
interface Order {
  id: string;
  kind: 'order' | 'ask' | 'tell' | 'command'; // command: a command of a chat started or went on with the other one
  at: IsoTime;
  by: Id; // a chat, 'user' or 'app'
  to: Id;
  for: string | null; // the order it was a part of
  state: TrailState | 'delivered'; // delivered: a tell was read, and what came of it is not known
  ms: number | null;
  tokens: { input: number; output: number; atLeast: boolean } | null;
  ranOn: { account: Id | null; model: string | null }[];
  fromFile: boolean;
  probably: boolean;
  more: boolean;
  notes: string[];
  theirs: string[]; // those of them that are words of a chat or a CLI
  text: string;
  rows: TrailRows | undefined;
  agents: { kind: string; name: string; state: TrailState; ms: number | null }[];
  files: { path: string; edits: number; added: number | null; removed: number | null }[];
  commands: { command: string; runs: number; state: Ended }[];
  git: { does: string[]; command: string; runs: number; state: Ended }[];
}
interface Opened {
  at: IsoTime;
  by: Id;
  chat: Id;
  why: string | null;
}
interface Merge {
  at: IsoTime;
  task: Task;
  branch: string | null;
  into: string;
  head: string | null;
}
interface Collected {
  orders: Order[];
  opened: Opened[];
  merges: Merge[];
  loose: number; // turns that no order was found for
}
// What is left out: by an account or a project, and what else went with it.
interface Left {
  account: Set<Id>;
  project: Set<Id>;
  task: Set<Id>; // those that do not say their name
  unknown: Set<string>; // orders and opened chats: the account they were given or done on is not known, and may be one
  merges: number;
}
// The accounts that a chat was on: behind each of its moves the next one. Null: not known any more.
interface Past {
  moves: IsoTime[];
  on: (Id | null)[];
}

const KINDS: Partial<Record<TrailStep['kind'], Order['kind']>> = { order: 'order', ask: 'ask', tell: 'tell', started: 'command' };
const MERGED = /^(\S+) was merged into (.+)\.$/; // as the task's log has it
const GIT = /(?:^|[;&|(\n{]|\b(?:then|do|else)\s)\s*(?:\w+=\S*\s+|(?:sudo|time|command|exec|env)\s+)*(?:git((?:\s+-[cC]\s+\S+|\s+-(?![cC]\s)[\w-]+(?:=\S*)?)*)\s+(commit|merge|push|rebase|cherry-pick|revert|am)|gh\s+pr\s+(create|merge))(?![-\w])([^;&|\n)]*)/g;
// What git does in a command, for example push. Not what only stands in quotes, in a text that is handed over or behind #,
// nor what is only tried.
export function gitDoes(command: string): string[] {
  const inner = command.replace(/\b(?:ba|z)?sh\s+-[a-z]{0,4}c\s+(["'])/g, ';$1;'); // a command in a command
  let bare = '';
  let nested = ''; // the quote around it
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === '\\') (bare += inner[++i] === '\n' ? ' ' : 'x');
    else if ((c === '"' || c === "'") && inner[i - 1] === ';' && inner[i + 1] === ';') nested = c;
    else if (c === nested) (nested = ''), (bare += ' ');
    else if (c === '"' || c === "'") {
      for (i++; i < inner.length && inner[i] !== c; i++) if (inner[i] === '\\' && c === '"') i++;
      bare += 'x';
    } else if (c === '#' && /^$|\s/.test(inner[i - 1] ?? '')) {
      const end = inner.indexOf('\n', i);
      i = (end < 0 ? inner.length : end) - 1;
    } else if (inner.startsWith('<<', i) && inner[i + 2] !== '<') {
      const word = /^<<-?\s{0,4}\\?["']?(\w{1,40})["']?/.exec(inner.slice(i, i + 60));
      if (!word) continue;
      const line = inner.indexOf('\n', i);
      const end = line < 0 ? -1 : inner.slice(line).search(new RegExp(`\\n[ \\t]*${word[1]}(?=[\\n)"';]|$)`));
      bare += ' ';
      i += word[0].length - 1;
      if (end >= 0) (bare += inner.slice(i + 1, line)), (i = line + end + word[1]!.length);
      else if (line >= 0) i = inner.length;
    } else bare += c;
  }
  const does = [...bare.matchAll(GIT)].flatMap((m) => (/\s(?:--dry-run|--abort|--help|-h)(?!\S)/.test(`${m[1] ?? ''}${m[4]}`) || (m[2] === 'push' && /\s-n(?!\S)/.test(m[4]!)) ? [] : [m[2] ?? `pr ${m[3]}`]));
  return [...new Set(does)];
}

// Work in stretches of SLICE_MS.
class Pace {
  private since = performance.now();
  constructor(private readonly signal?: AbortSignal) {}
  async rest(): Promise<void> {
    if (this.signal?.aborted) throw new Error('The app is closing, so the record was not written.');
    if (performance.now() - this.since < SLICE_MS) return;
    await breath();
    this.since = performance.now();
  }
  async run<T>(work: Generator<undefined, T>): Promise<T> {
    for (;;) {
      const r = work.next();
      if (r.done) return r.value;
      await this.rest();
    }
  }
}

class Collector {
  readonly chats: Map<Id, Chat>;
  readonly source;
  private readonly projects: Map<Id, Project>;
  private readonly taskOf: Task | undefined;
  private readonly chosen: Set<Id>;
  private readonly orders = new Map<string, Order>();
  private readonly opened = new Map<string, Opened>();
  private readonly covered = new Map<Id, Set<number>>(); // the lines that a trail was made of
  private readonly cut = new Set<Id>(); // the messages whose part of a trail was left out there
  private readonly cutChats = new Set<Id>();
  private readonly pasts = new Map<Id, Past>();
  private readonly anyApart: boolean;
  readonly left: Left = { account: new Set(), project: new Set(), task: new Set(), unknown: new Set(), merges: 0 };

  constructor(
    private readonly deps: RecordDeps,
    private readonly ask: RecordAsk,
    private readonly pace: Pace,
  ) {
    this.chats = new Map(deps.chats.map((c) => [c.id, c]));
    this.projects = new Map(deps.projects.map((p) => [p.id, p]));
    this.taskOf = 'taskId' in ask.of ? deps.tasks.find((t) => t.id === (ask.of as { taskId: Id }).taskId) : undefined;
    const named = 'projectId' in ask.of ? ask.of.projectId : this.taskOf?.projectId;
    if (('taskId' in ask.of && !this.taskOf) || (named && !this.projects.has(named))) throw new Error('That is not in the app any more.');
    this.chosen = new Set([...ask.also, ...(named ? [named] : [])]);
    this.anyApart = deps.accounts.some((a) => this.accountApart(a.id));
    // A record is made order by order: it asks for no trail of a task, and does not use the summary.
    this.source = sourceOf(deps.store, { chat: (id) => this.chats.get(id), task: () => undefined, chats: () => [], worktreesOf: () => [], leftOf: () => 0 });
  }

  inScope(c: Chat): boolean {
    const { of } = this.ask;
    return 'taskId' in of ? c.taskId === of.taskId : 'projectId' in of ? c.projectId === of.projectId : true;
  }
  accountApart = (id: Id): boolean => this.deps.separate(id) && !this.chosen.has(id);
  private inSpan = (at: IsoTime): boolean => (!this.ask.from || at >= this.ask.from) && (!this.ask.to || at < this.ask.to);
  private projectApart = (id: Id): boolean => !!(this.projects.get(id)?.removedAt ?? !this.projects.has(id)) && !this.chosen.has(id);

  // All that is left out here unless it is chosen: also an account that a chat, or one it wrote with, was on only before.
  async apart(): Promise<RecordApart[]> {
    const mine = this.deps.chats.filter((c) => this.inScope(c));
    const separate = this.deps.accounts.filter((a) => this.deps.separate(a.id));
    const accounts = new Set<Id>();
    if (separate.length) {
      for (const c of new Set([...mine, ...mine.flatMap((c) => this.peers(c))])) {
        for (const id of await this.accountsOf(c)) for (const x of id ? [id] : separate.map((a) => a.id)) accounts.add(x);
        await this.pace.rest();
      }
    }
    const projects = new Set(mine.map((c) => c.projectId));
    return [
      ...separate.filter((a) => accounts.has(a.id)).map((a) => ({ id: a.id, name: a.name, what: 'account' as const })),
      ...('all' in this.ask.of ? this.deps.projects.filter((p) => p.removedAt && projects.has(p.id)).map((p) => ({ id: p.id, name: p.name, what: 'project' as const })) : []),
    ];
  }

  // The chats that it got something from or sent something to.
  private peers(c: Chat): Chat[] {
    const rows = this.deps.store.db.prepare("SELECT json_extract(data, '$.from') AS id FROM messages WHERE to_id = ? UNION SELECT to_id AS id FROM messages WHERE json_extract(data, '$.from') = ?").all(c.id, c.id) as Row[];
    return rows.flatMap((r) => this.chats.get(String(r.id)) ?? []);
  }

  /* ----- the accounts a chat was on ----- */

  // Where a chat of the Claude app ran nobody may know (usedAccount): then it is null here too, not the account of its folder.
  // The chat knows only its last move. Its lines know when the others were, and its later turns say their account.
  private async past(chat: Chat): Promise<Past> {
    const known = this.pasts.get(chat.id);
    if (known) return known;
    const p: Past = { moves: [], on: [usedAccount(chat)] };
    const { moved } = chat;
    if (moved) {
      const { db } = this.deps.store;
      const notes = db.prepare(`SELECT at FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND item LIKE '{"type":"note","text":"Moved from %'`);
      const last = this.deps.store.lastSeq(chat.id);
      for (let from = 1; from <= last; from += NOTES) {
        p.moves.push(...(notes.all(chat.id, from, from + NOTES - 1) as Row[]).map((r) => String(r.at)));
        await this.pace.rest();
      }
      if (!p.moves.length || p.moves.at(-1)! < moved.at) p.moves.push(moved.at);
      p.on = [...p.moves.slice(1).map(() => null), moved.fromAccountId, usedAccount(chat)];
      if (p.on.includes(null)) {
        const turns = db.prepare("SELECT seq, at, json_extract(item, '$.ranOn.accountId') AS account FROM transcript WHERE chat_id = ? AND seq > ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') ORDER BY seq LIMIT ?");
        for (let after = 0; ; ) {
          const rows = turns.all(chat.id, after, MARKS) as Row[];
          for (const r of rows) if (r.account) p.on[p.moves.filter((m) => m <= String(r.at)).length] ??= String(r.account);
          await this.pace.rest();
          if (rows.length < MARKS) break;
          after = Number(rows.at(-1)!.seq);
        }
      }
    }
    const outside = this.deps.store.setting(RAN_OUTSIDE + chat.id);
    if (outside) {
      const [until, account] = outside.split(' ');
      p.moves.unshift(until!);
      p.on.unshift(account || null);
    }
    this.pasts.set(chat.id, p);
    return p;
  }
  private async accountAt(chat: Chat, at: IsoTime): Promise<Id | null> {
    const { moves, on } = await this.past(chat);
    return on[moves.filter((m) => m <= at).length]!;
  }
  private async accountsOf(chat: Chat): Promise<(Id | null)[]> {
    return [...(await this.past(chat)).on, chat.accountId, ...(chat.importedFrom ? [chat.importedFrom.accountId] : [])];
  }
  // Was it ever on an account that is left out, or may have been?
  async everApart(chat: Chat): Promise<boolean> {
    if (!this.anyApart) return false;
    let is = false;
    for (const id of await this.accountsOf(chat)) {
      if (id && this.accountApart(id)) this.left.account.add(id);
      is ||= id ? this.accountApart(id) : true;
    }
    return is;
  }
  // May what happened then be in the record? id: what it is, to count it once when that is not known.
  private onAllowed(accounts: readonly (Id | null)[], id: string): boolean {
    const out = accounts.filter((x) => x && this.accountApart(x)) as Id[];
    for (const x of out) this.left.account.add(x);
    if (out.length) return false;
    if (!this.anyApart || !accounts.includes(null)) return true;
    this.left.unknown.add(id);
    return false;
  }

  // A chat with a part in the task was on an account that is left out, or nobody knows who had one: then the task does not
  // say what it is called, nor what came of its branch.
  private readonly closed = new Map<Id, boolean>();
  async taskClosed(task: Task): Promise<boolean> {
    const known = this.closed.get(task.id);
    if (known !== undefined) return known;
    let is = false;
    if (this.anyApart) {
      const mine = this.deps.chats.filter((c) => c.taskId === task.id);
      const named = [task.coderChatId, task.suggestedBy].filter((x) => !!x) as Id[];
      const part = new Set([...mine, ...mine.flatMap((c) => this.peers(c)), ...named.flatMap((id) => this.chats.get(id) ?? [])]);
      is = !mine.length || named.some((id) => !this.chats.has(id));
      for (const c of part) {
        is ||= await this.everApart(c);
        await this.pace.rest();
      }
    }
    if (is) this.left.task.add(task.id);
    this.closed.set(task.id, is);
    return is;
  }

  /* ----- what may be in it ----- */

  // May this chat be named? Notes what is left out when not.
  private allowed(c: Chat): boolean {
    const out = [c.accountId, usedAccount(c)].filter((x) => x && this.accountApart(x)) as Id[];
    if (out.length) for (const x of out) this.left.account.add(x);
    else if (this.projectApart(c.projectId)) this.left.project.add(c.projectId);
    else return true;
    return false;
  }
  // Both ends of an order or of an opened chat, and one of them in what the record is of.
  private ends(by: Id, to: Id): Chat[] | null {
    const ends = [by, to].filter((x) => x !== 'user' && x !== 'app').map((x) => this.chats.get(x));
    if (ends.some((c) => !c)) return null; // the app dropped its copy
    return ends.some((c) => this.inScope(c!)) && ends.map((c) => this.allowed(c!)).every(Boolean) ? (ends as Chat[]) : null;
  }

  async collect(): Promise<Collected> {
    const marks: { chatId: Id; seq: number; user: boolean; message: Id | null }[] = [];
    const lines = this.deps.store.db.prepare(
      "SELECT seq, at, json_extract(item, '$.type') AS type, json_extract(item, '$.from') AS who, json_extract(item, '$.messageId') AS message FROM transcript WHERE chat_id = ? AND seq > ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') ORDER BY seq LIMIT ?",
    );
    for (const c of this.chats.values()) {
      if (!this.inScope(c) || !this.allowed(c)) continue;
      for (let after = 0; ; ) {
        const rows = lines.all(c.id, after, MARKS) as Row[];
        for (const r of rows) if (r.type === 'user_text' && this.inSpan(String(r.at))) marks.push({ chatId: c.id, seq: Number(r.seq), user: r.who === 'user', message: r.message ? String(r.message) : null });
        await this.pace.rest();
        if (rows.length < MARKS) break;
        after = Number(rows.at(-1)!.seq);
      }
    }
    // First the user's orders: most of the rest stands in their trails.
    const has = (m: (typeof marks)[number]) => !!this.covered.get(m.chatId)?.has(m.seq);
    for (const m of marks) if (m.user && !has(m)) await this.add({ chatId: m.chatId, seq: m.seq });
    await this.parts();
    let loose = 0;
    for (const m of marks) {
      if (has(m)) continue;
      const by = m.message ? this.source.message(m.message) : undefined;
      if (by?.kind === 'ask' || by?.kind === 'tell') await this.add({ messageId: by.id, only: true });
      else if (!this.cutChats.has(m.chatId)) await this.add({ chatId: m.chatId, seq: m.seq });
      if (!has(m)) loose++;
    }
    await this.parts();
    await this.messages();
    await this.parts();
    return { orders: [...this.orders.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), opened: [...this.opened.values()], merges: await this.merges(), loose };
  }

  private async parts(): Promise<void> {
    for (const id of this.cut) await this.add({ messageId: id, only: true }); // also those that come in meanwhile
  }

  // What was given and stands in no line yet: it waits, or failed.
  private async messages(): Promise<void> {
    const page = this.deps.store.db.prepare(
      "SELECT seq, id, kind, status, to_id, json_extract(data, '$.from') AS who, json_extract(data, '$.at') AS at FROM messages WHERE seq > ? ORDER BY seq LIMIT ?",
    );
    for (let after = 0; ; ) {
      const rows = page.all(after, MARKS) as Row[];
      for (const r of rows) {
        const kind = String(r.kind);
        const id = String(r.id);
        if (!this.inSpan(String(r.at)) || this.orders.has(`m:${id}`)) continue;
        if (kind === 'user' ? !['queued', 'failed', 'dropped'].includes(String(r.status)) : kind !== 'ask' && kind !== 'tell') continue;
        if (r.to_id !== 'user' && this.ends(String(r.who), String(r.to_id))) await this.add({ messageId: id, ...(kind === 'user' ? {} : { only: true as const }) });
      }
      await this.pace.rest();
      if (rows.length < MARKS) return;
      after = Number(rows.at(-1)!.seq);
    }
  }

  private async add(of: TrailOf): Promise<void> {
    let t: Trail;
    try {
      t = await this.pace.run(buildTrail(this.source, of));
    } catch (err) {
      const id = 'chatId' in of ? of.chatId : null;
      if (id ? this.chats.has(id) && this.deps.store.lastSeq(id) : this.source.message((of as { messageId: Id }).messageId)) throw err;
      return; // it left the app meanwhile
    }
    const owner = new Map<string, Order | null>(); // of each step; null: that order is not in the record, or is in it already
    const within = new Map<string, string | null>(); // the order that a step stands under
    for (const s of t.steps) {
      const kind = KINDS[s.kind];
      const up = s.parentId ? (within.get(s.parentId) ?? null) : null;
      if (!kind) {
        const o = s.parentId ? (owner.get(s.parentId) ?? null) : null;
        owner.set(s.id, o);
        within.set(s.id, up);
        if (s.kind === 'opened') await this.open(s);
        else if (o) this.leaf(o, s);
        continue;
      }
      within.set(s.id, s.id);
      this.cover(s.rows);
      if (s.more) {
        this.cutChats.add(s.chatId);
        if (s.id.startsWith('m:')) this.cut.add(s.id.slice(2));
      }
      const before = this.orders.get(s.id);
      const o = !before || (before.more && !s.more) ? await this.order(kind, s, before?.for ?? up) : null;
      if (o) this.orders.set(s.id, o);
      owner.set(s.id, o);
      await this.pace.rest();
    }
  }

  private cover(rows: TrailRows | undefined): void {
    if (!rows) return;
    let all = this.covered.get(rows.chatId);
    if (!all) this.covered.set(rows.chatId, (all = new Set()));
    for (const [a, b] of rows.ranges) for (let i = a; i <= b; i++) all.add(i);
  }

  private async order(kind: Order['kind'], s: TrailStep, up: string | null): Promise<Order | null> {
    const m = s.rows?.messageId ? this.source.message(s.rows.messageId) : undefined;
    const at = m?.at ?? s.at; // when it was given, not when it was read
    const ends = this.inSpan(at) ? this.ends(s.by, s.chatId) : null;
    if (!ends) return null;
    const chat = this.chats.get(s.chatId)!;
    const { ranOn, silent } = await this.ran(chat, s);
    const then = await Promise.all(ends.map((c) => this.accountAt(c, at)));
    if (!this.onAllowed([...then, ...ranOn.map((r) => r.account)], s.id)) return null;
    return {
      id: s.id,
      kind,
      at,
      by: s.by,
      to: s.chatId,
      for: up,
      state: s.kind === 'tell' && s.state === 'done' ? this.told(s) : s.state,
      ms: s.ms,
      tokens: s.tokens ? { ...s.tokens, atLeast: silent || !!s.fromFile || !!s.more } : null,
      ranOn,
      fromFile: !!s.fromFile,
      probably: !!s.guess,
      more: !!s.more,
      notes: s.notes ?? [],
      theirs: [m?.reason, m?.statusReason].filter((x) => !!x) as string[],
      text: uncut(s.text),
      rows: s.rows,
      agents: [],
      files: [],
      commands: [],
      git: [],
    };
  }

  private leaf(o: Order, s: TrailStep): void {
    const runs = s.count ?? 1;
    if (s.kind === 'agent') {
      o.agents.push({ kind: s.agentKind ?? '', name: (s.name ?? '').replace(/^(.{70,}\s)\S*$/, '$1…'), state: s.state, ms: s.ms });
      if (o.tokens) o.tokens.atLeast = true; // the end of a turn has the tokens of the chat's own model only (adapters/types.ts)
    } else if (s.kind === 'file' && s.tags?.includes('change')) o.files.push({ path: s.text, edits: runs, added: s.lines?.added ?? null, removed: s.lines?.removed ?? null });
    else if (((s.kind === 'command' && s.by !== 'user') || s.kind === 'commit') && s.state !== 'waiting') { // whether that one runs nobody knows
      const does = s.kind === 'commit' ? gitDoes(s.text) : [];
      const did = { command: uncut(s.text), runs, state: s.background && s.state === 'done' ? ('background' as const) : s.state };
      if (does.length) o.git.push({ does, ...did });
      else o.commands.push(did);
    }
  }

  // A tell counts as done in a trail once it was read. What came of it says the turn that read it, which can be one for
  // something else.
  private told(s: TrailStep): Order['state'] {
    if (s.rows?.ranges.some(([a, b]) => b > a)) return s.state; // its own turns, so the trail has seen their end
    const id = s.rows?.messageId;
    const read = id ? this.source.marks(s.chatId, Math.max(1, this.source.seqAt(s.chatId, this.source.message(id)?.at ?? s.at)), MARKS) : [];
    const from = read.findIndex(({ item }) => item.type === 'user_text' && item.messageId === id);
    const end = from < 0 ? undefined : read.slice(from).find(({ item }) => item.type === 'turn_end')?.item;
    if (end?.type !== 'turn_end') return 'delivered';
    return !end.cut ? 'done' : end.cut === 'error' ? 'failed' : 'stopped';
  }

  private async open(s: TrailStep): Promise<void> {
    if (!this.inSpan(s.at) || this.opened.has(s.id)) return;
    const ends = this.ends(s.by, s.chatId);
    if (ends && this.onAllowed(await Promise.all(ends.map((c) => this.accountAt(c, s.at))), s.id)) this.opened.set(s.id, { at: s.at, by: s.by, chat: s.chatId, why: s.why ?? null });
  }

  // The accounts and models that an order ran on: as its turns say it. An older turn does not, so there it is the account
  // that the chat was on at that time, and no model. silent: a turn of it did not say its tokens.
  private async ran(chat: Chat, s: TrailStep): Promise<{ ranOn: Order['ranOn']; silent: boolean }> {
    const ends = this.deps.store.db.prepare(
      "SELECT json_extract(item, '$.ranOn.accountId') AS account, json_extract(item, '$.ranOn.model') AS model, json_extract(item, '$.outputTokens') AS tokens FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.type') = 'turn_end' ORDER BY seq",
    );
    const on = new Map<string, Order['ranOn'][number]>();
    const add = (account: Id | null, model: string | null) => on.set(`${account} ${model}`, { account, model });
    let silent = false;
    let old = false;
    for (const [a, b] of s.rows?.ranges ?? []) {
      for (const r of ends.all(chat.id, a, b) as Row[]) {
        if (r.tokens === null) silent = true;
        if (r.account) add(String(r.account), String(r.model));
        else old = true;
      }
      await this.pace.rest();
    }
    if (old || !on.size) for (const at of [s.at, new Date(Date.parse(s.at) + (s.ms ?? 0)).toISOString()]) {
      const account = await this.accountAt(chat, at);
      if (![...on.values()].some((x) => x.account === account)) add(account, null);
    }
    return { ranOn: [...on.values()], silent };
  }

  private async merges(): Promise<Merge[]> {
    const { of } = this.ask;
    const out: Merge[] = [];
    for (const task of this.deps.tasks) {
      if ('taskId' in of ? task.id !== of.taskId : 'projectId' in of && task.projectId !== of.projectId) continue;
      if (this.projectApart(task.projectId)) continue;
      const near = (at: IsoTime) => !!task.merged && Math.abs(Date.parse(task.merged.at) - Date.parse(at)) < 2_000;
      const told = task.log.flatMap((l) => {
        const [, branch, into] = MERGED.exec(l.text) ?? [];
        return branch && into ? [{ at: l.at, task, branch, into, head: near(l.at) ? task.merged!.head : null }] : [];
      });
      if (task.merged && !told.some((x) => near(x.at))) told.push({ at: task.merged.at, task, branch: task.branch ?? '', into: task.baseBranch, head: task.merged.head });
      const inSpan = told.filter((x) => this.inSpan(x.at));
      if (!inSpan.length) continue;
      if (await this.taskClosed(task)) this.left.merges += inSpan.length;
      else out.push(...inSpan);
    }
    return out;
  }
}

/* ---------- names ---------- */

const plainWords = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ı/g, 'i').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Was this name made of the words of that order? The window, the finder of outside chats and git's branches all take the
// beginning of a line of it, or of what stands behind a path.
export function madeOf(name: string, order: string): boolean {
  const words = plainWords(plainName(name).replace(/ \(\d+\)$/, ''));
  if (!words) return true;
  const text = order.slice(0, FIRST_CHARS);
  return text.split('\n').some((l) => plainWords(l).startsWith(words)) || ((words.includes(' ') || words.length >= 12) && plainWords(text).includes(words));
}
const FIRST_CHARS = 4_000; // of an order: more than a name is made of
const FIRST_ORDERS = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// What chats, tasks, branches and folders are called in the record. `label`: the app's words in place of a name that has to
// stay out, as it was made of an order, or by a chat that is left out.
interface Called {
  name: string;
  label: boolean;
}
class Names {
  private readonly known = new Map<string, Called>();
  private readonly taken = new Set<string>();
  private readonly orders = new Map<Id, string[]>();

  constructor(
    private readonly deps: RecordDeps,
    private readonly all: Collector,
    private readonly texts: boolean,
    private readonly pace: Pace,
  ) {}

  private async once(key: string, name: string, out: () => boolean | Promise<boolean>, what: () => string, vendor = ''): Promise<Called> {
    let c = this.known.get(key);
    if (c) return c;
    c = { name, label: false };
    if (await out()) {
      let label = what();
      if (vendor && this.taken.has(label)) label = label.replace(/^A /, `A ${vendor} `);
      for (let n = 2, first = label; this.taken.has(label); n++) label = `${first} (${n})`;
      this.taken.add(label);
      c = { name: label, label: true };
    }
    this.known.set(key, c);
    await this.pace.rest();
    return c;
  }

  chat(c: Chat): Promise<Called> {
    const vendor = this.deps.accounts.find((a) => a.id === c.accountId)?.provider ?? '';
    return this.once(`c:${c.id}`, c.name, async () => (await this.all.everApart(c)) || (!this.texts && this.byWords(c)), () => `A chat of ${dated(c.createdAt)}`, vendor.replace(/^./, (x) => x.toUpperCase()));
  }
  task(t: Task): Promise<Called> {
    return this.once(`t:${t.id}`, t.name, async () => (await this.all.taskClosed(t)) || (!this.texts && this.wordsOfTask(t)), () => `A branch of ${dated(t.createdAt)}`);
  }
  // The app names the project of a chat outside after its folder, and some folders are named after an order.
  project(p: Project): Promise<Called> {
    const mine = () => this.deps.chats.filter((c) => c.projectId === p.id);
    return this.once(`p:${p.id}`, p.name, () => !this.texts && (!!p.found || p.id.startsWith('found-')) && mine().some((c) => this.firstOrders(c).some((o) => madeOf(p.name, o))), () => 'A folder');
  }
  // Null: it is the branch of a task that does not say its name.
  async branch(name: string | null): Promise<string | null> {
    const t = name && this.deps.tasks.find((x) => x.branch === name);
    return t && (await this.task(t)).label ? null : name;
  }

  private byWords(c: Chat): boolean {
    const first = this.deps.store.db.prepare('SELECT at FROM transcript WHERE chat_id = ? ORDER BY seq LIMIT 1').get(c.id) as Row | undefined;
    const fromOutside = !!c.found || !!c.outside?.length || !!c.importedFrom || (!!first && String(first.at) < c.createdAt);
    if (fromOutside && this.deps.store.setting(TITLED + c.id) !== c.name) return true; // also where nobody knows
    // One that a chat opened was named by that chat, in its words for what the user wants.
    const opened = !!c.openReason || !!this.deps.store.db.prepare("SELECT 1 FROM messages WHERE to_id = ? AND kind = 'open_chat' LIMIT 1").get(c.id);
    return opened || this.firstOrders(c).some((o) => madeOf(c.name, o));
  }
  private wordsOfTask(t: Task): boolean {
    if (t.suggestedBy) return true; // a chat named it
    const orders = this.deps.chats.filter((c) => c.taskId === t.id).flatMap((c) => this.firstOrders(c));
    return !orders.length || orders.some((o) => madeOf(t.name, o));
  }
  private firstOrders(c: Chat): string[] {
    let list = this.orders.get(c.id);
    if (!list) {
      const { db } = this.deps.store;
      const lines = db.prepare("SELECT substr(json_extract(item, '$.text'), 1, ?) AS text FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.type') = 'user_text' ORDER BY seq LIMIT ?");
      const sent = db.prepare("SELECT substr(json_extract(data, '$.text'), 1, ?) AS text FROM messages WHERE to_id = ? AND kind = 'user' ORDER BY seq LIMIT ?");
      list = [lines, sent].flatMap((q) => (q.all(FIRST_CHARS, c.id, FIRST_ORDERS) as Row[]).map((r) => String(r.text ?? '')));
      this.orders.set(c.id, list);
    }
    return list;
  }
}

/* ---------- the files ---------- */

const OWN = new Set(['fact', 'id', 'at', 'by', 'to', 'chat', 'order', 'partOf', 'account', 'project', 'task', 'createdAt', 'writtenAt', 'from', 'kind', 'state', 'status', 'provider', 'of', 'commit']); // of the lines: the app's own words and ids, never those of a chat
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const two = (n: number): string => String(n).padStart(2, '0');
const day = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const clock = (at: IsoTime | number): string => {
  const d = new Date(at);
  return `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const dated = (at: IsoTime): string => {
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${two(d.getHours())}:${two(d.getMinutes())}`;
};
function took(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
const STATES: Record<Order['state'] | Ended, string> = {
  done: 'done',
  failed: 'failed',
  stopped: 'not done: it was stopped, or the app did not see its end',
  working: 'still goes on',
  waiting: 'waits',
  queued: 'not read yet',
  delivered: 'delivered; what came of it is not known',
  background: 'went on in the background; its end is not known',
};
const tokensOf = (t: Order['tokens']): string => (t ? `${t.atLeast ? 'at least ' : ''}${t.input.toLocaleString('en')} tokens in, ${t.output.toLocaleString('en')} out` : 'tokens not reported');

// Two files that are written under another name, so that nobody takes the half of one for a record. done: they get their
// names, never those of files that are there already. drop: nothing stays.
async function create(folder: string, base: string) {
  const parts = ['md', 'jsonl'].map((end) => path.join(folder, `.${base}-${randomUUID().slice(0, 8)}.${end}.partial`)) as [string, string];
  const cannot = (err: NodeJS.ErrnoException) =>
    new Error(err.code === 'EACCES' || err.code === 'EPERM' ? `The app may not write into ${folder}. Choose another folder.` : `Could not write into ${folder}: ${err.message}`);
  const open: fs.FileHandle[] = [];
  const made: string[] = [];
  const drop = async () => {
    await Promise.allSettled(open.map((f) => f.close()));
    await Promise.allSettled(made.map((f) => fs.rm(f, { force: true })));
  };
  try {
    for (const f of parts) {
      open.push(await fs.open(f, 'wx', 0o600));
      made.push(f);
    }
  } catch (err) {
    await drop();
    throw cannot(err as NodeJS.ErrnoException);
  }
  const done = async (): Promise<string[]> => {
    for (const f of open.splice(0)) await f.close();
    for (let n = 1; ; n++) {
      const names = ['md', 'jsonl'].map((end) => path.join(folder, `${base}${n > 1 ? `-${n}` : ''}.${end}`));
      const ours: string[] = [];
      try {
        // An empty file of our own keeps the name, as a rename would go over a file of somebody else.
        for (const f of names) {
          await (await fs.open(f, 'wx', 0o600)).close();
          ours.push(f);
        }
        for (const [i, f] of names.entries()) await fs.rename(parts[i]!, f);
        return names;
      } catch (err) {
        for (const f of ours) await fs.rm(f, { force: true });
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw cannot(err as NodeJS.ErrnoException);
      }
    }
  };
  return { md: open[0]!, jsonl: open[1]!, done, drop };
}

const writing = new Map<Store, Promise<unknown>>();
// For the end of the app: `signal` stops the writing, and this waits until nothing of it is left.
export const recordEnds = async (store: Store): Promise<void> => void (await writing.get(store)?.catch(() => {}));

export async function writeRecord(deps: RecordDeps, ask: RecordAsk): Promise<RecordResult> {
  const pace = new Pace(deps.signal);
  const all = new Collector(deps, ask, pace);
  const there = ask.folder !== null && path.isAbsolute(ask.folder) && (await fs.stat(ask.folder).catch(() => null));
  if (ask.folder !== null && (!there || !there.isDirectory())) throw new Error('There is no such folder. Give its whole path.');
  const synced = ask.folder === null ? null : await syncedBy(ask.folder, deps.home);
  const apart = await all.apart();
  if (ask.folder === null || ask.look) return { files: [], orders: 0, apart, synced };
  if (writing.has(deps.store)) throw new Error('A record is being written already. Wait until it is done.');
  const work = (async () => {
    const got = await all.collect();
    return { files: await write(deps, ask, all, got, pace), orders: got.orders.length, apart, synced };
  })();
  writing.set(deps.store, work);
  try {
    return await work;
  } finally {
    writing.delete(deps.store);
  }
}

async function write(deps: RecordDeps, ask: RecordAsk, all: Collector, got: Collected, pace: Pace): Promise<string[]> {
  const { orders, opened, merges, loose } = got;
  const { left } = all;
  const by = <T extends { id: Id }>(list: readonly T[]) => new Map(list.map((x) => [x.id, x]));
  const [projects, tasks, accounts] = [by(deps.projects), by(deps.tasks), by(deps.accounts)];
  const task = 'taskId' in ask.of ? tasks.get(ask.of.taskId)! : null;
  const project = 'projectId' in ask.of ? projects.get(ask.of.projectId)! : task ? (projects.get(task.projectId) ?? null) : null;
  const now = deps.now();

  /* ----- what the lines below name ----- */

  const names = new Names(deps, all, ask.texts, pace);
  const chatsIn = new Set<Id>([...orders.flatMap((o) => [o.by, o.to]), ...opened.flatMap((o) => [o.by, o.chat])].filter((x) => x !== 'user' && x !== 'app'));
  const inIt = [...chatsIn].map((id) => all.chats.get(id)!);
  const tasksIn = new Set<Id>([...inIt.flatMap((c) => c.taskId ?? []), ...merges.map((m) => m.task.id), ...(task ? [task.id] : [])]);
  const projectsIn = new Set<Id>([...inIt.map((c) => c.projectId), ...[...tasksIn].flatMap((id) => tasks.get(id)?.projectId ?? []), ...(project ? [project.id] : [])]);
  const accountsIn = new Set<Id>([...inIt.flatMap((c) => usedAccount(c) ?? []), ...orders.flatMap((o) => o.ranOn.flatMap((r) => r.account ?? []))].filter((id) => !all.accountApart(id)));
  const called = new Map<Id, Called>();
  for (const c of inIt) called.set(c.id, await names.chat(c));
  for (const id of tasksIn) if (tasks.has(id)) called.set(id, await names.task(tasks.get(id)!));
  for (const id of projectsIn) if (projects.has(id)) called.set(id, await names.project(projects.get(id)!));
  const nameOf = (id: Id, none: string) => called.get(id)?.name ?? none;

  const somethingLeft = left.account.size + left.project.size + left.task.size + left.unknown.size > 0;
  // What the app wrote to a chat can name one that is left out.
  const mayName = (o: Order) => !somethingLeft || o.by !== 'app';
  // Nor may a text say the names of what is left out: a path holds the name of a task, a chat that of another one.
  const secrets = ownSecrets();
  const unsaid = leaveOut(ask.texts && somethingLeft ? [
    ...[...left.account].map((id) => accounts.get(id)?.name),
    ...[...left.project].map((id) => projects.get(id)?.name),
    ...[...left.task].flatMap((id) => [tasks.get(id)?.name, tasks.get(id)?.branch, slug(tasks.get(id)?.name ?? '')]),
    ...deps.chats.filter((c) => left.account.has(c.accountId) || left.account.has(usedAccount(c) ?? '') || left.project.has(c.projectId) || called.get(c.id)?.label).map((c) => c.name),
  ].filter((x): x is string => !!x && x.length >= 4) : []);
  let long = new Map<string, string>(); // what one order says goes into both files
  const clean = (text: string): string => {
    const had = long.get(text);
    if (had !== undefined) return had;
    const out = hide(unsaid(text), secrets);
    if (text.length > 500) long.set(text, out);
    return out;
  };

  const span = `${ask.from ? day(new Date(ask.from)) : 'start'}-to-${day(new Date(ask.to ? Date.parse(ask.to) - 1 : now))}`;
  const of = task ?? project;
  const { md, jsonl, done, drop } = await create(ask.folder!, `record-${slug(of ? clean(nameOf(of.id, 'a project')) : 'everything')}-${span}`);
  try {
    const out = { md: '', jsonl: '' };
    const flush = async (least = WRITE_CHARS) => {
      if (out.md.length > least) await md.appendFile(out.md), (out.md = '');
      if (out.jsonl.length > least) await jsonl.appendFile(out.jsonl), (out.jsonl = '');
      await pace.rest();
    };
    const fact = (f: { fact: string } & Record<string, unknown>) => void (out.jsonl += `${JSON.stringify(f, (k, v: unknown) => (typeof v === 'string' && !OWN.has(k) ? clean(v) : v))}\n`);
    const say = (line = '') => void (out.md += `${line}\n`);
    // A name or a line in Markdown, as plain text.
    const plain = (text: string) => clean(text).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>#|~&]/g, '\\$&');
    const code = (text: string) => `\`${clean(text).replace(/\s+/g, ' ').trim().replaceAll('`', "'")}\``;
    const block = (text: string) => {
      const safe = clean(text);
      const fence = '`'.repeat(Math.max(3, ...[...safe.matchAll(/`+/g)].map((x) => x[0].length + 1)));
      say(`${fence}text\n${safe}\n${fence}\n`);
    };
    const accountName = (id: Id | null) => (id ? plain(accounts.get(id)?.name ?? 'an account that is gone') : 'account not known');
    const who = (id: Id) => (id === 'user' ? 'the user' : id === 'app' ? 'the app' : `**${plain(nameOf(id, 'a chat that is gone'))}**`);

    /* ----- the head ----- */

    const [accountsLeft, projectsLeft, ordersLeft, tasksLeft] = [left.account.size, left.project.size, left.unknown.size, left.task.size];
    fact({
      fact: 'record',
      version: RECORD_VERSION,
      writtenAt: new Date(now).toISOString(),
      of: task ? 'task' : project ? 'project' : 'everything',
      id: task?.id ?? project?.id ?? null,
      from: ask.from,
      to: ask.to,
      texts: ask.texts,
      leftOut: { accounts: accountsLeft, projects: projectsLeft, orders: ordersLeft, tasks: tasksLeft, merges: left.merges },
    });
    say(`# Record of work: ${task ? `branch ${plain(nameOf(task.id, ''))}` : project ? `project ${plain(nameOf(project.id, ''))}` : 'everything'}`);
    say(`\nOrders given ${ask.from ? `from ${clock(ask.from)}` : 'from the start'} to ${clock(ask.to ?? now)}. Written ${clock(now)} by Flockwork. All times are ${Intl.DateTimeFormat().resolvedOptions().timeZone}.\n`);
    if (somethingLeft) {
      const what = [accountsLeft && `${plural(accountsLeft, 'account')} kept separate`, projectsLeft && plural(projectsLeft, 'project that was removed from the app', 'projects that were removed from the app')].filter(Boolean).join(' and ');
      say(`**Something is left out.**${what ? ` It is of ${what}: what they had a part in is not here and not counted.` : ''}`);
      if (ordersLeft) say(`\n${plural(ordersLeft, 'order')} left out: ${ordersLeft === 1 ? 'its' : 'their'} account is not known, and it may be one that is kept separate.`);
      if (tasksLeft) say(`\n${plural(tasksLeft, 'branch', 'branches')} without ${tasksLeft === 1 ? 'its name and its name in git' : 'their names and their names in git'}${left.merges ? `, and ${plural(left.merges, 'merge')} left out` : ''}: such an account had a part in ${tasksLeft === 1 ? 'it' : 'them'}, or may have had.`);
      say();
    }
    say(ask.texts ? 'With the texts: messages, answers, commands and file paths. What looks like a password, a key or the value of an environment variable is taken out.\n' : 'Without texts: only names, times, counts and tokens. A name that was made of the words of an order is not here either.\n');

    const titled = (id: Id) => ({ name: nameOf(id, ''), named: !called.get(id)?.label });
    for (const id of accountsIn) {
      const a = accounts.get(id);
      if (a) fact({ fact: 'account', id, name: a.name, provider: a.provider });
    }
    for (const id of projectsIn) {
      const p = projects.get(id);
      if (p) fact({ fact: 'project', id, ...titled(id), removed: !!p.removedAt, ...(ask.texts ? { path: p.repoPath } : {}) });
    }
    for (const id of tasksIn) {
      const t = tasks.get(id);
      if (t) fact({ fact: 'task', id, ...titled(id), project: t.projectId, status: t.status, branch: await names.branch(t.branch), base: await names.branch(t.baseBranch), createdAt: t.createdAt });
    }
    for (const c of inIt) {
      fact({ fact: 'chat', id: c.id, ...titled(c.id), account: usedAccount(c), project: c.projectId, task: c.taskId, modelNow: c.model || null, outside: !!c.found, removed: !!c.removedAt });
      await flush();
    }

    /* ----- in all ----- */

    const sum = { input: 0, output: 0 };
    const none = orders.filter((o) => !o.tokens && o.state !== 'queued').length;
    const least = orders.some((o) => o.tokens?.atLeast) || none > 0 || ordersLeft > 0;
    const perAccount = new Map<string, { orders: number; input: number; output: number; none: number; atLeast: boolean }>();
    for (const o of orders) {
      const key = o.ranOn.map((r) => accountName(r.account)).filter((x, i, l) => l.indexOf(x) === i).join(', then ');
      const a = perAccount.get(key) ?? { orders: 0, input: 0, output: 0, none: 0, atLeast: false };
      perAccount.set(key, a);
      a.orders++;
      a.atLeast ||= !!o.tokens?.atLeast;
      if (!o.tokens) a.none += o.state === 'queued' ? 0 : 1;
      for (const k of ['input', 'output'] as const) {
        a[k] += o.tokens?.[k] ?? 0;
        sum[k] += o.tokens?.[k] ?? 0;
      }
    }
    const n = (x: number) => x.toLocaleString('en');
    say('## In all\n');
    if (!orders.length) say('No order was given in this time.\n');
    else {
      const byUser = orders.filter((o) => o.by === 'user').length;
      say(`${plural(orders.length, 'order')}: ${n(byUser)} by the user, ${n(orders.length - byUser)} by chats${orders.some((o) => o.by === 'app') ? ' and the app' : ''}. ${sum.input + sum.output ? tokensOf({ ...sum, atLeast: least }) : 'Tokens not reported'}${none && sum.input + sum.output ? `; ${plural(none, 'order')} did not report any` : ''}.\n`);
      say('| Account | Orders | Tokens in | Tokens out | Orders without a report |\n|---|---:|---:|---:|---:|');
      for (const [name, a] of perAccount) {
        const told = (x: number) => (a.none === a.orders ? 'not reported' : `${a.atLeast ? 'at least ' : ''}${n(x)}`);
        say(`| ${name} | ${n(a.orders)} | ${told(a.input)} | ${told(a.output)} | ${n(a.none)} |`);
      }
      say();
    }
    if (loose) say(`For ${plural(loose, 'turn')} the app does not know the order: ${loose === 1 ? 'it is' : 'they are'} not counted.\n`);

    /* ----- each task, in order of time ----- */

    const at = new Map(orders.map((o) => [o.id, o]));
    type Entry = { at: IsoTime; order?: Order; opened?: Opened; merge?: Merge };
    const groups = new Map<string, { task: Task | null; project: Id; entries: Entry[] }>();
    const put = (t: Task | null, projectId: Id, entry: Entry) => {
      const key = t?.id ?? `p:${projectId}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { task: t, project: projectId, entries: [] }));
      g.entries.push(entry);
    };
    // Where the chat that got it works, or, when that is outside of what was asked for, the one that gave it.
    const home = (to: Id, from: Id) => [to, from].map((id) => all.chats.get(id)).find((c) => c && all.inScope(c))!;
    for (const [to, from, e] of [...orders.map((o) => [o.to, o.by, { at: o.at, order: o }] as const), ...opened.map((o) => [o.chat, o.by, { at: o.at, opened: o }] as const)]) {
      const c = home(to, from);
      put((c.taskId && tasks.get(c.taskId)) || null, c.projectId, e);
    }
    for (const m of merges) put(m.task, m.task.projectId, { at: m.at, merge: m });
    for (const g of groups.values()) g.entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (const g of [...groups.values()].sort((a, b) => (a.entries[0]!.at < b.entries[0]!.at ? -1 : 1))) {
      const p = plain(nameOf(g.project, 'a project that is gone'));
      const [branch, base] = [await names.branch(g.task?.branch ?? null), await names.branch(g.task?.baseBranch ?? null)];
      say(g.task ? `## ${called.get(g.task.id)?.label ? '' : 'Branch '}${plain(nameOf(g.task.id, ''))}, in ${p}\n\nNow ${g.task.status}${branch ? `, in git ${plain(branch)}${base ? ` from ${plain(base)}` : ''}` : ''}.\n` : `## Without a branch, in ${p}\n`);
      for (const e of g.entries) {
        if (e.merge) {
          const { task: t, head } = e.merge;
          const [branch, into] = [await names.branch(e.merge.branch), await names.branch(e.merge.into)];
          fact({ fact: 'merge', at: e.at, task: t.id, branch, into, commit: head });
          say(`### ${clock(e.at)} · ${branch ? plain(branch) : 'its branch'} was merged into ${into ? plain(into) : 'another branch'}\n${head ? `\nUp to commit ${plain(head)}.\n` : ''}`);
        } else if (e.opened) {
          const { by: from, chat, why } = e.opened;
          const said = ask.texts && why ? why : null;
          fact({ fact: 'opened', at: e.at, by: from, chat, ...(said ? { why: said } : {}) });
          say(`### ${clock(e.at)} · ${who(from)} opened ${who(chat)}\n${said ? `\nWhy: ${plain(said)}\n` : ''}`);
        } else await one(e.order!);
        await flush();
      }
    }

    async function one(o: Order): Promise<void> {
      const text = ask.texts && mayName(o);
      const full = text && o.rows ? await pace.run(trailDetail(all.source, o.rows)) : null;
      long = new Map();
      const said = text ? { text: uncut(full?.order?.text ?? o.text), answer: full?.answer ? uncut(full.answer) : null } : null;
      for (const x of [said?.text, said?.answer]) {
        if (x) clean(x);
        await pace.rest();
      }
      const notes = ask.texts && !somethingLeft ? o.notes : o.notes.filter((x) => !o.theirs.includes(x));
      fact({
        fact: 'order',
        id: o.id,
        kind: o.kind,
        at: o.at,
        by: o.by,
        to: o.to,
        partOf: o.for && at.has(o.for) ? o.for : null,
        probably: o.probably,
        state: o.state,
        ms: o.ms,
        tokens: o.tokens,
        ranOn: o.ranOn,
        fromSessionFile: o.fromFile,
        whole: !o.more,
        ...(notes.length ? { notes } : {}),
        ...said,
      });
      for (const a of o.agents) fact({ fact: 'agent', order: o.id, kind: a.kind, state: a.state, ms: a.ms, ...(text ? { name: a.name } : {}) });
      for (const f of o.files) fact({ fact: 'file', order: o.id, edits: f.edits, added: f.added, removed: f.removed, ...(text ? { path: f.path } : {}) });
      for (const c of o.commands) fact({ fact: 'command', order: o.id, runs: c.runs, state: c.state, ...(text ? { command: c.command } : {}) });
      for (const c of o.git) fact({ fact: 'git', order: o.id, does: c.does, runs: c.runs, state: c.state, ...(text ? { command: c.command } : {}) });

      const does = { order: 'gave an order to', ask: 'asked', tell: 'told', command: `${o.probably ? 'probably ' : ''}ran, with a command,` }[o.kind];
      say(`### ${clock(o.at)} · ${who(o.by)} ${does} ${who(o.to)}\n`);
      const up = o.for ? at.get(o.for) : undefined;
      if (up) say(`- For the order of ${clock(up.at)}: ${who(up.by)} to ${who(up.to)}`);
      say(`- On ${o.ranOn.map((r) => `${accountName(r.account)}, ${r.model ? plain(r.model) : 'model not recorded'}`).join('; then on ')}`);
      say(`- Result: ${STATES[o.state]}. ${o.ms === null ? 'Time not known' : took(o.ms)}, ${tokensOf(o.tokens)}`);
      const failed = (list: readonly { state: Ended }[]) => {
        const bad = list.filter((x) => x.state === 'failed').length;
        const on = list.filter((x) => x.state === 'background').length;
        const parts = [bad && `${n(bad)} failed`, on && `${n(on)} went on in the background; ${on === 1 ? 'its' : 'their'} end is not known`].filter(Boolean);
        return parts.length ? ` (${parts.join(', ')})` : '';
      };
      const lines = (k: 'added' | 'removed') => o.files.reduce((s, f) => s + (f[k] ?? 0), 0);
      const runs = (list: readonly { runs: number }[]) => list.reduce((s, c) => s + c.runs, 0);
      const git = [...new Set(o.git.flatMap((c) => c.does))].join(', ');
      const did = [
        o.agents.length && `${plural(o.agents.length, 'agent')}${failed(o.agents)}`,
        o.files.length && `${plural(o.files.length, 'file')} changed${lines('added') + lines('removed') ? ` (+${n(lines('added'))} −${n(lines('removed'))} lines)` : ''}`,
        o.commands.length && `${plural(runs(o.commands), 'command')} run${failed(o.commands)}`,
        o.git.length && `${plural(runs(o.git), 'git command')}${git ? `: ${git}` : ''}${failed(o.git)}`,
      ].filter(Boolean);
      if (did.length) say(`- Did: ${did.join('; ')}`);
      if (text) {
        for (const a of o.agents) say(`- Agent ${plain(a.name || a.kind || 'without a name')}: ${STATES[a.state]}`);
        for (const f of o.files) say(`- Changed ${code(f.path)}`);
        for (const c of [...o.commands, ...o.git]) say(`- Ran ${code(c.command)}${c.runs > 1 ? `, ${n(c.runs)} times` : ''}${['failed', 'background'].includes(c.state) ? `, ${STATES[c.state]}` : ''}`);
      }
      if (o.fromFile) say('- Read from the session file of a chat that ran outside the app');
      if (o.more) say('- Not all of it is here: it is too long');
      for (const x of notes) say(`- ${plain(x)}`);
      say();
      if (said?.text) say('Order:\n'), block(said.text);
      if (said?.answer) say('Answer:\n'), block(said.answer);
    }

    // The last line: a file without it is not whole.
    fact({ fact: 'end', orders: orders.length, tokens: orders.some((o) => o.tokens) ? { ...sum, atLeast: least } : null, ordersWithoutTokens: none, turnsWithoutOrder: loose });
    say(`*End of the record: ${plural(orders.length, 'order')}.*`);
    await flush(0);
    return await done();
  } catch (err) {
    await drop();
    throw err;
  }
}
