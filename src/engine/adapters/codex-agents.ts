// The agents that a Codex chat starts, also those that its agents start. Each runs in a thread of its own, and the server
// tells of its turns and steps as it does of the chat's, under the thread's id. Which call started it: with one kind of
// Codex's agents the call's item names the thread, with the other (0.167, "multi-agent v2") an activity item does.

import type { TranscriptItem } from '../../shared/protocol.js';
import { TEXT_MAX, agentName } from './codex-items.js';
import { capText } from './common.js';

type Json = Record<string, any>;

interface Agent {
  id: string; // its thread
  callId: string;
  name: string;
  kind: string;
  turnId: string | null; // the turn that runs
  works: boolean;
  said: string; // its last words
}

export class CodexAgents {
  private readonly list = new Map<string, Agent>();
  private calls: { callId: string; by: string }[] = []; // started by a call that has not named its thread yet; by: a thread

  constructor(private readonly item: (item: TranscriptItem) => void) {}

  // The call that started this thread, which its own calls stand under. Null: no agent of this chat is known by it.
  callOf(threadId: string): string | null {
    return this.list.get(threadId)?.callId ?? null;
  }

  nameOf(threadId: string): string {
    return this.list.get(threadId)?.name || 'Subagent';
  }

  running(): { threadId: string; turnId: string }[] {
    return [...this.list.values()].filter((a) => a.turnId).map((a) => ({ threadId: a.id, turnId: a.turnId! }));
  }

  calling(callId: string, by: string): void {
    this.calls.push({ callId, by });
  }

  // A thread that an agent runs in, said by any of the three that name it: only the first makes it.
  begins(id: string, by: string, about: { callId?: string; name?: string; kind?: string }): void {
    const known = this.list.get(id);
    if (known) {
      known.name ||= about.name ?? '';
      return;
    }
    const call = about.callId ?? this.calls.find((c) => c.by === by)?.callId ?? `agent-${id}`;
    this.calls = this.calls.filter((c) => c.callId !== call);
    const agent = { id, callId: call, name: about.name ?? '', kind: about.kind ?? '', turnId: null, works: false, said: '' };
    this.list.set(id, agent);
    this.starts(agent);
  }

  turnBegins(id: string, turnId: string): void {
    const a = this.list.get(id);
    if (!a) return;
    a.turnId = turnId;
    this.starts(a);
  }

  says(id: string, text: string): void {
    const a = this.list.get(id);
    if (a) a.said = text;
  }

  // Its turn is over, or another item says so of it. An agent that ended can get more work: then a turn begins again.
  ends(id: string, ok: boolean, text = ''): void {
    const a = this.list.get(id);
    if (!a) return;
    a.turnId = null;
    if (!a.works) return;
    a.works = false;
    const said = capText(text || a.said, TEXT_MAX);
    this.item({ type: 'subagent', callId: a.callId, status: ok ? 'done' : 'failed', description: a.name, ...(said ? { text: said } : {}) });
  }

  // What a collabAgentToolCall says of the agents it is about.
  states(item: Json): void {
    for (const [id, s] of Object.entries((item.agentsStates ?? {}) as Record<string, Json>)) {
      if (s?.status === 'completed') this.ends(id, true, typeof s.message === 'string' ? s.message : '');
      else if (s?.status === 'errored' || s?.status === 'shutdown' || s?.status === 'interrupted') this.ends(id, false, typeof s.message === 'string' ? s.message : '');
    }
  }

  // An agent of the newer kind began, ended or was stopped. A word to one that runs changes nothing.
  activity(item: Json, by: string): void {
    const id = item.agentThreadId;
    if (typeof id !== 'string') return;
    if (item.kind === 'started') this.begins(id, by, { callId: item.id, name: agentName(item.agentPath) });
    else if (item.kind === 'completed') this.ends(id, true);
    else if (item.kind === 'interrupted') this.ends(id, false);
  }

  private starts(a: Agent): void {
    if (a.works) return;
    a.works = true;
    a.said = '';
    this.item({ type: 'subagent', callId: a.callId, status: 'started', description: a.name, agentId: a.id, ...(a.kind ? { kind: a.kind } : {}) });
  }
}
