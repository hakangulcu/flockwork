// The agents of one Claude chat on a screen, as its hooks report them: which call started which agent, at any depth.
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import type { TranscriptItem } from '../../shared/protocol.js';
import { usedBy, type Json } from './claude-common.js';
import { linesIn } from './claude-outside-agents.js';
import type { Used } from './types.js';

const LATE_MS = 1_000; // a call that was on its way when Esc ended its agent
const USED_MS = 500; // its file has its last lines within this
const META_MS = 30_000; // the CLI writes an agent's file about 30 ms after it says that it started; a busy disk takes seconds

interface Agent {
  callId: string;
  by: string | null; // the agent that started it
  kind: string;
  description: string;
  returned: boolean; // its call has its result, so no turn waits for it: it started in the background, or was woken later
  working: boolean;
  cut: number; // when the turn that waited for it ended without it; 0: it did not
  held: ((callId: string) => TranscriptItem)[] | null; // what it did while its call is not known yet
  file: string; // its own transcript
  counted: number; // up to where what it used was told
}

export class ClaudeAgents {
  private readonly agents = new Map<string, Agent>(); // by the CLI's id
  private readonly calls = new Map<string, { kind: string; description: string; by: string | null }>(); // whose agent has not started yet
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    private readonly item: (item: TranscriptItem) => void,
    private readonly used: (by: Used[]) => void = () => {},
  ) {}

  // PreToolUse of the Agent tool, of the chat (`by` null) or of one of its agents.
  called(callId: string, input: Json | undefined, by: string | null): void {
    this.calls.set(callId, { kind: String(input?.subagent_type ?? ''), description: String(input?.description ?? ''), by });
  }

  // The call has its result. A call that returns while its agent works on says which agent that is.
  returned(callId: string, response?: Json): void {
    const id = typeof response?.agentId === 'string' ? response.agentId : null;
    const a = id ? this.agents.get(id) : undefined;
    if (a) {
      a.returned = true;
      if (a.held) this.known(id!, a, callId);
    }
    this.calls.delete(callId);
  }

  // SubagentStart names the agent and its type, not its call: the agent's own file does.
  started(body: Json): void {
    const id = String(body.agent_id);
    const kind = String(body.agent_type ?? '');
    const again = this.agents.get(id);
    if (again) {
      again.working = true;
      again.cut = 0;
      return this.report(id, (callId) => startedItem(id, again, callId));
    }
    const name = path.join(String(body.transcript_path ?? '').replace(/\.jsonl$/, ''), 'subagents', `agent-${id}`);
    const a: Agent = { callId: id, by: null, kind, description: kind, returned: false, working: true, cut: 0, held: [], file: `${name}.jsonl`, counted: 0 };
    this.agents.set(id, a);
    const file = `${name}.meta.json`;
    const until = Date.now() + META_MS;
    const look = () => {
      if (!a.held) return;
      const fits = [...this.calls].filter(([, c]) => c.kind === kind).map(([callId]) => callId);
      const callId = startedBy(file) ?? (fits.length === 1 ? fits[0] : undefined);
      if (callId) return this.known(id, a, callId);
      if (Date.now() >= until) return this.known(id, a, fits[0] ?? id);
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        look();
      }, 50);
      this.timers.add(timer);
    };
    look();
  }

  stopped(body: Json): void {
    const id = String(body.agent_id);
    const a = this.agents.get(id);
    if (!a) return; // the CLI also runs some of its own, e.g. to suggest what to write next
    a.working = false;
    this.countSoon(a);
    const text = String(body.last_assistant_message ?? '');
    this.report(id, (callId) => ({ type: 'subagent', callId, status: 'done', description: '', ...(text ? { text } : {}) }));
  }

  // An item of an agent, under the call that started it.
  report(id: string, item: (callId: string) => TranscriptItem): void {
    const a = this.agents.get(id);
    if (a?.held) return void a.held.push(item);
    const it = item(a?.callId ?? id);
    this.item(it);
    if (!a || it.type !== 'tool_call') return;
    // It works, whatever was said of it before: a hook of the user's can send back one that has stopped.
    if (Date.now() - a.cut > LATE_MS) a.working = true;
    else this.item(failed(a.callId));
  }

  // The chat's prompt is over: what it waited for is too. `running`: the agents that go on, when the CLI tells.
  promptEnded(running: string[] | null): void {
    const over = [...this.agents].filter(([id, a]) => a.working && !this.goesOn(id, running));
    for (const [, a] of over) {
      a.cut = Date.now();
      this.countSoon(a);
      if (a.held) continue; // not known yet who waits for it: see known()
      a.working = false;
      this.item(failed(a.callId));
    }
    if ([...this.agents.values()].some((a) => a.held)) return; // one of these calls is its
    for (const [callId, c] of this.calls) if (c.by === null) this.calls.delete(callId);
  }

  private goesOn(id: string, running: string[] | null): boolean {
    const a = this.agents.get(id);
    if (!a?.working) return false;
    if (running?.includes(id)) return true;
    if (a.held) return !!running?.length;
    return a.returned ? !running : a.by !== null && this.goesOn(a.by, running);
  }

  // Its hooks say nothing of what it used; its file does.
  private countSoon(a: Agent): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.count(a);
    }, USED_MS);
    this.timers.add(timer);
  }

  private async count(a: Agent): Promise<void> {
    const size = await stat(a.file).then((s) => s.size, () => 0);
    if (size <= a.counted) return;
    const { lines, end } = await linesIn(a.file, a.counted, size);
    a.counted = end;
    const by = new Map<string, Used>();
    for (const [i, line] of lines.entries()) {
      if (i % 50 === 49) await breath(); // a long file, and the engine has other things to do
      if (!line.includes('"usage"')) continue;
      try {
        const { message, timestamp } = JSON.parse(line) as Json;
        const used = usedBy(message, String(timestamp ?? new Date().toISOString()));
        if (used) by.set(used.id, used);
      } catch {
        // Its other lines still count.
      }
    }
    if (by.size) this.used([...by.values()]);
  }

  close(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private known(id: string, a: Agent, callId: string): void {
    const call = this.calls.get(callId);
    this.calls.delete(callId);
    const held = a.held ?? [];
    a.held = null;
    a.callId = callId;
    a.by = call?.by ?? null;
    a.description = call?.description || a.kind;
    this.item(startedItem(id, a, callId));
    for (const item of held) this.item(item(callId));
    if (!a.cut || this.goesOn(id, null)) return;
    a.working = false;
    this.item(failed(callId));
  }
}

const failed = (callId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'failed', description: '' });
const startedItem = (agentId: string, { kind, description }: Agent, callId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'started', description, agentId, kind });

// The call that started an agent, from the file the CLI keeps about it.
function startedBy(file: string): string | null {
  try {
    const { toolUseId } = JSON.parse(readFileSync(file, 'utf8')) as Json;
    return typeof toolUseId === 'string' ? toolUseId : null;
  } catch {
    return null; // not there yet, or half written
  }
}
