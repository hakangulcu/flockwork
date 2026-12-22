// A record of the work: who gave which work to whom, when, on which account, and what came of it. Two files in a folder that
// the user chose: one to read (Markdown), one for programs (a JSON fact on each line, docs/record.md). All of it is read from
// the trails of the orders (trail.ts), so both say the same as "What happened". No model call, and nothing leaves the Mac.
// - What an account that is kept separate or a removed project had a part in is left out unless it is chosen by name; the
//   files say that, not whose it was. An order needs both ends: who gave it, and who got it.
// - Words, commands and paths come in only with `texts`. Tokens, keys and environment values never do.
// - It is made in short stretches, as a trail is: the engine serves the chats in between.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import { withoutSecrets } from '../shared/clean.js';
import type { Chat, Id, IsoTime, Project, RecordApart, RecordResult, Task, Trail, TrailOf, TrailRows, TrailState, TrailStep, WindowCommandBody } from '../shared/protocol.js';
import { slug } from '../shared/slug.js';
import { buildTrail, trailDetail } from '../shared/trail.js';
import type { Store } from './store.js';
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
}
export type RecordAsk = Omit<Extract<WindowCommandBody, { type: 'write_record' }>, 'type'>;

type Row = Record<string, unknown>;

/* ---------- without secrets ---------- */

const hidden = '[secret]';
// Random letters and digits change their kind all the time; the words of a long name do not.
const random = (s: string, least = 0.42): boolean => {
  if (!/[a-z]/.test(s) || !/[A-Z]/.test(s) || !/\d/.test(s)) return false;
  const kind = (c: string) => (/\d/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : /[A-Z]/.test(c) ? 2 : 3);
  let turns = 0;
  for (let i = 1; i < s.length; i++) if (kind(s[i]!) !== kind(s[i - 1]!)) turns++;
  return turns / s.length > least;
};
// The values of this process's own environment that are named like a secret: a chat may have printed one.
const ownSecrets = (): string[] => Object.entries(process.env).flatMap(([k, v]) => (v && v.length >= 8 && /key|token|secret|passw|credential|auth/i.test(k) && !/^[/~]/.test(v) ? [v] : []));

export function hide(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const v of known) out = out.replaceAll(v, hidden);
  out = out
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, hidden)
    .replace(/(\bexport\s+\w+=)("[^"]*"|'[^']*'|[^\s"']+)/g, '$1[value]')
    .replace(/(--?(?:api-?key|token|password|passwd|secret|auth)[ =]+)("[^"]*"|'[^']*'|[^\s"']+)/gi, `$1${hidden}`)
    .replace(/(\bpass(?:word|phrase|wd)?\s+is\s+)\S+/gi, `$1${hidden}`);
  return withoutSecrets(out)
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{12,}|\b(?:glpat-|npm_|hf_|[sr]k_(?:live|test)_|SG\.)[\w.-]{8,}/g, hidden)
    .replace(/(?<![\w/+.-])[A-Za-z0-9/+]{40}(?![\w/+.-])/g, (s) => (random(s, 0.37) ? hidden : s)) // AWS
    .replace(/[A-Za-z0-9_+-]{24,}/g, (s) => (random(s) ? hidden : s));
}

// Of a text that was cut, the last word can be the beginning of a key, which nobody would know as one.
const uncut = (text: string): string => text.replace(/\S+(?=…(?:\s|$))/g, '').replace(/\S+(?=\n… cut here$)/, '');

/* ---------- what is in it ---------- */

interface Order {
  id: string;
  kind: 'order' | 'ask' | 'tell' | 'command'; // command: a command of a chat started or went on with the other one
  at: IsoTime;
  by: Id; // a chat, 'user' or 'app'
  to: Id;
  for: string | null; // the order it was a part of
  state: TrailState;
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
  commands: { command: string; runs: number; state: TrailState }[];
  git: { does: string[]; command: string; runs: number; state: TrailState }[];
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
  left: Record<RecordApart['what'], Set<Id>>;
}

const KINDS: Partial<Record<TrailStep['kind'], Order['kind']>> = { order: 'order', ask: 'ask', tell: 'tell', started: 'command' };
const MERGED = /^(\S+) was merged into (.+)\.$/; // as the task's log has it
const GIT = /\bgit\b[^|;&\n]*?\s(commit|merge|push|rebase|cherry-pick|revert|am)(?![-\w])|\bgh pr (create|merge)\b/g;

// Work in stretches of SLICE_MS.
class Pace {
  private since = performance.now();
  async rest(): Promise<void> {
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
  private readonly moves = new Map<Id, IsoTime[]>();
  readonly left: Collected['left'] = { account: new Set(), project: new Set() };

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
    this.source = sourceOf(deps.store, (id) => this.chats.get(id));
  }

  inScope(c: Chat): boolean {
    const { of } = this.ask;
    return 'taskId' in of ? c.taskId === of.taskId : 'projectId' in of ? c.projectId === of.projectId : true;
  }
  private inSpan = (at: IsoTime): boolean => (!this.ask.from || at >= this.ask.from) && (!this.ask.to || at < this.ask.to);
  private accountApart = (id: Id): boolean => this.deps.separate(id) && !this.chosen.has(id);
  private projectApart = (id: Id): boolean => !!(this.projects.get(id)?.removedAt ?? !this.projects.has(id)) && !this.chosen.has(id);

  apart(): RecordApart[] {
    const mine = this.deps.chats.filter((c) => this.inScope(c));
    const [accounts, projects] = [new Set(mine.map((c) => c.accountId)), new Set(mine.map((c) => c.projectId))];
    return [
      ...this.deps.accounts.filter((a) => accounts.has(a.id) && this.deps.separate(a.id)).map((a) => ({ id: a.id, name: a.name, what: 'account' as const })),
      ...('all' in this.ask.of ? this.deps.projects.filter((p) => p.removedAt && projects.has(p.id)).map((p) => ({ id: p.id, name: p.name, what: 'project' as const })) : []),
    ];
  }

  // May this chat be named? Notes what is left out when not.
  private allowed(c: Chat): boolean {
    if (this.accountApart(c.accountId)) this.left.account.add(c.accountId);
    else if (this.projectApart(c.projectId)) this.left.project.add(c.projectId);
    else return true;
    return false;
  }
  // Both ends of an order or of an opened chat, and one of them in what the record is of.
  private ends(by: Id, to: Id): boolean {
    const ends = [by, to].filter((x) => x !== 'user' && x !== 'app').map((x) => this.chats.get(x));
    if (ends.some((c) => !c)) return false; // the app dropped its copy
    return ends.some((c) => this.inScope(c!)) && ends.every((c) => this.allowed(c!));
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
    return { orders: [...this.orders.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), opened: [...this.opened.values()], merges: this.merges(), loose, left: this.left };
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
        if (s.kind === 'opened') this.open(s);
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
    if (!this.inSpan(at) || !this.ends(s.by, s.chatId)) return null;
    const chat = this.chats.get(s.chatId)!;
    const { ranOn, silent } = await this.ran(chat, s);
    // It worked on an account then that is kept separate now, or on one that is not known any more and may be.
    for (const r of ranOn) {
      if (r.account ? !this.accountApart(r.account) : !this.deps.accounts.some((a) => this.accountApart(a.id))) continue;
      if (r.account) this.left.account.add(r.account);
      return null;
    }
    return {
      id: s.id,
      kind,
      at,
      by: s.by,
      to: s.chatId,
      for: up,
      state: s.state,
      ms: s.ms,
      tokens: s.tokens ? { ...s.tokens, atLeast: silent || !!s.fromFile } : null,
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
    if (s.kind === 'agent') o.agents.push({ kind: s.agentKind ?? '', name: (s.name ?? '').replace(/^(.{70,}\s)\S*$/, '$1…'), state: s.state, ms: s.ms });
    else if (s.kind === 'file' && s.tags?.includes('change')) o.files.push({ path: s.text, edits: runs, added: s.lines?.added ?? null, removed: s.lines?.removed ?? null });
    else if (s.kind === 'command' && s.by !== 'user') o.commands.push({ command: uncut(s.text), runs, state: s.state });
    else if (s.kind === 'commit') o.git.push({ does: [...new Set([...s.text.matchAll(GIT)].map((x) => x[1] ?? `pr ${x[2]}`))], command: uncut(s.text), runs, state: s.state });
  }

  private open(s: TrailStep): void {
    if (this.inSpan(s.at) && !this.opened.has(s.id) && this.ends(s.by, s.chatId)) this.opened.set(s.id, { at: s.at, by: s.by, chat: s.chatId, why: s.why ?? null });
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

  // The chat knows only its last move; its lines know when the others were.
  private async accountAt(chat: Chat, at: IsoTime): Promise<Id | null> {
    if (!chat.moved) return chat.accountId;
    let moves = this.moves.get(chat.id);
    if (!moves) {
      moves = [];
      const notes = this.deps.store.db.prepare(`SELECT at FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND item LIKE '{"type":"note","text":"Moved from %'`);
      const last = this.deps.store.lastSeq(chat.id);
      for (let from = 1; from <= last; from += NOTES) {
        moves.push(...(notes.all(chat.id, from, from + NOTES - 1) as Row[]).map((r) => String(r.at)));
        await this.pace.rest();
      }
      if (moves.at(-1) !== chat.moved.at && !(moves.at(-1)! >= chat.moved.at)) moves.push(chat.moved.at);
      this.moves.set(chat.id, moves);
    }
    if (at >= moves.at(-1)!) return chat.accountId;
    return moves.length < 2 || at >= moves.at(-2)! ? chat.moved.fromAccountId : null;
  }

  private merges(): Merge[] {
    const { of } = this.ask;
    const out: Merge[] = [];
    for (const task of this.deps.tasks) {
      if ('taskId' in of ? task.id !== of.taskId : 'projectId' in of && task.projectId !== of.projectId) continue;
      if (this.projectApart(task.projectId)) continue;
      const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
      if (coder && !this.allowed(coder)) continue;
      const near = (at: IsoTime) => !!task.merged && Math.abs(Date.parse(task.merged.at) - Date.parse(at)) < 2_000;
      const told = task.log.flatMap((l) => {
        const [, branch, into] = MERGED.exec(l.text) ?? [];
        return branch && into ? [{ at: l.at, task, branch, into, head: near(l.at) ? task.merged!.head : null }] : [];
      });
      if (task.merged && !told.some((x) => near(x.at))) told.push({ at: task.merged.at, task, branch: task.branch ?? '', into: task.baseBranch, head: task.merged.head });
      out.push(...told.filter((x) => this.inSpan(x.at)));
    }
    return out;
  }
}

/* ---------- the files ---------- */

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const two = (n: number): string => String(n).padStart(2, '0');
const day = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const clock = (at: IsoTime | number): string => {
  const d = new Date(at);
  return `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
function took(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
const STATES: Record<TrailState, string> = {
  done: 'done',
  failed: 'failed',
  stopped: 'not done: it was stopped, or the app did not see its end',
  working: 'still goes on',
  waiting: 'waits',
  queued: 'not read yet',
};
const tokensOf = (t: Order['tokens']): string => (t ? `${t.atLeast ? 'at least ' : ''}${t.input.toLocaleString('en')} tokens in, ${t.output.toLocaleString('en')} out` : 'tokens not reported');

// Two new files, never one that is there already.
async function create(folder: string, base: string): Promise<{ files: [string, string]; md: fs.FileHandle; jsonl: fs.FileHandle }> {
  const open = async (file: string) =>
    fs.open(file, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EEXIST') return null;
      throw new Error(err.code === 'EACCES' || err.code === 'EPERM' ? `The app may not write into ${folder}. Choose another folder.` : `Could not write into ${folder}: ${err.message}`);
    });
  for (let n = 1; ; n++) {
    const files = ['md', 'jsonl'].map((end) => path.join(folder, `${base}${n > 1 ? `-${n}` : ''}.${end}`)) as [string, string];
    const md = await open(files[0]);
    if (!md) continue;
    const jsonl = await open(files[1]).catch(async (err: unknown) => {
      await md.close();
      await fs.rm(files[0]);
      throw err;
    });
    if (jsonl) return { files, md, jsonl };
    await md.close();
    await fs.rm(files[0]);
  }
}

const writing = new WeakSet<Store>();

export async function writeRecord(deps: RecordDeps, ask: RecordAsk): Promise<RecordResult> {
  const pace = new Pace();
  const all = new Collector(deps, ask, pace);
  const apart = all.apart();
  if (ask.folder === null) return { files: [], orders: 0, apart };
  const there = path.isAbsolute(ask.folder) && (await fs.stat(ask.folder).catch(() => null));
  if (!there || !there.isDirectory()) throw new Error('There is no such folder. Give its whole path.');
  if (writing.has(deps.store)) throw new Error('A record is being written already. Wait until it is done.');
  writing.add(deps.store);
  try {
    const got = await all.collect();
    const files = await write(deps, ask, all, got, pace);
    return { files, orders: got.orders.length, apart };
  } finally {
    writing.delete(deps.store);
  }
}

async function write(deps: RecordDeps, ask: RecordAsk, all: Collector, got: Collected, pace: Pace): Promise<string[]> {
  const { orders, opened, merges, left, loose } = got;
  const known = ownSecrets();
  const clean = (text: string) => hide(text, known);
  const by = <T extends { id: Id }>(list: readonly T[]) => new Map(list.map((x) => [x.id, x]));
  const [projects, tasks, accounts] = [by(deps.projects), by(deps.tasks), by(deps.accounts)];
  const task = 'taskId' in ask.of ? tasks.get(ask.of.taskId)! : null;
  const project = 'projectId' in ask.of ? projects.get(ask.of.projectId)! : task ? (projects.get(task.projectId) ?? null) : null;
  const now = deps.now();
  const somethingLeft = left.account.size + left.project.size > 0;
  // What the app wrote to a chat can name one that is left out.
  const mayName = (o: Order) => !somethingLeft || o.by !== 'app';

  const span = `${ask.from ? day(new Date(ask.from)) : 'start'}-to-${day(new Date(ask.to ? Date.parse(ask.to) - 1 : now))}`;
  const { files, md, jsonl } = await create(ask.folder!, `record-${slug(clean((task ?? project)?.name ?? 'everything'))}-${span}`);
  try {
    const out = { md: '', jsonl: '' };
    const flush = async (least = WRITE_CHARS) => {
      if (out.md.length > least) await md.appendFile(out.md), (out.md = '');
      if (out.jsonl.length > least) await jsonl.appendFile(out.jsonl), (out.jsonl = '');
      await pace.rest();
    };
    const fact = (f: { fact: string } & Record<string, unknown>) => void (out.jsonl += `${JSON.stringify(f, (_k, v: unknown) => (typeof v === 'string' ? clean(v) : v))}\n`);
    const say = (line = '') => void (out.md += `${line}\n`);
    // A name or a line in Markdown, as plain text.
    const plain = (text: string) => clean(text).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>#|~&]/g, '\\$&');
    const code = (text: string) => `\`${clean(text).replace(/\s+/g, ' ').trim().replaceAll('`', "'")}\``;
    const block = (text: string) => {
      const safe = clean(text);
      const fence = '`'.repeat(Math.max(3, ...[...safe.matchAll(/`+/g)].map((x) => x[0].length + 1)));
      say(`${fence}text\n${safe}\n${fence}\n`);
    };
    const accountName = (id: Id | null) => (id ? plain(accounts.get(id)?.name ?? 'an account that is gone') : 'an account that is not known any more');
    const who = (id: Id) => (id === 'user' ? 'the user' : id === 'app' ? 'the app' : `**${plain(all.chats.get(id)?.name ?? 'a chat that is gone')}**`);

    /* ----- the head, and what the lines below name ----- */

    const accountsLeft = left.account.size;
    const projectsLeft = left.project.size;
    fact({
      fact: 'record',
      version: RECORD_VERSION,
      writtenAt: new Date(now).toISOString(),
      of: task ? 'task' : project ? 'project' : 'everything',
      id: task?.id ?? project?.id ?? null,
      from: ask.from,
      to: ask.to,
      texts: ask.texts,
      leftOut: { accounts: accountsLeft, projects: projectsLeft },
    });
    say(`# Record of work: ${task ? `task ${plain(task.name)}` : project ? `project ${plain(project.name)}` : 'everything'}`);
    say(`\nOrders given ${ask.from ? `from ${clock(ask.from)}` : 'from the start'} to ${clock(ask.to ?? now)}. Written ${clock(now)} by Orchestrator. All times are ${Intl.DateTimeFormat().resolvedOptions().timeZone}.\n`);
    if (somethingLeft) {
      const what = [accountsLeft && `${plural(accountsLeft, 'account')} kept separate`, projectsLeft && plural(projectsLeft, 'project that was removed from the app', 'projects that were removed from the app')].filter(Boolean).join(' and ');
      say(`**Something is left out:** ${what}. What they had a part in is not here and not counted.\n`);
    }
    say(ask.texts ? 'With the texts: messages, answers, commands and file paths. What looks like a token, a key or the value of an environment variable is taken out.\n' : 'Without texts: only names, times, counts and tokens.\n');

    const chatsIn = new Set<Id>([...orders.flatMap((o) => [o.by, o.to]), ...opened.flatMap((o) => [o.by, o.chat])].filter((x) => x !== 'user' && x !== 'app'));
    const named = [...chatsIn].map((id) => all.chats.get(id)!);
    const tasksIn = new Set<Id>([...named.flatMap((c) => c.taskId ?? []), ...merges.map((m) => m.task.id), ...(task ? [task.id] : [])]);
    const projectsIn = new Set<Id>([...named.map((c) => c.projectId), ...[...tasksIn].flatMap((id) => tasks.get(id)?.projectId ?? []), ...(project ? [project.id] : [])]);
    const accountsIn = new Set<Id>([...named.map((c) => c.accountId), ...orders.flatMap((o) => o.ranOn.flatMap((r) => r.account ?? []))]);
    for (const id of accountsIn) {
      const a = accounts.get(id);
      if (a) fact({ fact: 'account', id, name: a.name, provider: a.provider });
    }
    for (const id of projectsIn) {
      const p = projects.get(id);
      if (p) fact({ fact: 'project', id, name: p.name, removed: !!p.removedAt, ...(ask.texts ? { path: p.repoPath } : {}) });
    }
    for (const id of tasksIn) {
      const t = tasks.get(id);
      if (t) fact({ fact: 'task', id, name: t.name, project: t.projectId, status: t.status, branch: t.branch, base: t.baseBranch, createdAt: t.createdAt });
    }
    for (const c of named) {
      fact({ fact: 'chat', id: c.id, name: c.name, account: c.accountId, project: c.projectId, task: c.taskId, modelNow: c.model || null, outside: !!c.found, removed: !!c.removedAt });
      await flush();
    }

    /* ----- in all ----- */

    const sum = { input: 0, output: 0 };
    const none = orders.filter((o) => !o.tokens && o.state !== 'queued').length;
    const least = orders.some((o) => o.tokens?.atLeast) || none > 0;
    const perAccount = new Map<string, { orders: number; input: number; output: number; none: number }>();
    for (const o of orders) {
      const key = o.ranOn.map((r) => accountName(r.account)).filter((x, i, l) => l.indexOf(x) === i).join(', then ');
      const a = perAccount.get(key) ?? { orders: 0, input: 0, output: 0, none: 0 };
      perAccount.set(key, a);
      a.orders++;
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
      for (const [name, a] of perAccount) say(`| ${name} | ${n(a.orders)} | ${a.none === a.orders ? 'not reported' : n(a.input)} | ${a.none === a.orders ? 'not reported' : n(a.output)} | ${n(a.none)} |`);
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
      const p = plain(projects.get(g.project)?.name ?? 'a project that is gone');
      say(g.task ? `## Task ${plain(g.task.name)}, in ${p}\n\nNow ${g.task.status}${g.task.branch ? `, on branch ${plain(g.task.branch)} from ${plain(g.task.baseBranch)}` : ''}.\n` : `## Outside tasks, in ${p}\n`);
      for (const e of g.entries) {
        if (e.merge) {
          const { task: t, branch, into, head } = e.merge;
          fact({ fact: 'merge', at: e.at, task: t.id, branch, into, commit: head });
          say(`### ${clock(e.at)} · ${plain(branch || 'the branch')} was merged into ${plain(into)}\n${head ? `\nUp to commit ${plain(head)}.\n` : ''}`);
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
      const said = text ? { text: uncut(full?.order?.text ?? o.text), answer: full?.answer ? uncut(full.answer) : null } : null;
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
      const failed = (list: readonly { state: TrailState }[]) => {
        const bad = list.filter((x) => x.state === 'failed').length;
        return bad ? ` (${n(bad)} failed)` : '';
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
        for (const c of [...o.commands, ...o.git]) say(`- Ran ${code(c.command)}${c.runs > 1 ? `, ${n(c.runs)} times` : ''}${c.state === 'failed' ? ', failed' : ''}`);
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
    await flush(-1);
    await Promise.all([md.close(), jsonl.close()]);
    return files;
  } catch (err) {
    await Promise.allSettled([md.close(), jsonl.close()]);
    await Promise.allSettled(files.map((f) => fs.rm(f, { force: true })));
    throw err;
  }
}
