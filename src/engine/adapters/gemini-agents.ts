// The subagents of one agy chat, and theirs. Each runs in a session of its own (agy 1.6): its log starts with its job and
// goes on while it works. It ends with a message to the session that started it and a last word without a call; a message to
// it wakes it again. A command that takes long goes to the background: it says that it waits, and the command's end is a
// message too. <brain>/<parent>/.system_generated/subagents/<id>.json says when it was killed, not when it is done or when
// the user canceled it: that stands at once in a new file in <brain>/<parent>/.system_generated/messages, and in the log of
// its parent only with the next prompt (1.6.4). Its step then ends as CANCELED, with half of a text too. Its descriptor in
// subagents holds its session (conversationId) and the Role it was given: a chat without a screen learns of a subagent from
// that file, as its tool result need not name it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { TranscriptItem } from '../../shared/protocol.js';
import { Tail } from './cli-screen.js';
import { callsIn, logOf, resultOf, usedIn, type Call } from './gemini-log.js';
import type { Used } from './types.js';
import { failedOn, type UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

const QUIET_MS = 3_000; // after a last word without a message to its parent, it is done
const REPORT_MS = 1_500; // the log of the session it told shows that within this
export const SILENT_MS = 30 * 60_000; // no turn waits longer for an agent whose log, and those of its own, do not grow
const HALF_MS = 10_000; // a file that cannot be read for longer is no half one
const NO_LOG_MS = 60_000; // its log comes within seconds
export const FAILED_MS = 10_000; // agy tries again by itself after an error

interface Child {
  id: string; // its session
  parent: string; // the session that started it
  call: Call; // what started it
  tail: Tail;
  calls: Call[]; // without a result yet
  tasks: Set<string>; // commands in the background
  working: boolean;
  answer: string | null; // what it told its parent since it was last woken
  words: string; // its last text
  final: boolean; // its last word called no tool
  failed: boolean; // its last step is an error, or the user denied it
  canceled: boolean; // its last step was canceled
  wordAt: number; // when it last got a message or began a step of its own, as its log says
  at: number; // when its log last grew
  seen: boolean; // it has a log
  endedAt: number;
  held: boolean; // the turn that it was started in waits for it
  read: boolean; // its parent has read what it told
}

export class GeminiAgents {
  private readonly children = new Map<string, Child>();
  private readonly pending = new Map<string, { parent: string; call: Call; at: number }>(); // calls whose subagent is not found yet
  // For agents that ran before the app looked. since: when the CLI began that has the session open now. What last wrote
  // before that has ended, with or without a word. when: the time of the line that is read.
  since = 0;
  when: string | null = null;
  private readonly about = new Map<string, { sign: string; killed: boolean }>(); // what the files about them said last
  private readonly mail = new Map<string, { sign: number; names: Set<string> }>(); // by session: the files with messages to it that were read
  private readonly cancels = new Map<string, number>(); // agent -> when the user last canceled it, as such a file says
  private readonly old = new Set<string>(); // subagents of earlier runs of the session: none of these calls started them

  constructor(
    private readonly brain: string,
    private readonly server: string,
    private readonly item: (item: TranscriptItem) => void,
    private readonly unreadable: (line: UnreadableLine) => void,
    private readonly wrote: (at: number) => void, // one of them wrote, whatever it was: the time of its log
    private readonly used: (by: Used[]) => void = () => {},
    private readonly theirs: readonly string[] = [], // the user's MCP servers
  ) {}

  // The subagents the session has now are of earlier runs (a continued session).
  before(parent: string): void {
    for (const id of this.files(parent)) this.old.add(id);
  }

  // A session calls invoke_subagent: until a result names the one it started, look() finds it by its file.
  called(parent: string, call: Call): void {
    if (call.name === 'invoke_subagent' && ![...this.children.values()].some((c) => c.call.callId === call.callId)) this.pending.set(call.callId, { parent, call, at: Date.now() });
  }

  // A session called invoke_subagent: the result names the session of the one it started (agy's log does). ok: false, the
  // call failed and started none.
  started(parent: string, call: Call, result: string, ok = true): void {
    if (call.name !== 'invoke_subagent') return;
    const id = /"conversationId"\s*:\s*"([\w-]+)"/.exec(result)?.[1];
    if (id || !ok) this.pending.delete(call.callId);
    if (id && ok) this.begin(parent, call, id);
  }

  private begin(parent: string, call: Call, id: string): void {
    if (this.children.has(id) || (this.since && this.wroteAt(id) < this.since)) return;
    const child: Child = { id, parent, call, tail: new Tail(logOf(this.brain, id), 0, () => this.read(child), this.unreadable), calls: [], tasks: new Set(), working: true, answer: null, words: '', final: false, failed: false, canceled: false, wordAt: 0, at: Date.now(), seen: false, endedAt: 0, held: true, read: false };
    this.children.set(id, child);
    this.works(child);
    this.read(child);
  }

  // The user denied a call of the agent with this session: agy 1.6.4 ends that one, and writes no more than how the call ended.
  // If it goes on after all, its next word says so.
  denied(id: string): void {
    this.look(); // what it did before
    const child = this.children.get(id);
    if (!child) return;
    child.failed = true;
    child.at = Date.now();
  }

  // A few times a second, or less often while none works: what no new line tells, and who was woken.
  look(): void {
    this.find();
    this.readMail();
    for (const child of this.children.values()) {
      this.read(child);
      if (child.working) this.settle(child);
    }
  }

  // All that was read until now was written before: who has been quiet since then?
  past(): void {
    for (const child of this.children.values()) child.at = Math.min(child.at, this.wroteAt(child.id) || child.at);
    this.look();
  }

  private wroteAt(id: string): number {
    return statSync(logOf(this.brain, id), { throwIfNoEntry: false })?.mtimeMs ?? NaN;
  }

  // Does the turn of this session wait for an agent it started? Until it has read what that one told it.
  hold(session: string): boolean {
    return [...this.children.values()].some((c) => c.parent === session && c.held && (c.working ? !this.silent(c) : !c.read && Date.now() - c.endedAt < REPORT_MS));
  }

  // Has the agent with this session ended, so that nobody waits for it? One that told its parent something has not until the
  // log of that one shows it.
  over(id: string): boolean {
    const child = this.children.get(id);
    if (!child) return this.since > 0 && this.wroteAt(id) < this.since;
    return !child.working && (child.answer === null || Date.now() - child.endedAt >= REPORT_MS);
  }

  // Does it, or one that it waits for, wait for a command in the background? Then it writes nothing, and that is no bad sign.
  waits(id: string): boolean {
    const child = this.children.get(id);
    return !!child?.working && !this.silent(child) && (child.tasks.size > 0 || [...this.children.values()].some((c) => c.parent === id && this.waits(c.id)));
  }

  // The sessions of those with a call that has no result yet: it runs, or it asks the user. at: when the agent last wrote.
  get unanswered(): { id: string; at: number }[] {
    return [...this.children.values()].flatMap((c) => (c.working && c.calls.length ? [{ id: c.id, at: c.at }] : []));
  }

  // The session got this message: is it from an agent it started?
  told(session: string, message: string): boolean {
    const canceled = / sender=system .*content=Subagent "([\w-]+)" has been explicitly canceled/.exec(message)?.[1];
    const child = this.children.get(canceled ?? / sender=([\w-]+) /.exec(message)?.[1] ?? '');
    if (child?.parent !== session) return false;
    this.read(child); // what it did before
    if (!canceled) child.read = true;
    else if (child.working) {
      this.readMail();
      // It can have got a message since: the file says when he canceled it, this message comes later.
      if (!this.cancels.has(child.id) || this.canceled(child)) this.cancel(child);
    }
    return true;
  }

  // The turn is over, also when they still work: no later one waits for them. True: one it waited for ended, or went silent,
  // without a report.
  release(session: string): boolean {
    const held = [...this.children.values()].filter((c) => c.held);
    for (const child of held) child.held = false;
    return held.some((c) => c.parent === session && !c.read && (!c.working || this.silent(c)));
  }

  close(): void {
    for (const { tail } of this.children.values()) tail.close();
  }

  private read(child: Child): void {
    const lines = child.tail.read();
    if (lines.length) this.wrote(this.wroteAt(child.id));
    for (const line of lines) {
      child.at = Date.now();
      child.seen = true;
      const { when } = this;
      this.when = typeof line.created_at === 'string' ? line.created_at : null;
      try {
        this.onLine(child, line);
      } catch (error) {
        // A line this adapter does not understand must never reach the engine as an exception.
        this.unreadable(failedOn(line.type, error));
      } finally {
        this.when = when;
      }
    }
  }

  private onLine(child: Child, l: Json): void {
    // The log knows only seconds: what comes after the user's cancel took effect is later than that.
    const at = Math.max(Date.parse(l.created_at) || 0, child.working ? 0 : (this.cancels.get(child.id) ?? -1) + 1);
    if (l.type === 'SYSTEM_MESSAGE' || l.type === 'USER_INPUT') {
      child.wordAt = at;
      child.final = child.failed = child.canceled = false;
      child.answer = null;
      child.read = false;
      child.tasks.delete(/ sender=([\w/-]+) /.exec(String(l.content ?? ''))?.[1] ?? '');
      this.wakes(child);
    } else if (l.type === 'PLANNER_RESPONSE') {
      child.failed = l.status === 'ERROR';
      child.canceled = l.status === 'CANCELED';
      if (child.failed) return;
      const used = usedIn(l, child.id);
      if (used) this.used([{ ...used, agent: child.id }]);
      if (child.canceled) return void (child.final = false); // half a text is no last word
      child.wordAt = at;
      this.wakes(child); // its own retry went through after all, for example
      child.words = String(l.content ?? '').trim() || child.words;
      const calls = callsIn(l, child.id, this.server, this.theirs);
      for (const call of calls) {
        child.calls.push(call);
        this.item({ type: 'tool_call', callId: call.callId, name: call.name, input: call.args, subagentOf: child.call.callId });
        if (call.name === 'send_message' && call.args.Recipient === child.parent) child.answer = String(call.args.Message ?? '');
      }
      child.final = !calls.length;
      this.settle(child);
    } else if (l.type === 'GENERIC') {
      const call = child.calls.shift();
      if (!call) return;
      const task = l.status === 'RUNNING' && /task id: ([\w/-]+)/.exec(String(l.content ?? ''))?.[1];
      if (task) child.tasks.add(task);
      const result = resultOf(call, l);
      this.item(result);
      // Where nobody told of the denial (denied()), the log does: in these words, or as a canceled call when the turn ended with it.
      child.canceled = l.status === 'CANCELED';
      if (l.status === 'ERROR' && /permission check failed for [^]*: user denied permission\b/.test(String(l.content))) child.failed = true;
      this.started(child.id, call, result.text);
    }
  }

  private silent(child: Child): boolean {
    return Date.now() - child.at > SILENT_MS && [...this.children.values()].every((c) => c.parent !== child.id || !c.working || this.silent(c));
  }

  get running(): boolean {
    return [...this.children.values()].some((c) => c.working);
  }

  // At work, or about to be found.
  get busy(): boolean {
    return this.running || this.pending.size > 0;
  }

  // One that has ended can be woken.
  get any(): boolean {
    return this.children.size > 0 || this.pending.size > 0;
  }

  // The calls without a subagent yet, oldest first, each to the first new file with its Role.
  private find(): void {
    for (const [callId, { parent, call, at }] of this.pending) {
      const role = typeof call.args.Role === 'string' ? call.args.Role : null;
      const found = this.files(parent)
        .filter((id) => !this.children.has(id) && !this.old.has(id))
        .map((id) => ({ id, d: this.descriptor(parent, id) }))
        .filter(({ d }) => d && (role === null || d.subagentDescriptor?.role === role))
        .sort((a, b) => Number(a.d!.spawnStepIndex ?? 0) - Number(b.d!.spawnStepIndex ?? 0))[0];
      if (found) {
        this.pending.delete(callId);
        this.begin(parent, call, found.id);
      } else if (Date.now() - at > NO_LOG_MS) this.pending.delete(callId);
    }
  }

  private files(parent: string, of = 'subagents'): string[] {
    try {
      return readdirSync(path.join(this.brain, parent, '.system_generated', of)).flatMap((f) => (f.endsWith('.json') ? [f.slice(0, -5)] : []));
    } catch {
      return []; // none yet
    }
  }

  private descriptor(parent: string, id: string): Json | null {
    try {
      return JSON.parse(readFileSync(this.descriptorFile(parent, id), 'utf8')) as Json;
    } catch {
      return null; // not written yet, or half
    }
  }

  private wakes(child: Child): void {
    if (child.working) return;
    child.working = true;
    this.works(child);
  }

  private works({ id, call }: Child): void {
    this.item({ type: 'subagent', callId: call.callId, status: 'started', description: String(call.args.Role ?? ''), agentId: id, kind: String(call.args.TypeName ?? '') });
  }

  private settle(child: Child): void {
    if (!child.working) return;
    const quiet = Date.now() - child.at;
    if (this.finished(child) && (child.answer !== null || quiet > QUIET_MS)) return this.ended(child, 'done');
    if (this.canceled(child)) this.cancel(child);
    else if (this.killed(child)) this.ended(child, 'failed', true);
    else if (((child.failed || (child.canceled && !child.held)) && quiet > FAILED_MS) || (!child.seen && quiet > NO_LOG_MS)) this.ended(child, 'failed', child.canceled && !child.failed);
  }

  // It said its last word, and waits for no command and no agent of its own.
  private finished({ id, final, tasks }: Child): boolean {
    return final && !tasks.size && ![...this.children.values()].some((c) => c.parent === id && c.working);
  }

  // The user canceled it. One that had finished has nothing left to stop.
  private cancel(child: Child): void {
    if (this.finished(child)) this.ended(child, 'done');
    else this.ended(child, 'failed', true);
  }

  private ended(child: Child, status: 'done' | 'failed', stopped = false): void {
    child.working = false;
    child.endedAt = Date.now();
    child.tail.rest();
    child.calls = [];
    child.tasks.clear();
    const text = status === 'done' ? (child.answer ?? child.words) : '';
    this.item({ type: 'subagent', callId: child.call.callId, status, description: '', ...(text ? { text } : {}), ...(stopped ? { stopped } : {}) });
    const parent = this.children.get(child.parent);
    if (parent) this.settle(parent); // it may have waited for this one only
  }

  // Did the user cancel it, and nothing woke it since?
  private canceled({ id, wordAt }: Child): boolean {
    return (this.cancels.get(id) ?? -1) >= wordAt;
  }

  // The new files with messages to the sessions that have an agent at work. A folder in which nothing is new costs one stat.
  private readMail(): void {
    for (const parent of new Set([...this.children.values()].flatMap((c) => (c.working ? [c.parent] : [])))) {
      const dir = path.join(this.brain, parent, '.system_generated/messages');
      const sign = statSync(dir, { throwIfNoEntry: false })?.mtimeMs;
      let known = this.mail.get(parent);
      if (sign === undefined || known?.sign === sign) continue;
      if (!known) this.mail.set(parent, (known = { sign: 0, names: new Set() }));
      let whole = true;
      for (const name of this.files(parent, 'messages')) {
        if (known.names.has(name)) continue;
        let mtimeMs = Date.now();
        try {
          const file = path.join(dir, `${name}.json`);
          ({ mtimeMs } = statSync(file));
          const message = JSON.parse(readFileSync(file, 'utf8')) as Json;
          const id = message.sender === 'system' && /^Subagent "([\w-]+)" has been explicitly canceled/.exec(String(message.content))?.[1];
          if (id) this.cancels.set(id, Math.max(Date.parse(message.timestamp) || mtimeMs, this.cancels.get(id) ?? 0));
        } catch {
          if (Date.now() - mtimeMs < HALF_MS) {
            whole = false; // half written: once more at the next look
            continue;
          }
        }
        known.names.add(name);
      }
      if (whole) known.sign = sign;
    }
  }

  // Asked at every look and with every line, so the file is read only when it is another one than before.
  private killed({ parent, id }: Child): boolean {
    const st = statSync(this.descriptorFile(parent, id), { throwIfNoEntry: false });
    if (!st) return false;
    const sign = `${st.ino} ${st.size} ${st.mtimeMs}`;
    let known = this.about.get(id);
    if (known?.sign !== sign) this.about.set(id, (known = { sign, killed: this.descriptor(parent, id)?.state === 'SUBAGENT_STATE_KILLED' }));
    return known!.killed;
  }

  private descriptorFile(parent: string, id: string): string {
    return path.join(this.brain, parent, '.system_generated/subagents', `${id}.json`);
  }
}
