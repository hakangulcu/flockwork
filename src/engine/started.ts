// The chats that another chat started with a command (`agy -p`, `claude -p`, also through scripts): who started which, and
// what went between the two. The app only reads: the list of processes, and the lines it has of the started chat.
// - Who: the nearest process above a CLI that holds a chat of the app. What stood above a process when it was first seen
//   counts, as a script may end before what it started. A command that names the session (called.ts) counts too. When the
//   engine was killed, its CLIs end, and what a command of theirs started runs on with nothing above it: then the command
//   itself, which has no result, says whose it is. What a command left behind (`&`) has nothing above it either: it belongs to
//   the one command that runs just this in the same folder (left-behind.ts), and to nobody where two do.
// - What: every prompt that the started chat got while a run of it went on is an ask of the chat that made the run, and the
//   last reply before the run ended is its answer. Both come from the started chat's own lines, and their ids from its
//   transcript, so none is there twice: not when a conversation goes on ten times, and not after a restart.
import { promises as fs } from 'node:fs';
import type { Chat, Id, IsoTime, Message, TranscriptEvent } from '../shared/protocol.js';
import { ranIn } from '../shared/request.js';
import { openFilesOf, runsPrint, type Process } from './adapters/common.js';
import type { OpenSession } from './adapters/types.js';
import { isLeftBy, type Ran } from './left-behind.js';
import { loadFollowCursor } from './outside.js';
import { beginningOf } from './packed.js';
import { isMap, isNumber, isText, listOf, saved } from './saved.js';
import { RUN_ID, type Store } from './store.js';

const KEPT = 'startedRuns';
const RUNS_CLI = /(?:^|\/)(?:claude|agy)(?:\s|$)/;
const FIRST_LOOK = 600; // of the lines a chat has when its first run is seen
const READ_MS = 10_000; // what a run wrote is read by then, also when its last line was cut
const RESTS_MS = 3_000; // nobody is known to run it, and its file is as old as this: nobody does
const GONE_MS = 60_000; // what stood above a process is known for this long after its end
const CALL_MS = 30 * 60_000; // a command behind the turn, or without a result, may still start it for as long
const BEGAN_MS = 1_500; // ps gives the start to the second
const TOLD_MS = 5_000; // so long after a run began the app has read which commands its chats ran
const LINE = 20_000; // so much is kept of a line of the list of processes
const PART_SAYS = 10; // so many letters of a command say which one it is a part of
const CALLS = 2_000; // of the caller's lines, to find the command that made a run
const ENDED = 'It ended before it answered.';
const LEFT = 'The app stopped showing that chat before it answered.';

// One time that a chat ran for another one.
interface Run {
  by: Id;
  key: string; // its process, or the call that named the session
  from: number; // wall clock, ms
  to: number | null; // null: it goes on, as far as the app knows
  process: boolean;
  one: boolean; // it brings one prompt
  asked: boolean;
  doubt: boolean; // the command names the session, and may not have run it
  shell?: string; // the command that the caller ran, as ps shows it: letters and digits only
  callId?: string;
}

interface Runs {
  chatId: Id;
  seq: number; // its transcript is read up to here
  open: { ask: Id; by: Id; reply: { text: string; at: IsoTime } | null; final: boolean; why: string | null; key: string } | null;
  runs: Run[];
}

const isRuns = (v: unknown): v is Runs => isMap(v) && isText(v.chatId) && isNumber(v.seq) && Array.isArray(v.runs) && v.runs.every(isMap);

// A command that names a session, as called.ts read it.
export interface Call {
  callId: string;
  at: number;
  to: number | null; // when its result came. null: not yet, or it runs on behind the turn
  behind?: boolean;
}

// A command that ran when its chat's CLI was cut with the engine.
export interface CutCommand {
  by: Id;
  callId: string;
  command: string;
  text: string; // its letters and digits
  at: number;
}

// A command that ran in the background of its shell (`&`).
export interface Behind extends Ran {
  by: Id;
  callId: string;
  at: number;
  to: number | null;
}

export interface StartedDeps {
  home: string;
  store: Store;
  chat(id: Id): Chat | undefined; // on the map
  chatWith(accountId: Id, sessionId: string): Chat | undefined; // on the map
  ownChat(pid: number): Id | undefined; // the chat whose CLI the app runs in this process
  canTalk(a: Chat, b: Chat | Id): boolean; // no wall between it and the other chat, or an account
  saveMessage(message: Message): void;
}

interface Above {
  key: string;
  pid: number;
  command: string;
}

// The app keeps what it needs of its asks itself: they are never on their way.
export const isRunAsk = (id: Id): boolean => id.startsWith(RUN_ID);

const keyOf = (p: { pid: number; startedAt: string }) => `${p.pid} ${p.startedAt}`;
const beganAt = (key: string): number => Date.parse(`${key.slice(key.indexOf(' ') + 1)} UTC`);
// ps shows a line break as "\012" and "é" as "M-CM-)", and a shell escapes its quotes.
export const letters = (text: string) => text.replace(/\\(?:\d{3}|[-^].)|M[-^]./g, '').replace(/[^A-Za-z0-9]+/g, '');
export const plain = (text: string) => letters(text).slice(0, 2_000);

export class StartedChats {
  private kept: Runs[];
  private readonly above = new Map<string, Above[]>(); // process of a CLI -> what was above it, the nearest first
  private readonly seenAt = new Map<string, number>(); // process of a CLI -> when it last ran
  private readonly sessions = new Map<string, { accountId: Id; sessionId: string }>(); // process -> what it had open last
  private readonly known = new Map<string, Id>(); // process -> the chat it held last
  private readonly oldClis = new Map<string, Id>(); // process -> chat: the CLIs of an engine that died
  private behind: Behind[] = [];
  private readonly alone = new Map<string, { line: string; cwd: string; from?: Behind | null }>(); // process with nothing above it -> the command that left it; null: nobody can say
  cutCommands: readonly CutCommand[] = []; // of these chats, without a result
  cutKnown: Promise<void> = Promise.resolve(); // all of them are read

  constructor(private readonly deps: StartedDeps) {
    this.kept = listOf(saved(deps.store, KEPT), isRuns);
  }

  // The engine that ran these CLIs died. One chat in each round of the event loop, as up to 2,000 lines of it are read: the
  // window opens meanwhile. Who looks for started chats waits for cutKnown.
  readCuts(left: readonly { pid: number; startedAt: string; chatId: Id }[], closing: () => boolean, failed: (err: unknown) => void): void {
    this.engineDied(left, []);
    const last = new Map(left.map((x) => [x.chatId, this.deps.store.lastSeq(x.chatId)])); // what comes from now on was not cut
    this.cutKnown = (async () => {
      for (const [chatId, seq] of last) {
        await new Promise(setImmediate);
        if (closing()) return;
        this.engineDied([], [chatId], seq);
      }
    })().catch(failed);
  }

  engineDied(left: readonly { pid: number; startedAt: string; chatId: Id }[], chats: Iterable<Id> = new Set(left.map((x) => x.chatId)), last = Infinity): void {
    for (const p of left) this.oldClis.set(keyOf(p), p.chatId);
    const cut = [...chats].flatMap((by) => {
      const items = this.deps.store.lastTranscriptEvents(by, CALLS).filter((e) => e.seq <= last);
      const over = new Set(items.flatMap(({ item }) => (item.type === 'tool_result' && !runsBehind(beginningOf(item)) ? [item.callId] : [])));
      const end = Date.parse(items.at(-1)?.at ?? '');
      return items.filter(({ at }) => end - Date.parse(at) <= CALL_MS).flatMap(({ at, item }) => {
        const command = item.type === 'tool_call' && !over.has(item.callId) && ranIn(item.name, item.input);
        return command ? [{ by, callId: item.callId, command, text: plain(command), at: Date.parse(at) }] : [];
      });
    });
    this.cutCommands = [...this.cutCommands, ...cut];
  }

  // May this process stand below a CLI? Cheap, to ask no more of the others.
  belowCli(processes: readonly Process[]): (p: Process) => boolean {
    const byPid = new Map(processes.map((p) => [p.pid, p]));
    return (p) => {
      const above = this.above.get(keyOf(p)) ?? parents(p, byPid).map((x) => ({ key: keyOf(x), pid: x.pid, command: x.command }));
      return above.some((x) => RUNS_CLI.test(x.command) || !!this.deps.ownChat(x.pid)) || !!this.cutBy(p, above) || this.mayBeLeft(p, above);
    };
  }

  // A command that a chat ran in the background of its shell.
  ranBehind(command: Behind): void {
    if (this.behind.some((b) => b.by === command.by && b.callId === command.callId)) return;
    this.behind = [...this.behind.filter((b) => Date.now() - b.at <= CALL_MS), command];
  }

  // Its shell has ended, or went behind the turn: what it left behind began before.
  shellOver(by: Id, callId: string, at: number): void {
    const command = this.behind.find((b) => b.by === by && b.callId === callId);
    if (command) command.to ??= at;
  }

  // Whose are the runs that have nothing above them? The folder of one is read once, and only when it began while such a
  // command ran.
  async findLeft(processes: readonly Process[]): Promise<void> {
    const byPid = new Map(processes.map((p) => [p.pid, p]));
    for (const p of processes) {
      if (!this.behind.length || p.tty || !RUNS_CLI.test(p.command)) continue;
      const top = parents(p, byPid).at(-1) ?? p;
      const key = keyOf(top);
      if (this.alone.has(key) || this.deps.ownChat(top.pid) || !this.near(key).length) continue;
      const cwd = (await openFilesOf([top.pid]))?.get(top.pid)?.cwd;
      if (cwd) this.alone.set(key, { line: top.command.slice(0, LINE), cwd });
    }
    const alive = new Set(this.alone.size ? processes.map(keyOf) : []);
    for (const [key, one] of this.alone) {
      const age = Date.now() - beganAt(key);
      if (age > CALL_MS && !alive.has(key)) this.alone.delete(key);
      // Another chat may have run the same: nothing is said before the commands of all of them are read.
      if (one.from !== undefined || age < TOLD_MS) continue;
      const fits = this.near(key).filter((b) => isLeftBy(one.line, one.cwd, b, this.deps.home));
      if (fits.length || age > GONE_MS) one.from = fits.length === 1 ? fits[0]! : null;
    }
  }

  // The commands that can have left a process that began then.
  private near(key: string): Behind[] {
    const from = beganAt(key);
    return this.behind.filter((b) => from + BEGAN_MS >= b.at && from <= (b.to ?? b.at + CALL_MS) + BEGAN_MS);
  }

  // It has nothing above it, and a command may have left it: not known yet, or known.
  mayBeLeft(p: Process, above = this.above.get(keyOf(p)) ?? []): boolean {
    return !!this.alone.get(above.at(-1)?.key ?? keyOf(p)) && this.leftBy(p, above) !== null;
  }

  private leftBy(p: Process, above: readonly Above[]): Behind | null | undefined {
    return this.alone.get(above.at(-1)?.key ?? keyOf(p))?.from;
  }

  // One look: the CLIs that run outside the app now.
  look(processes: readonly Process[], open: readonly OpenSession[]): void {
    const byPid = new Map(processes.map((p) => [p.pid, p]));
    for (const s of open) {
      const p = byPid.get(s.pid);
      if (!p) continue;
      const key = keyOf(p);
      const now = parents(p, byPid);
      if (now.length > (this.above.get(key)?.length ?? -1)) this.above.set(key, now.map((x) => ({ key: keyOf(x), pid: x.pid, command: x.command.slice(0, LINE) })));
      if (s.sessionId && s.accountId) this.sessions.set(key, { accountId: s.accountId, sessionId: s.sessionId });
      this.seenAt.set(key, Date.now());
    }
    for (const [key, at] of this.seenAt) if (Date.now() - at > GONE_MS) this.seenAt.delete(key);
    const used = new Set([...this.seenAt.keys()].flatMap((key) => [key, ...this.above.get(key)!.map((a) => a.key)]));
    for (const map of [this.above, this.sessions, this.known]) for (const key of map.keys()) if (!used.has(key)) map.delete(key);
  }

  // How many processes stood above it: a chat comes before those it started.
  depth(p: Process): number {
    return this.above.get(keyOf(p))?.length ?? 0;
  }

  // The chat that started this CLI, if one did.
  callerOf(p: Process, accountId: Id | null): Chat | null {
    return this.origin(p, accountId)?.chat ?? null;
  }

  // The commands between this process and the CLI of the chat that started it, the nearest first.
  commandsAbove(pid: number): string[] {
    const above = this.above.get([...this.seenAt.keys()].findLast((key) => key.startsWith(`${pid} `)) ?? '') ?? [];
    const end = above.findIndex((a) => this.deps.ownChat(a.pid) || this.oldClis.has(a.key) || this.sessions.has(a.key) || this.known.has(a.key));
    return above.slice(0, end < 0 ? undefined : end).map((a) => a.command);
  }

  // A run of a chat that is on the map now, seen as a process.
  ran(chat: Chat, p: Process): void {
    const from = this.origin(p, chat.accountId);
    const key = keyOf(p);
    if (!from || from.chat.id === chat.id || this.kept.some((k) => k.chatId === chat.id && k.runs.some((r) => r.key === key))) return;
    // Without what the CLI puts before its command: of a long one only the beginning is kept, and compared.
    this.add(chat, { by: from.chat.id, key, from: Date.parse(`${p.startedAt} UTC`), to: null, process: true, one: runsPrint(p.command) && !p.command.includes('--input-format'), asked: false, doubt: false, shell: plain(commandIn(from.command)), ...(from.callId ? { callId: from.callId } : {}) });
  }

  // A run of it that only a command of the caller tells of.
  called(by: Chat, chat: Chat, call: Call, doubt: boolean): void {
    const key = `${by.id} ${call.callId}`;
    if (by.id === chat.id || !this.deps.canTalk(by, chat) || this.kept.some((k) => k.chatId === chat.id && k.runs.some((r) => r.key === key))) return;
    // agy writes the time of a prompt to the second.
    this.add(chat, { by: by.id, key, from: Math.floor(call.at / 1_000) * 1_000, to: call.to, process: false, one: !!call.behind, asked: false, doubt, callId: call.callId });
  }

  // The result of a command came.
  callOver(by: Chat, callId: string, at: number, behind: boolean): void {
    const run = this.kept.flatMap((k) => k.runs).find((r) => r.key === `${by.id} ${callId}`);
    if (!run || run.to !== null) return;
    if (behind) run.one = true;
    else run.to = at;
    this.save();
  }

  // The chat that the last run of it was for, while that goes on.
  runsFor(chatId: Id): Id | undefined {
    return this.kept.find((k) => k.chatId === chatId)?.runs.findLast((r) => r.to === null)?.by;
  }

  // All that ran it, as far as the app still knows.
  callersOf(chatId: Id): Id[] {
    return this.kept.find((k) => k.chatId === chatId)?.runs.map((r) => r.by) ?? [];
  }

  // The app shows the session that these runs write to no more: the chat goes on in a copy of it.
  left(chatId: Id): void {
    const k = this.kept.find((x) => x.chatId === chatId);
    if (!k) return;
    this.advance(k);
    this.close(k, LEFT);
    this.kept = this.kept.filter((x) => x !== k);
    this.save();
  }

  // Brings the messages up to what is known now. Without processes: only of the chats that left the map.
  async settle(processes: readonly Process[] | null): Promise<void> {
    if (!this.kept.length) return;
    const alive = processes && new Set(processes.map(keyOf));
    const now = Date.now();
    for (const k of [...this.kept]) {
      const chat = this.deps.chat(k.chatId);
      if (chat && !alive) continue;
      for (const r of k.runs) if (r.process && alive && !alive.has(r.key)) r.to ??= now;
      const read = chat ? await this.allRead(chat, now) : null;
      this.deps.store.atomic(() => {
        const before = JSON.stringify(k);
        this.advance(k);
        if (!chat || !read) this.close(k, LEFT);
        const over = (r: Run) => {
          if (!chat || !read) return true;
          if (r.process ? r.to === null : chat.openElsewhere || !read.rests) return false;
          return read.all || now - (r.to ?? r.from) > READ_MS;
        };
        const run = k.open && k.runs.find((r) => r.key === k.open!.key);
        if (k.open && (!run || over(run))) this.close(k);
        // A call is done with when nothing that it started can come any more.
        k.runs = k.runs.filter((r) => r.key === k.open?.key || !over(r) || !(r.process || r.to !== null || (r.one && r.asked) || now - r.from > CALL_MS));
        if (!k.runs.length) this.kept = this.kept.filter((x) => x !== k);
        if (JSON.stringify(k) !== before || !k.runs.length) this.save();
      });
    }
  }

  private add(chat: Chat, run: Run): void {
    let k = this.kept.find((x) => x.chatId === chat.id);
    if (!k) this.kept.push((k = { chatId: chat.id, seq: 0, open: null, runs: [] }));
    // Its prompt may have been read before the run was seen. One that has its message already gets no other.
    if (!k.open) k.seq = (this.deps.store.lastTranscriptEvents(chat.id, FIRST_LOOK)[0]?.seq ?? 1) - 1;
    k.runs.push(run);
    this.save();
  }

  private save(): void {
    this.deps.store.putSetting(KEPT, JSON.stringify(this.kept));
  }

  // The nearest chat above a process, and the command of it that led here.
  private origin(p: Process, accountId: Id | null): { chat: Chat; command: string; callId?: string } | null {
    let command = p.command;
    for (const a of this.above.get(keyOf(p)) ?? []) {
      const s = this.sessions.get(a.key);
      const id = this.deps.ownChat(a.pid) ?? this.oldClis.get(a.key) ?? (s && this.deps.chatWith(s.accountId, s.sessionId)?.id) ?? this.known.get(a.key);
      if (id) this.known.set(a.key, id);
      const chat = id && this.deps.chat(id);
      if (chat) return !accountId || this.deps.canTalk(chat, accountId) ? { chat, command } : null;
      command = a.command;
    }
    const left = this.leftBy(p, this.above.get(keyOf(p)) ?? []);
    const its = left && this.deps.chat(left.by);
    if (its) return !accountId || this.deps.canTalk(its, accountId) ? { chat: its, command: left.command, callId: left.callId } : null;
    const cut = this.cutBy(p, this.above.get(keyOf(p)) ?? []);
    const chat = cut && this.deps.chat(cut.by);
    return chat && (!accountId || this.deps.canTalk(chat, accountId)) ? { chat, command: cut.command } : null;
  }

  // The chat of an engine that died whose command is the topmost process above this one, or this one itself. Rather none
  // than a wrong one: the command that is all it runs, else one of which it is a part, and of these the last that was called
  // before the process began. Two chats at the same moment: nobody knows.
  private cutBy(p: Process, above: readonly Above[]): { by: Id; command: string } | null {
    if (!this.cutCommands.length) return null;
    const top = above.at(-1) ?? { key: keyOf(p), command: p.command };
    const from = beganAt(top.key) + BEGAN_MS;
    const near = this.cutCommands.filter((c) => from >= c.at && from - c.at <= CALL_MS);
    const ran = near.length ? plain(commandIn(top.command)) : '';
    // A shell can have some more around the command than the app knows.
    const whole = near.filter((c) => ran.includes(c.text) && c.text.length >= ran.length * 0.7);
    const longest = Math.max(...whole.map((c) => c.text.length));
    const fits = whole.length ? whole.filter((c) => c.text.length === longest) : ran.length >= PART_SAYS ? near.filter((c) => c.text.includes(ran)) : [];
    const last = Math.max(...fits.map((c) => c.at));
    const by = new Set(fits.filter((c) => last - c.at <= 1_000).map((c) => c.by));
    return by.size === 1 ? { by: [...by][0]!, command: top.command } : null;
  }

  // Has the app all that the session file holds, and does the file rest?
  private async allRead(chat: Chat, now: number): Promise<{ all: boolean; rests: boolean }> {
    const cursor = loadFollowCursor(this.deps.store, chat.id);
    const st = cursor?.file ? await fs.stat(cursor.file).catch(() => null) : null;
    return { all: !!st && !cursor!.own && cursor!.offset >= st.size, rests: !st || now - st.mtimeMs > RESTS_MS };
  }

  private advance(k: Runs): void {
    for (;;) {
      const events = this.deps.store.transcriptAfter(k.chatId, k.seq);
      if (!events.length) return;
      for (const e of events) this.line(k, e);
      k.seq = events.at(-1)!.seq;
    }
  }

  private line(k: Runs, { seq, at, item }: TranscriptEvent): void {
    if (item.type === 'user_text') {
      if (item.within) return;
      this.close(k);
      if (item.from !== 'user') return;
      const ms = Date.parse(at);
      // The run that began last: the app may see late that the one before it is over.
      const run = k.runs.filter((r) => ms >= r.from && ms <= (r.to ?? Infinity) && !(r.one && r.asked)).sort((a, b) => b.from - a.from)[0];
      const id = `${RUN_ID}${k.chatId}-${seq}`;
      if (!run || this.deps.store.getMessage(id)) return;
      run.asked = true;
      this.deps.saveMessage({ id, from: run.by, to: k.chatId, kind: 'ask', text: item.text, replyTo: null, reason: this.reason(run), status: 'delivered', at });
      k.open = { ask: id, by: run.by, reply: null, final: false, why: null, key: run.key };
      return;
    }
    const { open } = k;
    if (!open) return;
    if (item.type === 'assistant_text') Object.assign(open, { reply: { text: item.text, at }, final: true });
    else if ((item.type === 'tool_call' && !item.subagentOf) || item.type === 'thinking') open.final = false;
    else if (item.type === 'error' || (item.type === 'note' && item.text.startsWith('Interrupted'))) Object.assign(open, { final: false, why: item.text });
  }

  // The run is over, or its next prompt came.
  private close(k: Runs, why = ENDED): void {
    const { open } = k;
    k.open = null;
    const ask = open && this.deps.store.getMessage(open.ask);
    if (!ask) return;
    const run = k.runs.find((r) => r.key === open.key);
    const reason = ask.reason ?? (run ? this.reason(run) : null); // the caller's lines may have come later
    if (!open.final || !open.reply) return this.deps.saveMessage({ ...ask, reason, status: 'failed', statusReason: open.why ?? why });
    this.deps.saveMessage({ ...ask, reason, status: 'answered' });
    this.deps.saveMessage({ id: `${ask.id}-answer`, from: k.chatId, to: open.by, kind: 'answer', text: open.reply.text, replyTo: ask.id, reason: null, status: 'delivered', at: open.reply.at });
  }

  // What the user should know of how it was asked: that the app is not sure, and which agent of the caller did it.
  private reason(run: Run): string | null {
    const agent = this.agentOf(run);
    const by = this.deps.chat(run.by)?.name;
    return [run.doubt && by && probably(by), agent && `Its agent "${agent}" ran the command.`].filter(Boolean).join(' ') || null;
  }

  // The subagent of the caller whose command made this run, when exactly one can be it.
  private agentOf(run: Run): string | null {
    const events = this.deps.store.lastTranscriptEvents(run.by, CALLS);
    const over = new Set<string>(); // calls that ended before it began
    const agents = new Set<string | null>();
    for (const { at, item } of events) {
      if (item.type === 'tool_result' && Date.parse(at) < run.from && !runsBehind(beginningOf(item))) over.add(item.callId);
    }
    for (const { at, item } of events) {
      if (item.type !== 'tool_call' || over.has(item.callId) || Date.parse(at) > run.from + 1_500) continue; // ps gives the start to the second
      const command = ranIn(item.name, item.input);
      if (!command) continue;
      const [text, shell] = [plain(command), run.shell ?? ''];
      if (run.callId ? item.callId === run.callId : sameCommand(shell, text)) agents.add(item.subagentOf);
    }
    const [callId] = agents;
    if (agents.size !== 1 || !callId) return null;
    const shown = this.deps.chat(run.by)?.agents?.find((a) => a.callId === callId)?.name;
    const call = events.find(({ item }) => item.type === 'tool_call' && item.callId === callId)?.item;
    const said = call?.type === 'tool_call' ? (call.input as Record<string, unknown> | null)?.description : null;
    return shown ?? (typeof said === 'string' && said.trim() ? said.trim() : null);
  }
}

// What the app says where a command names the chat and may not have run it.
export const probably = (by: string): string => `Probably started by "${by}": a command of that chat names this one.`;

// The command that a shell of a CLI runs, without what the CLI puts around it.
export const commandIn = (shell: string): string => (/\beval (.*?)(?: \\?< ?\/dev\/null[^<]*)?$/s.exec(shell) ?? /^\S*sh (?:-\w+ )*-\w*c (.*)$/s.exec(shell))?.[1] ?? shell;

// Both without all but letters and digits: what ps shows, and the command of a call.
const sameCommand = (shell: string, text: string): boolean => !!text && !!shell && (shell.includes(text) || text.includes(shell));

// A command that went to the background has its result at once.
export const runsBehind = (result: string): boolean => /\brun(?:s|ning)\b.{0,20}\bbackground\b/i.test(result.slice(0, 300));

function parents(p: Process, byPid: ReadonlyMap<number, Process>): Process[] {
  const out: Process[] = [];
  for (let x = byPid.get(p.ppid); x && x.pid > 1 && x !== p && !out.includes(x); x = byPid.get(x.ppid)) out.push(x);
  return out;
}
