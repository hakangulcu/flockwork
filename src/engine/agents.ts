// The agents that run under one chat, as a tree of any depth: built from the items its adapter sends, whatever the CLI.
// It alone decides who works. An adapter reports each start, act and end it sees, also one that does not fit what it
// reported before: an end can come too early, and a call after it puts the agent back to work until its next end.
import type { ChatAgent, TranscriptItem } from '../shared/protocol.js';
import { describeTool } from '../shared/describe.js';

// The calls that start an agent: Claude's, then agy's.
export const STARTS = new Set(['Agent', 'Task', 'invoke_subagent']);

export class AgentTree {
  private list: ChatAgent[] = [];
  private readonly starts = new Map<string, { input: Record<string, unknown>; by: string | null }>(); // callId -> the call
  private readonly others = new Map<string, string>(); // further calls that woke an agent -> its id
  private readonly calls = new Map<string, { agentId: string; step: string }>(); // the agents' own calls still running

  constructor(private readonly now: () => string) {}

  // What a chat's `agents` says: a copy, as the list goes on changing.
  get shown(): ChatAgent[] | undefined {
    return this.list.length ? this.list.map((a) => ({ ...a })) : undefined;
  }

  get working(): number {
    return this.list.filter((a) => a.state === 'working').length;
  }

  // Takes one item in; true when the list changed.
  follow(item: TranscriptItem): boolean {
    if (item.type === 'tool_call') {
      let changed = false;
      if (STARTS.has(item.name)) {
        this.starts.set(item.callId, { input: (item.input ?? {}) as Record<string, unknown>, by: item.subagentOf });
        const started = this.of(item.callId); // the CLI can report the agent before the call
        if (started) changed = this.describe(started);
      }
      const agent = item.subagentOf ? this.of(item.subagentOf) : undefined;
      if (!agent) return changed;
      const step = describeTool(item.name, item.input).slice(0, 200);
      this.calls.set(item.callId, { agentId: agent.id, step });
      this.works(agent, step);
      return true;
    }
    if (item.type === 'tool_result') {
      const started = this.of(item.callId);
      const refused = !item.ok && started?.state === 'working';
      if (refused) this.ended(started, 'failed');
      const call = this.calls.get(item.callId);
      if (!call) return refused;
      this.calls.delete(item.callId);
      const agent = this.list.find((a) => a.id === call.agentId);
      if (agent?.state !== 'working') return refused;
      agent.step = [...this.calls.values()].filter((c) => c.agentId === agent.id).at(-1)?.step ?? 'Thinking';
      return true;
    }
    if (item.type !== 'subagent' || item.status === 'progress') return false;
    const known = this.of(item.callId) ?? this.list.find((a) => a.id === item.agentId);
    if (known && known.callId !== item.callId) this.others.set(item.callId, known.id);
    if (item.status !== 'started') {
      if (!known) return false;
      // Said again, or an answer after all from one that seemed to have failed.
      if (known.state !== 'working' && !(known.state === 'failed' && item.status === 'done' && item.text)) return false;
      this.ended(known, item.status);
      return true;
    }
    if (known) {
      if (known.state === 'working') return false;
      this.works(known, 'Thinking');
      return true;
    }
    const agent: ChatAgent = {
      id: item.agentId ?? item.callId,
      parentId: null,
      callId: item.callId,
      name: '',
      kind: item.kind ?? '',
      state: 'working',
      step: 'Thinking',
      startedAt: this.now(),
      endedAt: null,
    };
    this.list.push(agent);
    this.describe(agent, item.description);
    return true;
  }

  // The chat got its next message: what ended leaves, but for the agents that others still work under.
  nextMessage(): void {
    const keep = new Set<string>();
    for (const a of this.list.filter((x) => x.state === 'working'))
      for (let at: ChatAgent | undefined = a; at && !keep.has(at.id); at = this.list.find((x) => x.id === at!.parentId)) keep.add(at.id);
    this.list = this.list.filter((a) => keep.has(a.id));
    for (const [callId, id] of this.others) if (!keep.has(id)) this.others.delete(callId);
    // An agent that works on may have just called another, which has not started yet.
    for (const [callId, { by }] of this.starts) if (!this.of(callId) && !(by && this.of(by))) this.starts.delete(callId);
  }

  // Their CLI ended, or says that none of them runs; true when one was still working.
  stop(): boolean {
    const working = this.list.filter((a) => a.state === 'working');
    for (const a of working) this.ended(a, 'failed');
    this.starts.clear();
    return working.length > 0;
  }

  private of(callId: string): ChatAgent | undefined {
    const id = this.others.get(callId);
    return this.list.find((a) => (id ? a.id === id : a.callId === callId));
  }

  private works(a: ChatAgent, step: string): void {
    a.state = 'working';
    a.endedAt = null;
    a.step = step;
  }

  private ended(a: ChatAgent, state: 'done' | 'failed'): void {
    a.state = state;
    a.endedAt = this.now();
    a.step = null;
    for (const [id, c] of this.calls) if (c.agentId === a.id) this.calls.delete(id);
  }

  // Who started it, and what for, from the call that started it.
  private describe(a: ChatAgent, description = ''): boolean {
    const before = JSON.stringify(a);
    const call = this.starts.get(a.callId);
    const word = (...from: unknown[]) => from.find((x): x is string => typeof x === 'string' && x.trim() !== '')?.replace(/\s+/g, ' ').trim().slice(0, 80) ?? '';
    const by = call?.by ? this.of(call.by) : undefined;
    if (by && by !== a) a.parentId = by.id;
    a.kind = word(a.kind, call?.input.subagent_type, call?.input.TypeName);
    a.name = word(call?.input.description, call?.input.Role, description, a.name, a.kind, 'Subagent');
    return JSON.stringify(a) !== before;
  }
}
