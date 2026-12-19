// The subagents of one agy chat, and theirs. Each runs in a session of its own (agy 1.6): its log starts with its job and
// goes on while it works. It ends with a message to the session that started it and a last word without a call; a message to
// it wakes it again. <brain>/<parent>/.system_generated/subagents/<id>.json says when it was killed, not when it is done.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { TranscriptItem } from '../../shared/protocol.js';
import { Tail } from './cli-screen.js';
import { callsIn, logOf, resultOf, type Call } from './gemini-log.js';

type Json = Record<string, any>;

const QUIET_MS = 3_000; // after a last word without a message to its parent, it is done
const REPORT_MS = 1_500; // the log of the session it told shows that within this
const FAILED_MS = 10_000; // agy tries again by itself after an error

interface Child {
  id: string; // its session
  parent: string; // the session that started it
  call: Call; // what started it
  tail: Tail;
  calls: Call[]; // without a result yet
  working: boolean;
  answer: string | null; // what it told its parent since it was last woken
  words: string; // its last text
  final: boolean; // its last word called no tool
  failed: boolean; // its last step is an error
  at: number; // when its log last grew
  endedAt: number;
  held: boolean; // the turn that it was started in waits for it
  read: boolean; // its parent has read what it told
}

export class GeminiAgents {
  private readonly children = new Map<string, Child>();

  constructor(
    private readonly brain: string,
    private readonly server: string,
    private readonly item: (item: TranscriptItem) => void,
  ) {}

  // A session called invoke_subagent: the result names the session of the one it started.
  started(parent: string, call: Call, result: string): void {
    const id = /"conversationId"\s*:\s*"([\w-]+)"/.exec(result)?.[1];
    if (call.name !== 'invoke_subagent' || !id || this.children.has(id)) return;
    const child: Child = { id, parent, call, tail: new Tail(logOf(this.brain, id), 0, () => this.read(child)), calls: [], working: true, answer: null, words: '', final: false, failed: false, at: Date.now(), endedAt: 0, held: true, read: false };
    this.children.set(id, child);
    this.works(child);
    this.read(child);
  }

  // A few times a second: what no new line tells.
  look(): void {
    for (const child of this.children.values()) {
      this.read(child);
      if (child.working) this.settle(child);
    }
  }

  // Does the turn of this session wait for an agent it started? Until it has read what that one told it.
  hold(session: string): boolean {
    return [...this.children.values()].some((c) => c.parent === session && c.held && (c.working || (!c.read && Date.now() - c.endedAt < REPORT_MS)));
  }

  // The session got this message: is it from an agent it started?
  told(session: string, message: string): boolean {
    const child = this.children.get(/ sender=([\w-]+) /.exec(message)?.[1] ?? '');
    if (child?.parent !== session) return false;
    this.read(child); // what it did before
    child.read = true;
    return true;
  }

  // The turn is over, also when they still work: no later one waits for them.
  release(): void {
    for (const child of this.children.values()) child.held = false;
  }

  close(): void {
    for (const { tail } of this.children.values()) tail.close();
  }

  private read(child: Child): void {
    for (const line of child.tail.read()) {
      child.at = Date.now();
      try {
        this.onLine(child, line);
      } catch {
        // A line this adapter does not understand must never reach the engine as an exception.
      }
    }
  }

  private onLine(child: Child, l: Json): void {
    if (l.type === 'SYSTEM_MESSAGE' || l.type === 'USER_INPUT') {
      child.final = child.failed = false;
      child.answer = null;
      child.read = false;
      if (child.working) return;
      child.working = true;
      this.works(child);
    } else if (l.type === 'PLANNER_RESPONSE') {
      child.failed = l.status === 'ERROR';
      if (child.failed) return;
      child.words = String(l.content ?? '').trim() || child.words;
      const calls = callsIn(l, child.id, this.server);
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
      const result = resultOf(call, l);
      this.item(result);
      this.started(child.id, call, result.text);
    }
  }

  private works({ id, call }: Child): void {
    this.item({ type: 'subagent', callId: call.callId, status: 'started', description: String(call.args.Role ?? ''), agentId: id, kind: String(call.args.TypeName ?? '') });
  }

  private settle(child: Child): void {
    if (!child.working) return;
    const quiet = Date.now() - child.at;
    const waits = [...this.children.values()].some((c) => c.parent === child.id && c.working);
    if (child.final && !waits && (child.answer !== null || quiet > QUIET_MS)) return this.ended(child, 'done');
    if ((child.failed && quiet > FAILED_MS) || this.killed(child)) this.ended(child, 'failed');
  }

  private ended(child: Child, status: 'done' | 'failed'): void {
    child.working = false;
    child.endedAt = Date.now();
    child.calls = [];
    const text = status === 'done' ? (child.answer ?? child.words) : '';
    this.item({ type: 'subagent', callId: child.call.callId, status, description: '', ...(text ? { text } : {}) });
    const parent = this.children.get(child.parent);
    if (parent) this.settle(parent); // it may have waited for this one only
  }

  private killed({ parent, id }: Child): boolean {
    try {
      return (JSON.parse(readFileSync(path.join(this.brain, parent, '.system_generated/subagents', `${id}.json`), 'utf8')) as Json).state === 'SUBAGENT_STATE_KILLED';
    } catch {
      return false; // not written yet
    }
  }
}
